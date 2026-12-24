import { existsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { DibaoDatabase } from '@dibao/db';

// Separate from the writer flag: a navigation may yield RSS parsing, but must
// never roll back a publication or reset the 120s job-age guarantee.
const NAVIGATION_MS = 2200;
export function navigationHint(marker: string) {
  const path = `${marker}-navigation`;
  let next = 0;
  return () => {
    const now = performance.now();
    if (now < next) return;
    next = now + 30_000;
    try {
      writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
      setTimeout(() => {
        try { unlinkSync(path); } catch { /* Expiry also checked by worker. */ }
      }, NAVIGATION_MS).unref();
    } catch { /* A missing or stale marker never blocks HTTP. */ }
  };
}

export function navigationRemaining(marker: string): number {
  try {
    const stamp = statSync(`${marker}-navigation`, { throwIfNoEntry: false });
    if (stamp) {
      const age = Date.now() - stamp.mtimeMs;
      if (age >= -1 && age < NAVIGATION_MS) return NAVIGATION_MS - Math.max(age, 0);
    }
  } catch { /* No scheduling hint. */ }
  return 0;
}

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
  // Each collision can be a different action with its own short deadline.
  // A second tap cannot afford a further grace period on a throttled CPU.
  // Keep the original retry and wall-clock caps for the worker.
  const stopYieldingAt = performance.now() + 2400;
  const check = () => { if (existsSync(marker)) throw yieldWindow; };
  for (let retry = 0; retry < 12 && performance.now() < stopYieldingAt; retry++) {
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
