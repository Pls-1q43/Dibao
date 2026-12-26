import type {
  DibaoDatabase,
  EnqueueJobInput,
  JobListInput,
  JobRow,
  JobStatus,
  JobType
} from "../types.js";

type JobDbRow = {
  id: string;
  type: JobType;
  status: JobStatus;
  payloadJson: string | null;
  error: string | null;
  attempts: number;
  maxAttempts: number;
  priority: number;
  runAfter: number;
  startedAt: number | null;
  finishedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export interface JobRepository {
  advanceQueued(id: string, runAfter: number, now: number): JobRow | null;
  claimById(id: string, now: number): JobRow | null;
  claimNextDue(now: number, type?: JobType): JobRow | null;
  countByTypeAndStatus(type: JobType, status: JobStatus): number;
  deleteFinishedBefore(input: { cutoff: number; limit?: number }): number;
  enqueue(input: EnqueueJobInput): JobRow;
  findById(id: string): JobRow | null;
  list(input?: JobListInput): JobRow[];
  listOpenByType(type: JobType): JobRow[];
  listOpenByTypePrefix(typePrefix: string): JobRow[];
  cancelOpenByTypePrefix(typePrefix: string, error: string, now: number): number;
  cancel(id: string, error: string, now: number): JobRow | null;
  defer(id: string, error: string, runAfter: number, now: number): JobRow | null;
  markFailed(id: string, error: string, now: number): JobRow | null;
  markFailedOrRetry(id: string, error: string, now: number, retryDelayMs: number): JobRow | null;
  markSucceeded(id: string, now: number): JobRow | null;
  resetStaleRunning(now: number): number;
}

export class SqliteJobRepository implements JobRepository {
  constructor(private readonly db: DibaoDatabase) {}

  advanceQueued(id: string, runAfter: number, now: number): JobRow | null {
    // Neither failure backoff nor the foreground gate is a coalescing delay.
    this.db.prepare(`update jobs set run_after = ?, updated_at = ?
      where id = ? and status = 'queued' and attempts = 0 and error is null and run_after > ?`)
      .run(runAfter, now, id, runAfter);
    return this.findById(id);
  }

  mergeVectorRank(id: string, priority: number, due: number, now: number): JobRow | null {
    // A successful write can advance a quiet-window deferral, never a failed
    // attempt. Keep the original age and let the runner recheck activity.
    this.db.prepare(`update jobs set priority = ?, run_after = min(run_after, ?), updated_at = ?
      where id = ? and type = 'ranking_recalculate' and status = 'queued' and attempts = 0
        and (error is null or error = 'Deferred ranking_recalculate for foreground activity')
        and priority < ?`).run(priority, due, now, id, priority);
    return this.findById(id);
  }

  nextReaderJobAt(): number | undefined {
    return this.db.prepare(`select run_after from jobs
      where status = 'queued' and attempts < max_attempts
        and type in ('behavior_event_project', 'ranking_recalculate', 'embedding_generate')
      order by run_after limit 1`).pluck().get() as number | undefined;
  }

  claimById(id: string, now: number): JobRow | null {
    return this.db.transaction(() => {
      const result = this.db
        .prepare(
          `
            update jobs
            set
              status = 'running',
              attempts = attempts + 1,
              started_at = ?,
              finished_at = null,
              updated_at = ?
            where id = ?
              and status = 'queued'
              and run_after <= ?
              and attempts < max_attempts
          `
        )
        .run(now, now, id, now);

      return result.changes > 0 ? this.findById(id) : null;
    })();
  }

  countByTypeAndStatus(type: JobType, status: JobStatus): number {
    const row = this.db
      .prepare(
        `
          select count(*) as count
          from jobs
          where type = ?
            and status = ?
        `
      )
      .get(type, status) as { count: number } | undefined;

    return row?.count ?? 0;
  }

  deleteFinishedBefore(input: { cutoff: number; limit?: number }): number {
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 5000), 1), 50_000);
    const result = this.db
      .prepare(
        `
          delete from jobs
          where id in (
            select j.id
            from jobs j
            where j.status in ('succeeded', 'failed', 'cancelled')
              and coalesce(j.finished_at, j.updated_at) < ?
              and not exists (
                select 1
                from recommendation_maintenance_schedule_state rms
                where rms.last_job_id = j.id
              )
            order by coalesce(j.finished_at, j.updated_at), j.id
            limit ?
          )
        `
      )
      .run(input.cutoff, limit);

    return result.changes;
  }

  claimNextDue(now: number, type?: JobType): JobRow | null {
    const due = `status = 'queued' and run_after <= ? and attempts < max_attempts
      ${type === undefined ? "" : "and type = ?"}`;
    const params = type === undefined ? [now] : [now, type];
    // Idle polls must not reserve the WAL writer. A positive probe is only a
    // hint: select the actual winner afresh under the lock, so a concurrent
    // HTTP commit cannot invalidate the snapshot between SELECT and UPDATE.
    if (!this.db.prepare(`select 1 from jobs where ${due} limit 1`).get(...params)) return null;
    return this.db.transaction(() => {
      const candidate = this.db
        .prepare(
          `
            select id
            from jobs
            where ${due}
            -- A quiet-window deferral changes eligibility, not the original
            -- place of an unattempted vector batch. Keep retry backoff intact.
            order by ${type === undefined ? "priority desc, " : ""}
              case when type = 'embedding_generate' and attempts = 0
                   then created_at else run_after end, created_at, id
            limit 1
          `
        )
        .get(...params) as { id: string } | undefined;

      if (!candidate) {
        return null;
      }

      this.db
        .prepare(
          `
            update jobs
            set
              status = 'running',
              attempts = attempts + 1,
              started_at = ?,
              finished_at = null,
              updated_at = ?
            where id = ?
              and status = 'queued'
              and attempts < max_attempts
          `
        )
        .run(now, now, candidate.id);

      return this.findById(candidate.id);
    }).immediate();
  }

  enqueue(input: EnqueueJobInput): JobRow {
    const now = input.now ?? Date.now();
    const runAfter = input.runAfter ?? now;
    const maxAttempts = input.maxAttempts ?? 3;
    const priority = input.priority ?? 0;

    this.db
      .prepare(
        `
          insert into jobs (
            id,
            type,
            status,
            payload_json,
            error,
            attempts,
            max_attempts,
            priority,
            run_after,
            started_at,
            finished_at,
            created_at,
            updated_at
          )
          values (?, ?, 'queued', ?, null, 0, ?, ?, ?, null, null, ?, ?)
        `
      )
      .run(
        input.id,
        input.type,
        input.payloadJson ?? null,
        maxAttempts,
        priority,
        runAfter,
        now,
        now
      );

    const job = this.findById(input.id);
    if (!job) {
      throw new Error(`Failed to enqueue job: ${input.id}`);
    }
    return job;
  }

  findById(id: string): JobRow | null {
    const row = this.db
      .prepare(
        `
          ${baseJobSelect()}
          where id = ?
        `
      )
      .get(id) as JobDbRow | undefined;

    return row ? mapJob(row) : null;
  }

  list(input: JobListInput = {}): JobRow[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (input.status) {
      conditions.push("status = ?");
      params.push(input.status);
    }

    if (input.type) {
      conditions.push("type = ?");
      params.push(input.type);
    }

    const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);

    return (
      this.db
        .prepare(
          `
            ${baseJobSelect()}
            ${where}
            order by updated_at desc, id desc
            limit ?
          `
        )
        .all(...params, limit) as JobDbRow[]
    ).map(mapJob);
  }

  listOpenByType(type: JobType): JobRow[] {
    return (
      this.db
        .prepare(
          `
            ${baseJobSelect()}
            where type = ?
              and status in ('queued', 'running')
            order by created_at, id
          `
        )
        .all(type) as JobDbRow[]
    ).map(mapJob);
  }

  listOpenByTypePrefix(typePrefix: string): JobRow[] {
    return (
      this.db
        .prepare(
          `
            ${baseJobSelect()}
            where type like ? escape '\\'
              and status in ('queued', 'running')
            order by created_at, id
          `
        )
        .all(`${escapeLikePattern(typePrefix)}%`) as JobDbRow[]
    ).map(mapJob);
  }

  cancelOpenByTypePrefix(typePrefix: string, error: string, now: number): number {
    const result = this.db
      .prepare(
        `
          update jobs
          set
            status = 'cancelled',
            error = ?,
            finished_at = ?,
            updated_at = ?
          where type like ? escape '\\'
            and status in ('queued', 'running')
        `
      )
      .run(error, now, now, `${escapeLikePattern(typePrefix)}%`);

    return result.changes;
  }

  cancel(id: string, error: string, now: number): JobRow | null {
    this.db
      .prepare(
        `
          update jobs
          set
            status = 'cancelled',
            error = ?,
            finished_at = ?,
            updated_at = ?
          where id = ?
            and status in ('queued', 'running')
        `
      )
      .run(error, now, now, id);

    return this.findById(id);
  }

  defer(id: string, error: string, runAfter: number, now: number): JobRow | null {
    this.db
      .prepare(
        `
          update jobs
          set
            status = 'queued',
            attempts = case when attempts > 0 then attempts - 1 else 0 end,
            error = ?,
            run_after = ?,
            started_at = null,
            finished_at = null,
            updated_at = ?
          where id = ?
        `
      )
      .run(error, runAfter, now, id);

    return this.findById(id);
  }

  markFailed(id: string, error: string, now: number): JobRow | null {
    this.db
      .prepare(
        `
          update jobs
          set
            status = 'failed',
            error = ?,
            finished_at = ?,
            updated_at = ?
          where id = ?
        `
      )
      .run(error, now, now, id);

    return this.findById(id);
  }

  markFailedOrRetry(
    id: string,
    error: string,
    now: number,
    retryDelayMs: number
  ): JobRow | null {
    const job = this.findById(id);
    if (!job) {
      return null;
    }

    if (job.attempts < job.maxAttempts) {
      this.db
        .prepare(
          `
            update jobs
            set
              status = 'queued',
              error = ?,
              run_after = ?,
              started_at = null,
              finished_at = null,
              updated_at = ?
            where id = ?
          `
        )
        .run(error, now + retryDelayMs, now, id);
    } else {
      this.db
        .prepare(
          `
            update jobs
            set
              status = 'failed',
              error = ?,
              finished_at = ?,
              updated_at = ?
            where id = ?
          `
        )
        .run(error, now, now, id);
    }

    return this.findById(id);
  }

  markSucceeded(id: string, now: number): JobRow | null {
    this.db
      .prepare(
        `
          update jobs
          set
            status = 'succeeded',
            error = null,
            finished_at = ?,
            updated_at = ?
          where id = ?
        `
      )
      .run(now, now, id);

    return this.findById(id);
  }

  resetStaleRunning(now: number): number {
    const result = this.db
      .prepare(
        `
          update jobs
          set
            status = case
              when attempts >= max_attempts then 'failed'
              else 'queued'
            end,
            error = case
              when attempts >= max_attempts then 'Job was interrupted and exhausted attempts'
              else 'Job was reset after runner restart'
            end,
            run_after = case
              when attempts >= max_attempts then run_after
              else ?
            end,
            started_at = null,
            finished_at = case
              when attempts >= max_attempts then ?
              else null
            end,
            updated_at = ?
          where status = 'running'
        `
      )
      .run(now, now, now);

    return result.changes;
  }
}

function baseJobSelect(): string {
  return `
    select
      id,
      type,
      status,
      payload_json as payloadJson,
      error,
      attempts,
      max_attempts as maxAttempts,
      priority,
      run_after as runAfter,
      started_at as startedAt,
      finished_at as finishedAt,
      created_at as createdAt,
      updated_at as updatedAt
    from jobs
  `;
}

function mapJob(row: JobDbRow): JobRow {
  return row;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/gu, (character) => `\\${character}`);
}
