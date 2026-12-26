import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { BASE_RANK_CONTEXT, openDatabase, SqliteArticleRepository, SqliteFeedRepository, SqliteJobRepository } from "@dibao/db";
import { expect, it, vi } from "vitest";
import { buildServer } from "./app.js";

it("keeps stock, session and ranking jobs on one WAL snapshot across an intervening commit", async () => {
  const root = mkdtempSync(join(tmpdir(), "dibao-stock-"));
  const db = openDatabase(join(root, "stock.sqlite"), { migrate: true });
  const articles = new SqliteArticleRepository(db);
  const app = buildServer({ db, authRequired: false, backgroundJobs: false, logger: false,
    recordForegroundActivity: false, webDistDir: false, now: () => 5000 });
  const original = SqliteArticleRepository.prototype.createRecommendedInventoryCounter;
  const spy = vi.spyOn(SqliteArticleRepository.prototype, "createRecommendedInventoryCounter");
  try {
    new SqliteFeedRepository(db).upsert({ id: "f", title: "Feed", feedUrl: "http://127.0.0.1:1/feed" });
    db.transaction(() => {
      for (let i = 0; i < 520; i++) {
        articles.upsert({ id: `a_${i}`, title: `article ${i}`, feedId: "f",
          dedupeKey: `key_${i}`, url: `http://127.0.0.1:1/${i}`, now: 2000 });
      }
    })();
    articles.createRecommendedSession({ id: "rec_session_0123456789abcdefabcd", view: "recommended", rankContext: BASE_RANK_CONTEXT,
      scopeKey: "test", maxItems: 10, now: 3000, expiresAt: 9000 });
    const url = "/api/recommendation/inventory?recommendationSessionId=rec_session_0123456789abcdefabcd&recommendationSessionPosition=0";
    const get = async () => {
      const response = await app.inject({ url });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().data;
    };
    const before = await get();
    expect(before).toMatchObject({ eligibleCount: 520, sortedCount: 10, remainingSortedCount: 9, rankingJob: { queued: 0 } });
    let pages = 0;
    let started!: () => void;
    const firstPage = new Promise<void>(resolve => { started = resolve; });
    spy.mockImplementationOnce(function (this: SqliteArticleRepository, input) {
      const counter = original.call(this, input);
      return { ...counter, add(from, to) {
        counter.add(from, to);
        if (++pages === 1) started();
      } };
    });
    const pending = get();
    await Promise.race([firstPage, pending]);
    expect(pages).toBe(1);
    expect(db.inTransaction).toBe(false);
    db.transaction(() => {
      db.prepare("update articles set deleted_at = 4000 where id = 'a_519'").run();
      articles.deleteRecommendedSession("rec_session_0123456789abcdefabcd");
      new SqliteJobRepository(db).enqueue({ id: "rank", type: "ranking_recalculate", now: 4000 });
    })();
    expect(await pending).toEqual(before);
    expect(pages).toBeGreaterThan(1);
    expect(await get()).toMatchObject({ eligibleCount: 519, recommendationSessionId: null, rankingJob: { queued: 1 } });
  } finally {
    spy.mockRestore();
    await app.close();
    db.close();
    const dir = realpathSync(root);
    if (dirname(dir) !== realpathSync(tmpdir()) || !/^dibao-stock-[a-zA-Z0-9]{6}$/.test(basename(dir))) throw new Error("Unexpected test path");
    rmSync(dir, { recursive: true });
  }
});
