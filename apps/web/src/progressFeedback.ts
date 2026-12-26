import type { ArticleState } from "./api.js";

// A receipt hint, never an outbox: no request body, client action ID, identity
// or credentials. Only an authenticated online detail can settle a lost reply.
export type ProgressHint = {
  articleId: string;
  progress: number;
  busy: boolean;
  expires: number;
};

const lifetime = 24 * 60 * 60 * 1000;
const limit = 32;

export class ProgressFeedback {
  private readonly key: string | null;
  private fallback: ProgressHint[] = [];
  private active = new Map<string, ProgressHint>();
  private memoryOnly = false;

  constructor(scope?: string) {
    this.key = scope ? `dibao:progress-receipts:${scope}` : null;
  }

  private read(): ProgressHint[] {
    let rows: ProgressHint[] = this.fallback;
    if (this.key && !this.memoryOnly) {
      try {
        const parsed: unknown = JSON.parse(localStorage.getItem(this.key) ?? "[]");
        rows = Array.isArray(parsed) ? parsed.slice(-limit) : [];
      } catch {
        this.memoryOnly = true;
      }
    }
    const now = Date.now();
    return rows.filter(row => row && typeof row.articleId === "string" &&
      [0.25, 0.5, 0.75, 0.9].includes(row.progress) && typeof row.busy === "boolean" &&
      Number.isFinite(row.expires) && row.expires > now && row.expires <= now + lifetime);
  }

  private write(rows: ProgressHint[]) {
    this.fallback = rows.slice(-limit);
    if (!this.key || this.memoryOnly) return;
    try {
      if (rows.length) localStorage.setItem(this.key, JSON.stringify(this.fallback));
      else localStorage.removeItem(this.key);
    } catch {
      this.memoryOnly = true;
    }
  }

  begin(articleId: string, progress: number) {
    const hint = { articleId, progress, busy: false, expires: Date.now() + lifetime };
    const rows = this.read();
    if (!rows.some(row => row.articleId === articleId && row.progress > progress)) {
      this.active.set(articleId, hint);
      this.write([...rows.filter(row => row.articleId !== articleId), hint]);
    }
    return hint;
  }

  // A late rejection must not recreate a cleared or superseded checkpoint.
  failed(attempt: ProgressHint, busy: boolean) {
    if (this.active.get(attempt.articleId) !== attempt) return;
    this.active.delete(attempt.articleId);
    const rows = this.read();
    const current = rows.find(row => row.articleId === attempt.articleId);
    if (current?.expires === attempt.expires && current.progress === attempt.progress && busy) {
      current.busy = true;
      this.write(rows);
    }
  }

  confirmed(articleId: string, state: ArticleState) {
    const rows = this.read();
    const current = rows.find(row => row.articleId === articleId);
    if (!current || state.read || state.notInterested || state.readingProgress >= current.progress) {
      this.active.delete(articleId);
      if (current) this.write(rows.filter(row => row.articleId !== articleId));
    }
  }

  notice(articleId: string) {
    if (this.active.has(articleId)) return null;
    return this.read().find(row => row.articleId === articleId) ?? null;
  }

  clear() {
    this.active.clear();
    this.write([]);
  }
}
