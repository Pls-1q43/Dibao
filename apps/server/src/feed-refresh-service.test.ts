import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  openDatabase,
  SqliteArticleActionRepository,
  SqliteArticleRepository,
  SqliteFeedRepository,
  type DibaoDatabase
} from "@dibao/db";
import {
  effectiveContentHash,
  FeedRefreshService,
  type FeedFetchResponse
} from "./feed-refresh-service.js";
import type { HostnameResolver } from "./controlled-fetch.js";

const publicTestResolver: HostnameResolver = async () => ["93.184.216.34"];

describe("FeedRefreshService full content maintenance", () => {
  it("allows self-hosted private feed URLs while still recording a warning", async () => {
    const db = fixtureDb();
    try {
      const warnings: Array<{ hostname: string; reason: string }> = [];
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const service = new FeedRefreshService({
        db,
        feeds,
        articles,
        fetcher: feedFetcher(fixtureRss()),
        onFetchWarning: (warning) =>
          warnings.push({ hostname: warning.hostname, reason: warning.reason }),
        now: () => 1000
      });

      const result = await service.addFeed({ feedUrl: "http://127.0.0.1:80/feed/10.xml" });

      expect(result.articlesCreated).toBe(2);
      expect(feeds.findByFeedUrl("http://127.0.0.1/feed/10.xml")).not.toBeNull();
      expect(warnings).toContainEqual({ hostname: "127.0.0.1", reason: "private-ipv4" });
    } finally {
      db.close();
    }
  });

  it("keeps feed_only refreshes on feed content and does not fetch article URLs", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const extractor = { extract: vi.fn() };
      const service = new FeedRefreshService({
        db,
        feeds,
        articles,
        fullContentExtractor: extractor,
        fetcher: feedFetcher(fixtureRss()),
        resolveHostname: publicTestResolver,
        now: () => 1000
      });

      const result = await service.addFeed({ feedUrl: "https://example.com/feed.xml" });

      expect(extractor.extract).not.toHaveBeenCalled();
      expect(result.fullContent).toEqual({ attempted: 0, succeeded: 0, failed: 0, skipped: 0 });
      expect(result.effectiveContentChangedArticleIds).toHaveLength(2);
      expect(articles.findDetailById(result.articleIds[0])?.extractionStatus).toBe("feed_only");
    } finally {
      db.close();
    }
  });

  it("fetches full content only when enabled and reports changed effective content", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const extractor = {
        extract: vi.fn(async (url: string) =>
          url.endsWith("/broken")
            ? {
                articleUrl: url,
                status: "failed" as const,
                title: null,
                contentHtml: null,
                contentText: null,
                excerpt: null,
                error: "HTTP 500"
              }
            : {
                articleUrl: url,
                status: "success" as const,
                title: "Full title",
                contentHtml: "<p>Expanded full content searchable refresh body.</p>",
                contentText: "Expanded full content searchable refresh body.",
                excerpt: "Expanded full content searchable refresh body.",
                error: null
              }
        )
      };
      const service = new FeedRefreshService({
        db,
        feeds,
        articles,
        fullContentExtractor: extractor,
        fetcher: feedFetcher(fixtureRss()),
        resolveHostname: publicTestResolver,
        now: () => 1000
      });

      await service.addFeed({ feedUrl: "https://example.com/feed.xml" });
      feeds.update({
        id: feeds.findByFeedUrl("https://example.com/feed.xml")!.id,
        fullContentMode: "fetch_full_content",
        now: 2000
      });
      const result = await service.refreshFeed(feeds.findByFeedUrl("https://example.com/feed.xml")!.id);

      expect(extractor.extract).toHaveBeenCalledTimes(2);
      expect(result.fullContent).toEqual({ attempted: 2, succeeded: 1, failed: 1, skipped: 0 });
      expect(result.effectiveContentChangedArticleIds).toHaveLength(1);

      const success = result.articleIds
        .map((id) => articles.findDetailById(id))
        .find((article) => article?.url.endsWith("/alpha"));
      const failed = result.articleIds
        .map((id) => articles.findDetailById(id))
        .find((article) => article?.url.endsWith("/broken"));
      expect(success?.extractionStatus).toBe("success");
      expect(success?.contentText).toContain("Expanded full content");
      expect(failed?.extractionStatus).toBe("failed");
      expect(failed?.contentText).toContain("Feed only broken body");
      expect(
        db.prepare("select count(*) as count from behavior_events").get() as { count: number }
      ).toEqual({ count: 0 });
    } finally {
      db.close();
    }
  });

  it("includes the content source in effective content hashes", () => {
    const feedHash = effectiveContentHash({
      title: "Title",
      contentText: "Same text",
      source: "feed"
    });
    const fullHash = effectiveContentHash({
      title: "Title",
      contentText: "Same text",
      source: "full_content"
    });

    expect(feedHash).not.toBe(fullHash);
  });
});

