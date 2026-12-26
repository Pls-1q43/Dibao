import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance, FastifyRequest } from "fastify";

// Marks are monotonic offsets from Node's first public HTTP event, not
// independent durations. Never record URLs, filters, headers or session IDs.
type Trace = {
  start: number;
  receivedAt: number;
  requestId?: string;
  marks: Record<string, number>;
};

export function installArticleListTiming(app: FastifyInstance) {
  const active = new WeakMap<IncomingMessage, Trace>();
  let nextReset = 0;
  let normal = 0;
  let slow = 0;
  let samples = 0;
  function admit(exceptional: boolean, now: number) {
    if (now >= nextReset) {
      normal = 4;
      slow = 24;
      nextReset = now + 60_000;
    }
    if (exceptional) {
      if (!slow) return false;
      slow--;
      return true;
    }
    if (++samples % 64 || !normal) return false;
    normal--;
    return true;
  }

  function begin(raw: IncomingMessage, res: ServerResponse) {
    if (raw.method !== "GET" || !/^\/api\/articles(?:\?|$)/.test(raw.url ?? "")) return;
    const trace: Trace = { start: performance.now(), receivedAt: Date.now(), marks: {} };
    active.set(raw, trace);
    function complete() {
      res.off("finish", complete);
      res.off("close", complete);
      active.delete(raw);
      const now = performance.now();
      const elapsed = now - trace.start;
      const closed = !res.writableFinished;
      if (!admit(closed || res.statusCode >= 400 || elapsed >= 500, now)) return;
      app.log.info({
        requestId: trace.requestId,
        receivedAt: trace.receivedAt,
        status: res.statusCode,
        outcome: closed ? "closed" : "finished",
        elapsedMs: Math.round(elapsed * 100) / 100,
        offsetsMs: trace.marks
      }, "performance.article_list");
    }
    res.once("finish", complete);
    res.once("close", complete);
  }
  app.server.prependListener("request", begin);
  app.addHook("onClose", async () => { app.server.off("request", begin); });
  function mark(req: FastifyRequest, stage: string) {
    const trace = active.get(req.raw);
    if (trace) trace.marks[stage] = Math.round((performance.now() - trace.start) * 100) / 100;
  }
  app.addHook("onRequest", async req => {
    const trace = active.get(req.raw);
    if (trace) {
      trace.requestId = req.id;
      mark(req, "hook");
    }
  });
  app.addHook("preSerialization", async (req, _reply, payload) => {
    mark(req, "serialize");
    return payload;
  });
  app.addHook("onSend", async (req, _reply, payload) => {
    mark(req, "send");
    return payload;
  });
  return mark;
}
