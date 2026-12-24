// Page-local, numeric timings and fixed categories only. No storage, console or transport.
type RequestKind = "session" | "status" | "settings" | "logout";
type Phase = "bootstrap" | "revocation" | "counts" | "meter" | "reader" | "firstRows" | "manual";
type Step = "start" | "end" | "failed" | "timeout" | "superseded" | "headers" | "body" | "bodySkipped";
type Event = { ms: number; phase: Phase | RequestKind; step: Step; attempt?: number; status?: number };
const recent: Event[] = [];
const tracked = new WeakMap<AbortSignal, (step: Step, status?: number) => void>();
let sequence = 0;

if (typeof window !== "undefined" && !("__dibaoStartup" in window)) {
  Object.defineProperty(window, "__dibaoStartup", {
    configurable: true,
    value: () => recent.map(entry => ({ ...entry }))
  });
}

function record(event: Omit<Event, "ms">): void {
  if (recent.length === 64) recent.shift();
  recent.push({ ms: Math.round(performance.now()), ...event });
}

export function startupMark(phase: Phase, step: "start" | "end" | "failed" = "start"): void {
  record({ phase, step });
}

export function gateTrace(signal?: AbortSignal | null) {
  return signal ? tracked.get(signal) : undefined;
}

// One owner per effect; invalidate before replacing an attempt. The deadline
// remains in force through response.text(), including older servers' settings.
export function startupRequests(timeout: number) {
  let active: AbortController | undefined;
  return {
    cancel() { active?.abort(); },
    async run<T>(phase: RequestKind, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const controller = new AbortController();
      active = controller;
      const attempt = ++sequence;
      let expired = false;
      const trace = (step: Step, status?: number) => record({ phase, step, attempt, status });
      tracked.set(controller.signal, trace);
      trace("start");
      const timer = setTimeout(() => {
        expired = true;
        controller.abort();
      }, timeout);
      controller.signal.addEventListener("abort", () => trace(expired ? "timeout" : "superseded"), { once: true });
      try {
        return await request(controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) trace("failed");
        throw error;
      } finally {
        clearTimeout(timer);
        tracked.delete(controller.signal);
        active = undefined;
      }
    }
  };
}
