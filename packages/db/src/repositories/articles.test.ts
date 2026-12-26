import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  openDatabase,
  SqliteArticleActionRepository,
  SqliteArticleRepository,
  SqliteFeedRepository,
  type DibaoDatabase
} from "../index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("SqliteArticleRepository identity", () => {
  it("reuses the existing article when GUID changes but the canonical URL does not", () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      addFeed(feeds, "feed-1");

      const first = articles.upsert({
        id: "article-a",
        feedId: "feed-1",
        guid: "guid-a",
        url: "https://example.com/post",
        canonicalUrl: "https://example.com/post",
        title: "Alpha",
        dedupeKey: "guid:guid-a",
        now: 1000
      });
      const actions = new SqliteArticleActionRepository(db);
      actions.record({ articleId: first.id, type: "favorite", now: 1001 });
      actions.record({ articleId: first.id, type: "mark_read", now: 1002 });

      const reused = articles.upsert({
        id: "article-b",
        feedId: "feed-1",
        guid: "guid-b",
        url: "https://example.com/post?ref=feed",
        canonicalUrl: "https://example.com/post",
        title: "Alpha updated",
        dedupeKey: "guid:guid-b",
        now: 2000
      });

      expect(reused.id).toBe(first.id);
      expect(reused.title).toBe("Alpha updated");
      expect(reused.guid).toBe("guid-a");
      expect(reused.dedupeKey).toBe("guid:guid-a");
      expect(articleCount(db, "feed-1")).toBe(1);

      const detail = articles.findDetailById(first.id);
      expect(detail?.state.favorited).toBe(true);
      expect(detail?.state.read).toBe(true);
    } finally {
      db.close();
    }
  });

  it("does not merge equal canonical URLs across different feeds", () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      addFeed(feeds, "feed-1");
      addFeed(feeds, "feed-2");

      const first = articles.upsert({
        id: "article-a",
        feedId: "feed-1",
        guid: "guid-a",
        url: "https://example.com/shared",
        canonicalUrl: "https://example.com/shared",
        title: "From feed one",
        dedupeKey: "guid:guid-a",
        now: 1000
      });
      const second = articles.upsert({
        id: "article-b",
        feedId: "feed-2",
        guid: "guid-b",
        url: "https://example.com/shared",
        canonicalUrl: "https://example.com/shared",
        title: "From feed two",
        dedupeKey: "guid:guid-b",
        now: 1000
      });

      expect(second.id).not.toBe(first.id);
      expect(articleCount(db, "feed-1")).toBe(1);
      expect(articleCount(db, "feed-2")).toBe(1);
    } finally {
      db.close();
    }
  });

  it("keeps articles without a canonical URL separate", () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      addFeed(feeds, "feed-1");

      for (const suffix of ["a", "b"]) {
        articles.upsert({
          id: `article-${suffix}`,
          feedId: "feed-1",
          guid: `guid-${suffix}`,
          url: `https://example.com/${suffix}`,
          canonicalUrl: null,
          title: `Article ${suffix}`,
          dedupeKey: `guid:guid-${suffix}`,
          now: 1000
        });
      }

      expect(articleCount(db, "feed-1")).toBe(2);
    } finally {
      db.close();
    }
  });

  it("preserves a retention-deleted row when a changed GUID reuses its URL", () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      addFeed(feeds, "feed-1");

      articles.upsert({
        id: "article-a",
        feedId: "feed-1",
        guid: "guid-a",
        url: "https://example.com/deleted",
        canonicalUrl: "https://example.com/deleted",
        title: "Deleted article",
        dedupeKey: "guid:guid-a",
        now: 1000
      });
      db.prepare("update articles set status = 'deleted', deleted_at = ? where id = ?").run(
        1100,
        "article-a"
      );

      const reused = articles.upsert({
        id: "article-b",
        feedId: "feed-1",
        guid: "guid-b",
        url: "https://example.com/deleted",
        canonicalUrl: "https://example.com/deleted",
        title: "Deleted article refreshed",
        dedupeKey: "guid:guid-b",
        now: 2000
      });

      expect(reused.id).toBe("article-a");
      expect(reused.status).toBe("deleted");
      expect(reused.deletedAt).toBe(1100);
    } finally {
      db.close();
    }
  });
});

function fixtureDb(): DibaoDatabase {
  const dir = mkdtempSync(join(tmpdir(), "dibao-articles-"));
  tempDirs.push(dir);
  return openDatabase(join(dir, "test.sqlite"), { migrate: true });
}

function addFeed(feeds: SqliteFeedRepository, id: string): void {
  feeds.upsert({
    id,
    title: id,
    feedUrl: `https://example.com/${id}.xml`,
    now: 1000
  });
}

function articleCount(db: DibaoDatabase, feedId: string): number {
  const row = db
    .prepare("select count(*) as count from articles where feed_id = ?")
    .get(feedId) as { count: number };
  return row.count;
}
