import { randomBytes } from "node:crypto";
import type { JobRepository, JobRow } from "@dibao/db";
import { PermanentJobFailure } from "./job-runner.js";
import type { ArticleRankingRecalculator } from "./ranking-service.js";

export const RANKING_RECALCULATE_JOB_TYPE = "ranking_recalculate" as const;
export const RANKING_RECALCULATE_REFRESH_DELAY_MS = 10_000;
export const RANKING_RECALCULATE_JOB_PRIORITY = -20;

// Persist the origin through foreground deferral and restart without changing
// the canonical rank payload. Still lower priority than ordinary reader work.
export const VECTOR_RANK_PRIORITY = RANKING_RECALCULATE_JOB_PRIORITY + 1;
export const VECTOR_RANK_DEFER_MS = 16_000;

export type RankingRecalculateJobPayload = Record<string, never>;

export type RankingRecalculateEnqueueOptions = {
  delayMs?: number;
  vectorsWritten?: boolean;
};

export type RankingRecalculateJobServiceOptions = {
  jobs: Pick<JobRepository, "cancel" | "enqueue" | "listOpenByType" | "advanceQueued">;
  ranking: ArticleRankingRecalculator;
  mergeVectorRank?: (id: string, priority: number, due: number, now: number) => JobRow | null;
  now?: () => number;
  jobIdFactory?: () => string;
};

export class RankingRecalculateJobService {
  private readonly now: () => number;
  private readonly jobIdFactory: () => string;

  constructor(private readonly options: RankingRecalculateJobServiceOptions) {
    this.now = options.now ?? Date.now;
    this.jobIdFactory = options.jobIdFactory ?? randomJobId;
  }

  enqueueAll(options: RankingRecalculateEnqueueOptions = {}): JobRow {
    const now = this.now();
    const runAfter = now + Math.max(0, options.delayMs ?? 0);
    const existing = this.options.jobs
      .listOpenByType(RANKING_RECALCULATE_JOB_TYPE)
      .find((job) => job.status === "queued" && parseRankingRecalculatePayload(job.payloadJson) !== null);
    const vectorRank = options.vectorsWritten && this.options.mergeVectorRank;
    if (existing && vectorRank && existing.priority < VECTOR_RANK_PRIORITY) {
      const merged = vectorRank(existing.id, VECTOR_RANK_PRIORITY, runAfter, now);
      if (merged?.status === "queued") return merged;
    } else if (existing) {
      if (existing.runAfter <= runAfter || existing.attempts || existing.error) return existing;
      const advanced = this.options.jobs.advanceQueued(existing.id, runAfter, now);
      if (advanced?.status === "queued") return advanced;
    }

    return this.options.jobs.enqueue({
      id: this.jobIdFactory(),
      type: RANKING_RECALCULATE_JOB_TYPE,
      payloadJson: null,
      maxAttempts: 2,
      priority: vectorRank ? VECTOR_RANK_PRIORITY : RANKING_RECALCULATE_JOB_PRIORITY,
      runAfter,
      now
    });
  }

  enqueueArticles(articleIds: string[], options: RankingRecalculateEnqueueOptions = {}): JobRow | null {
    if (uniqueStrings(articleIds).length === 0) {
      return null;
    }
    // A single article cannot receive a meaningful diversity/MMR position in
    // isolation. Coalesce its arrival into a refresh of the active window.
    return this.enqueueAll(options);
  }

  handleRankingRecalculateJob(job: JobRow): {
    processed: number;
  } {
    const payload = parseRankingRecalculatePayload(job.payloadJson);
    if (!payload) {
      throw new PermanentJobFailure("Invalid ranking_recalculate job payload");
    }
    return { processed: this.options.ranking.recalculateAll() };
  }

  cancelLegacyCursorJobs(): number {
    const now = this.now();
    let cancelled = 0;
    for (const job of this.options.jobs.listOpenByType(RANKING_RECALCULATE_JOB_TYPE)) {
      if (parseRankingRecalculatePayload(job.payloadJson) === null) {
        this.options.jobs.cancel(
          job.id,
          "Cancelled legacy full-history ranking cursor; active-window refresh supersedes it",
          now
        );
        cancelled += 1;
      }
    }
    return cancelled;
  }
}

export function parseRankingRecalculatePayload(
  payloadJson: string | null
): RankingRecalculateJobPayload | null {
  if (payloadJson === null) {
    return {};
  }

  try {
    const payload = JSON.parse(payloadJson) as unknown;
    if (
      typeof payload === "object" &&
      payload !== null &&
      !Array.isArray(payload) &&
      Object.keys(payload).length === 0
    ) {
      return {};
    }

  } catch {
    return null;
  }

  return null;
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values));
}

function randomJobId(): string {
  return `job_rank_${randomBytes(10).toString("hex")}`;
}
