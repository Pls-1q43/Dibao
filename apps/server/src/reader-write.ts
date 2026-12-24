import type { DibaoDatabase } from '@dibao/db';
import { performance } from 'node:perf_hooks';
import { setTimeout as yieldFor } from 'node:timers/promises';
import { isSqliteBusyError } from './sqlite-errors.js';
import { readerMarker, ReaderPriority } from './reader-priority.js';

// Do not hold a read snapshot across attempts, sleep in SQLite, or accept a
// detached write. A failed write must finish rolling back before another try.
export class ReaderWrite {
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly priority?: ReaderPriority;
  constructor(private readonly db: DibaoDatabase) {
    const path = readerMarker(process.env.DIBAO_READER_WRITER_SCOPE);
    if (path) this.priority = new ReaderPriority(path);
  }

  // A new recommendation session will write even if the page has no items.
  // Signal the worker while selecting candidates, before SQLite starts waiting.
  // Never replay this callback or hold the hint past the synchronous commit.
  createSession<T>(create: () => T): T {
    this.priority?.enter();
    try { return create(); } finally { this.priority?.leave(); }
  }

  // A synchronous scan can consume all remaining retry turns of an action
  // already waiting on the worker. Capture only current writes, not future
  // actions. Their own callers still receive the original result or error.
  async beforeScan(): Promise<void> {
    if (this.pending.size) await Promise.allSettled(this.pending.values());
  }

  run<T>(id: string, reserveWriter: boolean, record: () => T): T | Promise<T> {
    const prior = this.pending.get(id);
    if (!prior && !reserveWriter) return record();
    const deadline = performance.now() + 250;
    let signalled = false;
    const attempt = async () => {
      if (prior) await prior.catch(() => undefined);
      if (!reserveWriter) return record();
      let last: unknown = Object.assign(new Error('Reader write busy'), { code: 'SQLITE_BUSY' });
      // RSS commits leave short gaps between writers. A 32ms backoff can miss
      // every gap in the original 250ms budget, even when no writer is slow.
      while (performance.now() < deadline) {
        const timeout = this.db.pragma('busy_timeout', { simple: true }) as number;
        try {
          this.db.pragma('busy_timeout = 0');
          return record();
        } catch (error) {
          if (this.db.inTransaction || !isSqliteBusyError(error)) throw error;
          last = error;
          if (!signalled && this.priority) {
            this.priority.enter();
            signalled = true;
          }
        } finally {
          this.db.pragma(`busy_timeout = ${timeout}`);
        }
        await yieldFor(Math.min(4, Math.max(0, deadline - performance.now())));
      }
      throw last;
    };
    const result = attempt().finally(() => {
      if (signalled) this.priority?.leave();
      if (this.pending.get(id) === result) this.pending.delete(id);
    });
    this.pending.set(id, result);
    return result;
  }
}
