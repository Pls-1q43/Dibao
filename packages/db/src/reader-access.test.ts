import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import {
  loadDefaultMigrations, openDatabase, runMigrations, SqliteArticleFtsIndex,
  SqliteArticleRepository, SqliteFeedRepository, SqliteJobRepository, type DibaoDatabase
} from "./index.js";

function fixture(db: DibaoDatabase) {
  new SqliteFeedRepository(db).upsert({ id: "f", title: "Example", feedUrl: "http://127.0.0.1/feed" });
  const articles = new SqliteArticleRepository(db);
  for (const id of ["a", "b", "c"]) {
    articles.upsert({ id, feedId: "f", title: id, url: `http://127.0.0.1/${id}`, dedupeKey: id, now: 10 });
  }
  return articles;
}

it("upgrades FTS with unrelated rowids, missing and duplicate rows, including rollback and idempotence", () => {
  const db = openDatabase(":memory:", { migrate: false });
  try {
    const migrations = loadDefaultMigrations();
    runMigrations(db, migrations.filter(m => m.version < "028"));
    fixture(db);
    db.exec(`delete from article_fts;
      insert into article_fts(rowid, article_id, title, summary, content_text) values
        (1,'b','unrelated','',''), (77,'a','previous','',''), (99,'a','previous','','')`);
    const update = migrations.find(m => m.version === "028")!;
    expect(() => runMigrations(db, [{ ...update, sql: update.sql + "\nselect * from missing_table;" }])).toThrow();
    expect(db.prepare("select name from sqlite_master where name='idx_article_fts_article'").get()).toBeUndefined();
    expect(runMigrations(db).map(x => x.version)).toContain("028");
    const fts = new SqliteArticleFtsIndex(db);
    expect(() => db.transaction(() => {
      fts.upsert({ articleId: "a", title: "interrupted" });
      throw new Error("rollback");
    })()).toThrow("rollback");
    expect(fts.search("previous")).toHaveLength(2);
    for (const articleId of ["a", "c", "a"]) fts.upsert({ articleId, title: "current" });
    expect(fts.search("current").map(x => x.articleId).sort()).toEqual(["a", "c"]);
    expect(fts.search("previous")).toHaveLength(0);
    fts.delete("a");
    expect(fts.search("unrelated").map(x => x.articleId)).toEqual(["b"]);
    expect(fts.search("current").map(x => x.articleId)).toEqual(["c"]);
    db.exec("insert into article_fts(article_fts) values ('integrity-check')");
    expect(runMigrations(db)).toHaveLength(0);
  } finally { db.close(); }
});

it("counts unseen rows exactly across live changes including disabled sources and tombstones", () => {
  const db = openDatabase(":memory:", { migrate: true });
  try {
    const articles = fixture(db);
    const count = () => articles.list({ view: "latest", limit: 1 }).unreadCount;
    expect(count()).toBe(3);
    db.exec("update feeds set enabled=0; update articles set status='archived' where id='c'");
    expect(count()).toBe(3);
    db.exec("insert into article_states(article_id, updated_at) values ('a',1)");
    expect(count()).toBe(2);
    expect(articles.list({ view: "favorites" }).unreadCount).toBe(0);
    expect(articles.list({ view: "latest", feedId: "f" }).unreadCount).toBe(2);
    db.exec("update articles set status='deleted' where id='b'");
    expect(count()).toBe(1);
    db.exec("update feeds set deleted_at=12");
    expect(count()).toBe(0);
    db.exec("update feeds set deleted_at=null; update articles set deleted_at=13 where id='c'");
    expect(count()).toBe(0);
    db.exec("delete from article_states where article_id='a'");
    expect(count()).toBe(1);
  } finally { db.close(); }
});

it("keeps empty queue polls read-only and honors deadlines and reservations on claim", () => {
  const db = openDatabase(":memory:", { migrate: true });
  try {
    const jobs = new SqliteJobRepository(db);
    jobs.enqueue({ id: "later", type: "feed_refresh", now: 1, runAfter: 20 });
    jobs.enqueue({ id: "vector", type: "embedding_generate", now: 2, runAfter: 12 });
    db.pragma("query_only = on");
    expect(jobs.claimNextDue(10)).toBeNull();
    expect(jobs.claimNextDue(12, "feed_refresh")).toBeNull();
    db.pragma("query_only = off");
    expect(jobs.claimNextDue(20, "feed_refresh")).toMatchObject({ id: "later", attempts: 1 });
    expect(jobs.claimNextDue(20, "feed_refresh")).toBeNull();
    expect(jobs.claimNextDue(20)).toMatchObject({ id: "vector", attempts: 1 });
    expect(jobs.claimNextDue(20)).toBeNull();
  } finally { db.close(); }
});

it("rechecks a publication between selection and first write without changing an existing session", () => {
  const dir = mkdtempSync(join(tmpdir(), "reader-window-"));
  const file = join(dir, "test.sqlite");
  const db = openDatabase(file, { migrate: true });
  const other = openDatabase(file, { migrate: true });
  try {
    const articles = fixture(db);
    const publish = other.prepare(`insert into article_rank_scores
      (article_id, rank_context, score, calculated_at, rerank_window_id) values (?, 'ctx', 1, ?, ?)`);
    publish.run("a", 10, "old");
    const input = { rankContext: "ctx", maxItems: 10, now: 20, expiresAt: 100, scopeKey: "scope" };
    articles.createRecommendedSession({ ...input, id: "old-session" });
    const next = articles.createRecommendedSession({ ...input, id: "new-session", markSessionStage(stage) {
      if (stage === "prepare") publish.run("b", 19, "new");
    } });
    expect(next).toMatchObject({ itemCount: 1, rerankWindowId: "new" });
    expect(db.prepare("select session_id, article_id from recommendation_session_items order by session_id").raw().all())
      .toEqual([["new-session", "b"], ["old-session", "a"]]);
    expect(articles.findRecommendedSession("old-session", 100)).toBeNull();
    expect(() => articles.createRecommendedSession({ ...input, now: 100, expiresAt: 200, id: "broken", markSessionStage(stage) {
      if (stage === "commit") throw new Error("interrupted");
    } })).toThrow("interrupted");
    expect(articles.findRecommendedSession("old-session", 99)).not.toBeNull();
    expect(articles.findRecommendedSession("broken", 101)).toBeNull();
  } finally {
    other.close(); db.close();
    const root = realpathSync(dir);
    if (dirname(root) !== realpathSync(tmpdir()) || !/^reader-window-[a-zA-Z0-9]{6}$/.test(basename(root))) throw new Error("Unexpected fixture path");
    rmSync(root, { recursive: true });
  }
});
