import type { DibaoDatabase } from '@dibao/db';
import { performance } from 'node:perf_hooks';
import { setTimeout as yieldFor } from 'node:timers/promises';
import { isSqliteBusyError } from './sqlite-errors.js';

// Do not hold a read snapshot across attempts, sleep in SQLite, or accept a
// detached write. A failed write must finish rolling back before another try.
export class ReaderWrite {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly db: DibaoDatabase) {}

  run<T>(id: string, reserveWriter: boolean, record: () => T): T | Promise<T> {
    const prior = this.pending.get(id);
    if (!prior && !reserveWriter) return record();
    const deadline = performance.now() + 250;
    const attempt = async () => {
      if (prior) await prior.catch(() => undefined);
      if (!reserveWriter) return record();
      let last: unknown = Object.assign(new Error('Reader write busy'), { code: 'SQLITE_BUSY' });
      for (let delay = 4; performance.now() < deadline; delay = Math.min(32, delay * 2)) {
        const timeout = this.db.pragma('busy_timeout', { simple: true }) as number;
        try {
          this.db.pragma('busy_timeout = 0');
          return record();
        } catch (error) {
          if (this.db.inTransaction || !isSqliteBusyError(error)) throw error;
          last = error;
        } finally {
          this.db.pragma(`busy_timeout = ${timeout}`);
        }
        await yieldFor(Math.min(delay, Math.max(0, deadline - performance.now())));
      }
      throw last;
    };
    const result = attempt().finally(() => {
      if (this.pending.get(id) === result) this.pending.delete(id);
    });
    this.pending.set(id, result);
    return result;
  }
}