describe("FeedRefreshService article identity by canonical URL", () => {
  it("commits complete FTS rows and keeps advancing across conflicts and tombstones when the reader is waiting", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const item = (guid: string, title: string, url = guid) => ({ guid, title, link: `https://example.com/${url}` });
      let xml = rssWithItems([item("a", "original"), item("b", "kept"), item("c", "expired")]);
      let waiting = false;
      let commits = 0;
      const service = new FeedRefreshService({ db, feeds, articles, fetcher: async () => new Response(xml),
        resolveHostname: publicTestResolver, readerWaiting: () => {
          if (waiting && !db.inTransaction) {
            commits++;
            expect(db.prepare(`select id from articles a where deleted_at is null and status != 'deleted'
              except select article_id from article_fts`).all()).toEqual([]);
          }
          return waiting;
        } });
      const first = await service.addFeed({ feedUrl: "https://example.com/feed.xml" });
      const [a, b, c] = first.articleIds;
      db.prepare("update articles set deleted_at = 100, status = 'deleted' where id = ?").run(c);
      db.prepare("insert into article_fts(article_id,title) values (?, 'duplicate')").run(a);
      waiting = true;
      xml = rssWithItems([item("b", "moved", "a"), item("c", "ignored"), item("x", "interim", "a"),
        item("y", "finalized", "a"), item("d", "newest")]);
      const result = await service.refreshFeed(first.feed.id);
      expect(commits).toBe(5);
      expect(result).toMatchObject({ articlesSeen: 5, articlesCreated: 1, articlesUpdated: 2 });
      expect(result.updatedArticleIds).toEqual([a, a]);
      expect(result.effectiveContentChangedArticleIds).toEqual([a, ...result.createdArticleIds]);
      expect(db.prepare("select article_id, title from article_fts order by title").all()).toEqual([
        { article_id: a, title: "finalized" }, { article_id: b, title: "kept" },
        { article_id: result.createdArticleIds[0], title: "newest" }
      ]);
      expect(db.prepare("select article_id from article_fts where article_fts match 'finalized'").pluck().all()).toEqual([a]);
    } finally { db.close(); }
  });

  it("reuses one article for a same-batch duplicate URL with different GUIDs", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const service = new FeedRefreshService({
        db,
        feeds,
        articles,
        fetcher: feedFetcher(
          rssWithItems([
            { title: "Same first", link: "https://example.com/same", guid: "same-a" },
            { title: "Same second", link: "https://example.com/same", guid: "same-b" },
            { title: "Same second", link: "https://example.com/same", guid: "same-c" },
            { title: "Unrelated", link: "https://example.com/unrelated", guid: "unrelated" }
          ])
        ),
        resolveHostname: publicTestResolver,
        now: () => 1000
      });

      const result = await service.addFeed({ feedUrl: "https://example.com/feed.xml" });

      expect(result.articlesSeen).toBe(4);
      expect(result.articlesCreated).toBe(2);
      expect(result.articlesUpdated).toBe(2);
      expect(result.effectiveContentChangedArticleIds).toEqual(result.articleIds);
      expect(result.articleIds).toHaveLength(2);
      expect(articleCountForFeed(db, result.feed.id)).toBe(2);
      const same = articles.findByFeedIdAndCanonicalUrl(
        result.feed.id,
        "https://example.com/same"
      );
      expect(same?.title).toBe("Same second");
      expect(
        articles.findByFeedIdAndCanonicalUrl(result.feed.id, "https://example.com/unrelated")
      ).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("skips a GUID moved onto another existing article's URL without losing either identity", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const actions = new SqliteArticleActionRepository(db);
      let xml = rssWithItems([
        { title: "Alpha", link: "https://example.com/a", guid: "alpha" },
        { title: "Beta", link: "https://example.com/b", guid: "beta" }
      ]);
      const service = new FeedRefreshService({
        db,
        feeds,
        articles,
        fetcher: async () => new Response(xml),
        resolveHostname: publicTestResolver,
        now: () => 1000
      });

      const first = await service.addFeed({ feedUrl: "https://example.com/feed.xml" });
      const alpha = articles.findByFeedIdAndCanonicalUrl(first.feed.id, "https://example.com/a");
      const beta = articles.findByFeedIdAndCanonicalUrl(first.feed.id, "https://example.com/b");
      expect(alpha).not.toBeNull();
      expect(beta).not.toBeNull();
      actions.record({ articleId: beta?.id ?? "", type: "favorite", now: 1001 });

      xml = rssWithItems([
        { title: "Beta moved", link: "https://example.com/a", guid: "beta" },
        { title: "Gamma", link: "https://example.com/c", guid: "gamma" }
      ]);
      const refreshed = await service.refreshFeed(first.feed.id);

      expect(refreshed.articlesSeen).toBe(2);
      expect(refreshed.articlesCreated).toBe(1);
      expect(refreshed.articlesUpdated).toBe(0);
      expect(
        articles.findByFeedIdAndCanonicalUrl(first.feed.id, "https://example.com/a")?.id
      ).toBe(alpha?.id);
      expect(
        articles.findByFeedIdAndCanonicalUrl(first.feed.id, "https://example.com/a")?.title
      ).toBe("Alpha");
      expect(articles.findById(beta?.id ?? "")?.canonicalUrl).toBe("https://example.com/b");
      expect(articles.findDetailById(beta?.id ?? "")?.state.favorited).toBe(true);
      expect(
        articles.findByFeedIdAndCanonicalUrl(first.feed.id, "https://example.com/c")
      ).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("keeps read and favorite state when a later refresh changes the GUID", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const actions = new SqliteArticleActionRepository(db);
      let xml = rssWithItems([
        { title: "Alpha", link: "https://example.com/alpha", guid: "alpha-1" }
      ]);
      const service = new FeedRefreshService({
        db,
        feeds,
        articles,
        fetcher: async () => new Response(xml),
        resolveHostname: publicTestResolver,
        now: () => 1000
      });

      const first = await service.addFeed({ feedUrl: "https://example.com/feed.xml" });
      const original = articles.findByFeedIdAndCanonicalUrl(
        first.feed.id,
        "https://example.com/alpha"
      );
      expect(original).not.toBeNull();
      actions.record({ articleId: original?.id ?? "", type: "favorite", now: 1001 });
      actions.record({ articleId: original?.id ?? "", type: "mark_read", now: 1002 });

      xml = rssWithItems([
        { title: "Alpha renamed", link: "https://example.com/alpha", guid: "alpha-2" },
        { title: "Beta", link: "https://example.com/beta", guid: "beta-1" }
      ]);
      const refreshed = await service.refreshFeed(first.feed.id);

      expect(refreshed.articlesSeen).toBe(2);
      expect(refreshed.articlesCreated).toBe(1);
      expect(refreshed.articlesUpdated).toBe(1);
      expect(articleCountForFeed(db, first.feed.id)).toBe(2);
      const same = articles.findByFeedIdAndCanonicalUrl(
        first.feed.id,
        "https://example.com/alpha"
      );
      expect(same?.id).toBe(original?.id);
      expect(same?.title).toBe("Alpha renamed");
      const detail = articles.findDetailById(original?.id ?? "");
      expect(detail?.state.favorited).toBe(true);
      expect(detail?.state.read).toBe(true);
    } finally {
      db.close();
    }
  });

  it("indexes only final feed content and rolls back both tables if the index flush fails", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const items = Array.from({ length: 12 }, (_, i) => ({
        title: `Original ${i}`, link: `https://example.com/${i}`, guid: `before-${i}`
      }));
      let xml = rssWithItems([...items, { ...items[11]!, title: "Replacement", guid: "changed" }]);
      const service = new FeedRefreshService({ db, feeds, articles, fetcher: () => feedFetcher(xml)(),
        resolveHostname: publicTestResolver });
      const first = await service.addFeed({ feedUrl: "https://example.com/feed.xml" });
      const id = first.articleIds[11]!;
      const indexed = () => db.prepare("select title, content_text from article_fts where article_id = ?").all(id);
      const final = [{ title: "Replacement", content_text: "Replacement summary" }];
      expect(indexed()).toEqual(final);
      await service.refreshFeed(first.feed.id);
      expect(indexed()).toEqual(final);
      expect(db.prepare("select count(*) from article_fts").pluck().get()).toBe(12);
      xml = rssWithItems([{ ...items[11]!, title: "Uncommitted" }]);
      db.exec("create temp table article_fts (article_id text, title text check(0), summary text, content_text text)");
      try {
        await expect(service.refreshFeed(first.feed.id)).rejects.toThrow(/CHECK constraint/i);
      } finally {
        db.exec("drop table temp.article_fts");
      }
      expect(indexed()).toEqual(final);
      expect(articles.findById(id)?.title).toBe("Replacement");
      expect(articles.findDetailById(id)?.contentText).toContain("Replacement summary");
    } finally {
      db.close();
    }
  });

  it("does not merge equal article URLs from different feeds", async () => {
    const db = fixtureDb();
    try {
      const feeds = new SqliteFeedRepository(db);
      const articles = new SqliteArticleRepository(db);
      const service = new FeedRefreshService({
        db,
        feeds,
        articles,
        fetcher: feedFetcher(
          rssWithItems([
            { title: "Shared", link: "https://example.com/shared", guid: "shared" }
          ])
        ),
        resolveHostname: publicTestResolver,
        now: () => 1000
      });

      const first = await service.addFeed({ feedUrl: "https://example.com/feed-one.xml" });
      const second = await service.addFeed({ feedUrl: "https://example.com/feed-two.xml" });

      expect(articleCountForFeed(db, first.feed.id)).toBe(1);
      expect(articleCountForFeed(db, second.feed.id)).toBe(1);
      expect(
        articles.findByFeedIdAndCanonicalUrl(first.feed.id, "https://example.com/shared")?.id
      ).not.toBe(
        articles.findByFeedIdAndCanonicalUrl(second.feed.id, "https://example.com/shared")?.id
      );
    } finally {
      db.close();
    }
  });
});

