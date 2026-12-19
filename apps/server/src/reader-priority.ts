import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import type { DibaoDatabase } from '@dibao/db';

// Private to a container's HTTP + worker pair. The empty marker is a scheduling
// hint, never an acknowledgement. No article data, persistent files or DB locks.
export function readerMarker(scope: string | undefined): string | undefined {
  if (process.platform !== 'linux' || !scope || !/^[a-f0-9-]{36}$/.test(scope)) return;
  return `/dev/shm/dibao-reader-${scope}`;
}

export class ReaderPriority {
  private waiting = 0;
  private owned = false;
  constructor(private readonly path: string) {}

  enter(): void {
    if (++this.waiting !== 1) return;
    try {
      writeFileSync(this.path, '', { flag: 'wx', mode: 0o600 });
      this.owned = true;
    } catch { /* A missing shared memory mount must not break writes. */ }
  }

  leave(): void {
    if (--this.waiting !== 0 || !this.owned) return;
    try { unlinkSync(this.path); } catch { /* Worker retries are bounded even for a stale hint. */ }
    this.owned = false;
  }
}

// Dedicated worker only. Yield by rolling back the *whole* unpublished window.
// Never wait inside a transaction or rerun a reader action. Only our own signal
// is retryable; real SQL errors, including commit failures, propagate unchanged.
export function publishWindow(db: DibaoDatabase, marker: string | undefined,
  write: (checkpoint: () => void) => void): void {
  const publish = db.transaction(write);
  const uninterrupted = () => {};
  if (!marker || db.inTransaction) return publish(uninterrupted);
  const yieldWindow = new Error('Reader waiting');
  // Immediately yield the first collision. On subsequent attempts a late
  // arrival should not cause an almost complete window to be discarded.
  // Leave headroom for scheduling, rollback and the reader's own commit.
  const stopYieldingAt = performance.now() + 2400;
  for (let retry = 0; retry < 12 && performance.now() < stopYieldingAt; retry++) {
    let waitingSince: number | undefined;
    const check = () => {
      if (!existsSync(marker)) {
        waitingSince = undefined;
        return;
      }
      waitingSince ??= performance.now();
      if (!retry || performance.now() - waitingSince >= 135) throw yieldWindow;
    };
    try {
      publish(check);
      return;
    } catch (error) {
      if (error !== yieldWindow || db.inTransaction) throw error;
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (let i = 0; i < 20 && existsSync(marker); i++) Atomics.wait(pause, 0, 0, 4);
    }
  }
  // A continuously active reader cannot starve ranking indefinitely.
  publish(uninterrupted);
}
