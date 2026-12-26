import { once } from "node:events";
import { get } from "node:http";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { openDatabase } from "@dibao/db";
import { ReaderWrite } from "./reader-write.js";
import { installArticleListTiming } from "./article-list-timing.js";

it("lets a pending reader retry finish before a scan, without swallowing its error", async () => {
  const db = openDatabase(":memory:");
  try {
    const writes = new ReaderWrite(db);
    const order: string[] = [];
    let attempts = 0;
    const record = () => {
      if (attempts++ === 0) throw Object.assign(new Error("busy"), { code: "SQLITE_BUSY" });
      order.push("action");
      return "ok";
    };
    const result = writes.run("a", true, record);
    await writes.beforeScan();
    order.push("scan");
    expect(await result).toBe("ok");
    expect(order).toEqual(["action", "scan"]);
    const bad = writes.run("b", true, () => { throw new Error("storage error"); });
    await writes.beforeScan();
    await expect(bad).rejects.toThrow("storage error");
    expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
  } finally { db.close(); }
});

it("samples only the article list, bounds errors and drops private inputs", async () => {
  const app = Fastify({ logger: false });
  const mark = installArticleListTiming(app);
  const info = vi.spyOn(app.log, "info");
  app.get("/api/articles", async (req, reply) => {
    mark(req, "handler");
    if (req.headers["x-denied"]) return reply.code(401).send({ message: "private response" });
    return { data: ["secret article"] };
  });
  app.get("/api/articles/:id", async () => ({ data: [] }));
  try {
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const request = async (url: string, denied = false) => {
      const res = await fetch(origin + url, { headers: {
        cookie: "session=private", "request-id": "private id", ...(denied ? { "x-denied": "yes" } : {})
      } });
      await res.text();
      expect(res.status).toBe(denied ? 401 : 200);
    };
    await request("/api/articles/private");
    for (let i = 0; i < 64; i++) await request("/api/articles?recommendationSessionId=private");
    for (let i = 0; i < 26; i++) await request("/api/articles?feedId=private", true);
    const traces = info.mock.calls.filter(args => args[1] === "performance.article_list").map(args => args[0]);
    expect(traces).toHaveLength(25);
    expect(traces[0]).toMatchObject({ status: 200, outcome: "finished", offsetsMs: {
      hook: expect.any(Number), handler: expect.any(Number), serialize: expect.any(Number), send: expect.any(Number)
    } });
    expect(traces[1]).toMatchObject({ status: 401, outcome: "finished" });
    expect(JSON.stringify(traces)).not.toMatch(/private|secret|cookie|recommendationSessionId/);
  } finally { info.mockRestore(); await app.close(); }
});

it("classifies a disconnected socket exactly once without counting a finish", async () => {
  const app = Fastify({ logger: false });
  installArticleListTiming(app);
  const info = vi.spyOn(app.log, "info");
  let done!: () => void;
  const closed = new Promise<void>(resolve => { done = resolve; });
  app.get("/api/articles", (_request, reply) => {
    reply.hijack();
    reply.raw.once("close", done);
    reply.raw.write("partial");
  });
  try {
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const req = get(origin + "/api/articles");
    const [res] = await once(req, "response");
    res.destroy();
    await closed;
    const traces = info.mock.calls.filter(args => args[1] === "performance.article_list");
    expect(traces).toHaveLength(1);
    expect(traces[0]?.[0]).toMatchObject({ outcome: "closed" });
  } finally { info.mockRestore(); await app.close(); }
});