function fixtureDb(): DibaoDatabase {
  const dir = mkdtempSync(join(tmpdir(), "dibao-feed-refresh-"));
  return openDatabase(join(dir, "test.sqlite"), { migrate: true });
}

function articleCountForFeed(db: DibaoDatabase, feedId: string): number {
  const row = db
    .prepare("select count(*) as count from articles where feed_id = ?")
    .get(feedId) as { count: number };
  return row.count;
}

function rssWithItems(items: Array<{ title: string; link: string; guid: string }>): string {
  return `<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Identity Fixture</title>
    <link>https://example.com/</link>
    <description>Identity fixture</description>
    ${items
      .map(
        (item) => `<item>
      <title>${item.title}</title>
      <link>${item.link}</link>
      <guid>${item.guid}</guid>
      <description>${item.title} summary</description>
    </item>`
      )
      .join("")}
  </channel>
</rss>`;
}

function feedFetcher(xml: string) {
  return async (): Promise<FeedFetchResponse> => new Response(xml);
}

function fixtureRss(): string {
  return `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Example Feed</title>
    <link>https://example.com/</link>
    <description>Fixture feed</description>
    <item>
      <title>Alpha</title>
      <link>https://example.com/alpha</link>
      <guid>alpha</guid>
      <description>Alpha summary</description>
      <content:encoded><![CDATA[<p>Feed only alpha body</p>]]></content:encoded>
    </item>
    <item>
      <title>Broken</title>
      <link>https://example.com/broken</link>
      <guid>broken</guid>
      <description>Broken summary</description>
      <content:encoded><![CDATA[<p>Feed only broken body</p>]]></content:encoded>
    </item>
  </channel>
</rss>`;
}
