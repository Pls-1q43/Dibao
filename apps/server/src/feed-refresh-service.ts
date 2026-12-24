import { createHash } from "node:crypto";
import { setImmediate as delayImmediate, setTimeout as yieldTimer } from "node:timers/promises";
import {
  FeedParseError,
  normalizeFeedUrl,
  parseFeedXml,
  type ParsedFeed,
  type ParsedFeedItem
} from "@dibao/rss";
import type {
  ArticleRow,
  ArticleRepository,
  DibaoDatabase,
  FeedRepository,
  FeedRow
} from "@dibao/db";
import {
  controlledFetchText,
  feedFetchAllowCidrs,
  feedFetchAllowPrivateNetwork,
  feedFetchMaxBytes,
  type ControlledFetcher,
  type ControlledFetchResponse,
  type FetchPrivacyWarning,
  type HostnameResolver
} from "./controlled-fetch.js";
import type { FullContentExtractionService } from "./full-content-extraction-service.js";

export type FeedFetchResponse = ControlledFetchResponse;

export type FeedFetcher = ControlledFetcher;

export type FeedIngestionErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PROVIDER_ERROR";

export class FeedIngestionError extends Error {
  constructor(
    readonly code: FeedIngestionErrorCode,
    readonly statusCode: number,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "FeedIngestionError";
  }
}

export type FeedRefreshResult = {
  jobId: string;
  feed: FeedRow;
  articleIds: string[];
  createdArticleIds: string[];
  updatedArticleIds: string[];
  effectiveContentChangedArticleIds: string[];
  articlesSeen: number;
  articlesCreated: number;
  articlesUpdated: number;
  fullContent: {
    attempted: number;
    succeeded: number;
    failed: number;
    skipped: number;
  };
};

export type FeedRefreshServiceOptions = {
  db: DibaoDatabase;
  readerWaiting?: () => boolean;
  navigationRemaining?: () => number;
  feeds: FeedRepository;
  articles: ArticleRepository;
  fetcher?: FeedFetcher;
  fullContentExtractor?: Pick<FullContentExtractionService, "extract">;
  onFetchWarning?: (warning: FetchPrivacyWarning) => void;
  resolveHostname?: HostnameResolver;
  now?: () => number;
};

const FEED_WRITE_BATCH_SIZE = 10;

export class FeedRefreshService {
  private readonly fetcher: FeedFetcher | undefined;
  private readonly now: () => number;

  constructor(private readonly options: FeedRefreshServiceOptions) {
    this.fetcher = options.fetcher;
    this.now = options.now ?? Date.now;
  }

  async addFeed(input: { feedUrl: string; folderId?: string | null }): Promise<FeedRefreshResult> {
    const feedUrl = normalizeHttpFeedUrl(input.feedUrl);
    const parsed = await this.fetchAndParse(feedUrl);

    return this.writeParsedFeed({
      feedId: feedIdForUrl(feedUrl),
      feedUrl,
      folderId: input.folderId ?? null,
      parsed
    });
  }

  async refreshFeed(feedId: string): Promise<FeedRefreshResult> {
    const existing = this.options.feeds.findById(feedId);
    if (!existing) {
      throw new FeedIngestionError("NOT_FOUND", 404, "Feed not found");
    }

    try {
      const navigation = this.options.navigationRemaining;
      const parsed = await this.fetchAndParse(existing.feedUrl, navigation);
      // A document can also arrive during parsing. This uses the same fixed
      // deadline, not a new grace period. No transaction is held across await.
      const remaining = navigation?.();
      if (remaining) await yieldTimer(remaining);
      return this.writeParsedFeed({
        feedId: existing.id,
        feedUrl: existing.feedUrl,
        folderId: existing.folderId,
        recheckFeed: Boolean(navigation),
        parsed
      });
    } catch (error) {
      if (error instanceof FeedIngestionError && error.code === "PROVIDER_ERROR") {
        this.options.feeds.recordFetchFailure(existing.id, error.message, this.now());
      }
      throw error;
    }
  }

  async fetchAndParse(feedUrl: string, navigation?: () => number): Promise<ParsedFeed> {
    let result: { response: FeedFetchResponse; body: string };
    try {
      result = await controlledFetchText(feedUrl, {
        fetcher: this.fetcher,
        headers: {
          accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
        },
        allowPrivateNetwork: feedFetchAllowPrivateNetwork(),
        allowCidrs: feedFetchAllowCidrs(),
        maxBytes: feedFetchMaxBytes(),
        onWarning: this.options.onFetchWarning,
        resolveHostname: this.options.resolveHostname
      });
    } catch (error) {
      throw new FeedIngestionError("PROVIDER_ERROR", 502, "Feed fetch failed", {
        cause: errorMessage(error)
      });
    }

    const response = result.response;
    if (!response.ok) {
      throw new FeedIngestionError("PROVIDER_ERROR", 502, "Feed fetch failed", {
        status: response.status,
        statusText: response.statusText ?? null
      });
    }

    // The network body is complete. Yield once before CPU-heavy XML/FTS work,
    // without holding a socket, a write lock or a database snapshot.
    const remaining = navigation?.();
    if (remaining) await yieldTimer(remaining);
    try {
      return parseFeedXml(result.body, feedUrl);
    } catch (error) {
      throw new FeedIngestionError("PROVIDER_ERROR", 502, "Feed parse failed", {
        cause: error instanceof FeedParseError ? error.message : errorMessage(error)
      });
    }
  }

  async writeParsedFeed(input: {
    feedId: string;
    feedUrl: string;
    folderId: string | null;
    parsed: ParsedFeed;
    recheckFeed?: boolean;
  }): Promise<FeedRefreshResult> {
    const fetchedAt = this.now();
    const fullContent = {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0
    };
    const finalChangedIds = new Set<string>();
    const saveFeed = () => {
      const existingFeed = this.options.feeds.findById(input.feedId);
      // Don't restore a removed or changed subscription after yielding. The
      // ordinary retry, if still relevant, will fetch the current URL instead.
      if (input.recheckFeed && (!existingFeed?.enabled || existingFeed.feedUrl !== input.feedUrl)) {
        throw new FeedIngestionError("CONFLICT", 409, "Feed changed while refreshing");
      }
      return this.options.feeds.upsert({
        id: input.feedId,
        folderId: input.recheckFeed ? existingFeed!.folderId : input.folderId,
        title: input.parsed.title,
        siteUrl: input.parsed.siteUrl,
        feedUrl: input.feedUrl,
        description: input.parsed.description,
        enabled: true,
        fullContentMode: existingFeed?.fullContentMode ?? "feed_only",
        now: fetchedAt
      });
    };
    const feed = input.recheckFeed ? this.options.db.transaction(saveFeed).immediate() : saveFeed();
    let articlesCreated = 0;
    let articlesUpdated = 0;
    const articleIds: string[] = [];
    const createdArticleIds: string[] = [];
    const updatedArticleIds: string[] = [];
    const records: Array<{
      article: ArticleRow;
      existingContentHash: string | null;
      item: ParsedFeedItem;
      feedContentHash: string;
    }> = [];
    const recordIndexByArticleId = new Map<string, number>();

    // A single large RSS transaction keeps SQLite's only writer lock for the
    // full feed/FTS write. Bound each lock window so the HTTP process can serve
    // session and list reads between batches.
    const waiting = this.options.readerWaiting;
    // Start conservatively on the separate writer. A cold feed can spend the
    // reader's entire budget before the first sample reaches the adaptive loop.
    // The existing fast-commit path grows back to the normal batch size.
    let batchSize = waiting ? 2 : FEED_WRITE_BATCH_SIZE;
    const prepare = (item: ParsedFeedItem) => {
      const feedContentHash = effectiveContentHash({
        title: item.title,
        summary: item.summary,
        contentHtml: item.contentHtml,
        contentText: item.contentText,
        source: "feed"
      });
      return { item, feedContentHash, articleInput: articleInputForFeedItem(feed, item, fetchedAt, feedContentHash) };
    };
    const prepared: Array<ReturnType<typeof prepare>> = [];
    for (let offset = 0; offset < input.parsed.items.length;) {
      // Keep an interrupted batch's tail. Do not rehash it on every yield.
      if (!prepared.length) prepared.push(...input.parsed.items.slice(offset, offset + batchSize).map(prepare));
      const startOffset = offset;
      // Only the dedicated worker has this hint. Never sleep with the WAL
      // writer reserved. A stale signal cannot prevent forward progress.
      if (waiting?.()) await yieldTimer(12);
      const write = () => {
        const result: typeof records = [];
        for (const [index, { item, feedContentHash, articleInput }] of prepared.entries()) {
          // Finish FTS for every processed item before yielding the writer.
          // Move the cursor even for skipped GUID conflicts and tombstones.
          if (index > 0 && waiting?.()) break;
          offset++;
          const existingById = this.options.articles.findById(articleInput.id);
          const canonicalUrlHolder =
            articleInput.canonicalUrl &&
            existingById?.canonicalUrl !== articleInput.canonicalUrl
              ? this.options.articles.findByFeedIdAndCanonicalUrl(
                  feed.id,
                  articleInput.canonicalUrl
                )
              : null;
          if (
            existingById &&
            canonicalUrlHolder &&
            canonicalUrlHolder.id !== existingById.id
          ) {
            // The feed moved this GUID onto a URL another live article owns. Neither
            // identity can be rebound without orphaning history, so skip the item.
            continue;
          }
          const existing = existingById ?? canonicalUrlHolder;
          const existingContentHash = existing?.contentHash ?? null;
          const article = this.options.articles.upsert(articleInput);
          if (isRetentionDeletedArticle(article)) {
            continue;
          }

          this.options.articles.upsertContent({
            articleId: article.id,
            contentHtml: item.contentHtml,
            contentText: item.contentText,
            extractionStatus: "feed_only",
            extractedAt: fetchedAt,
            contentHash: feedContentHash,
            now: fetchedAt
          });
          result.push({ article, existingContentHash, item, feedContentHash });
          if (existing) {
            articlesUpdated += 1;
            updatedArticleIds.push(article.id);
          } else {
            articlesCreated += 1;
            createdArticleIds.push(article.id);
          }
        }
        return result;
      };
      const { articles } = this.options;
      const writeStart = performance.now();
      const batch = this.options.db.transaction(() =>
        articles.withFeedBatchIndexing ? articles.withFeedBatchIndexing(write) : write()
      ).immediate();
      const writeMs = performance.now() - writeStart;
      prepared.splice(0, offset - startOffset);
      for (const record of batch) {
        const existingIndex = recordIndexByArticleId.get(record.article.id);
        if (existingIndex === undefined) {
          recordIndexByArticleId.set(record.article.id, records.length);
          articleIds.push(record.article.id);
          records.push(record);
          continue;
        }
        // Use the final content but compare it with the state before this refresh,
        // not an intermediate duplicate that may already have the same hash.
        records[existingIndex] = {
          ...record,
          existingContentHash: records[existingIndex]!.existingContentHash
        };
      }
      // Let another process take the WAL writer between batches. An immediate
      // alone can reacquire it on the same turn, starving online actions.
      if (offset < input.parsed.items.length) {
        // On a constrained host leave at least two 4ms reader retry turns
        // after an expensive commit. Shrink only slow batches, not the feed.
        if (writeMs > 60) batchSize = Math.max(2, Math.floor(batchSize / 2));
        else if (writeMs < 15) batchSize = Math.min(FEED_WRITE_BATCH_SIZE, batchSize + 1);
        await yieldTimer(writeMs >= 20 ? 10 : 1);
      } else {
        await delayImmediate();
      }
    }

    this.options.feeds.recordFetchSuccess(feed.id, fetchedAt);
    const updatedFeed = this.options.feeds.findById(feed.id);
    if (!updatedFeed) {
      throw new Error(`Failed to load refreshed feed: ${feed.id}`);
    }
    const result = {
      jobId: syncJobId(feed.id, fetchedAt),
      feed: updatedFeed,
      articleIds,
      createdArticleIds,
      updatedArticleIds,
      records,
      articlesSeen: input.parsed.items.length,
      articlesCreated,
      articlesUpdated
    };

    for (const record of result.records) {
      let finalContentHash = record.feedContentHash;
      if (
        result.feed.fullContentMode === "fetch_full_content" &&
        this.options.fullContentExtractor
      ) {
        fullContent.attempted += 1;
        try {
          const extracted = await this.options.fullContentExtractor.extract(record.item.url);
          if (extracted.status === "success") {
            fullContent.succeeded += 1;
            finalContentHash = effectiveContentHash({
              title: record.item.title,
              summary: record.item.summary,
              contentHtml: extracted.contentHtml,
              contentText: extracted.contentText,
              source: "full_content"
            });
            this.options.articles.upsertContent({
              articleId: record.article.id,
              contentHtml: extracted.contentHtml,
              contentText: extracted.contentText,
              extractionStatus: "success",
              extractionError: null,
              extractedAt: fetchedAt,
              contentHash: finalContentHash,
              now: fetchedAt
            });
          } else {
            if (extracted.status === "failed") {
              fullContent.failed += 1;
            } else {
              fullContent.skipped += 1;
            }
            this.options.articles.upsertContent({
              articleId: record.article.id,
              contentHtml: record.item.contentHtml,
              contentText: record.item.contentText,
              extractionStatus: extracted.status,
              extractionError: extracted.error,
              extractedAt: fetchedAt,
              contentHash: record.feedContentHash,
              now: fetchedAt
            });
          }
        } catch (error) {
          fullContent.failed += 1;
          this.options.articles.upsertContent({
            articleId: record.article.id,
            contentHtml: record.item.contentHtml,
            contentText: record.item.contentText,
            extractionStatus: "failed",
            extractionError: errorMessage(error),
            extractedAt: fetchedAt,
            contentHash: record.feedContentHash,
            now: fetchedAt
          });
        }
      }
      if (record.existingContentHash !== finalContentHash) {
        finalChangedIds.add(record.article.id);
      }
    }

    this.options.feeds.recordFetchSuccess(result.feed.id, fetchedAt);
    const finalFeed = this.options.feeds.findById(result.feed.id);
    if (!finalFeed) {
      throw new Error(`Failed to load refreshed feed: ${result.feed.id}`);
    }

    const effectiveContentChangedArticleIds = [...finalChangedIds];

    return {
      jobId: result.jobId,
      feed: finalFeed,
      articleIds: result.articleIds,
      createdArticleIds: result.createdArticleIds,
      updatedArticleIds: result.updatedArticleIds,
      effectiveContentChangedArticleIds,
      articlesSeen: result.articlesSeen,
      articlesCreated: result.articlesCreated,
      articlesUpdated: result.articlesUpdated,
      fullContent
    };
  }
}

function normalizeHttpFeedUrl(input: string): string {
  let feedUrl: string;
  try {
    feedUrl = normalizeFeedUrl(input);
  } catch {
    throw new FeedIngestionError("VALIDATION_ERROR", 400, "feedUrl must be a valid URL");
  }

  const protocol = new URL(feedUrl).protocol;
  if (protocol !== "http:" && protocol !== "https:") {
    throw new FeedIngestionError("VALIDATION_ERROR", 400, "feedUrl must use http or https");
  }

  return feedUrl;
}

export function articleInputForFeedItem(
  feed: FeedRow,
  item: ParsedFeedItem,
  now: number,
  contentHash = effectiveContentHash({
    title: item.title,
    summary: item.summary,
    contentHtml: item.contentHtml,
    contentText: item.contentText,
    source: "feed"
  })
) {
  const canonicalUrl = canonicalizeArticleUrl(item.url);
  const guid = cleanOptional(item.guid);
  const dedupeKey = articleDedupeKey({ canonicalUrl, guid, item });

  return {
    id: articleIdForDedupeKey(feed.id, dedupeKey),
    feedId: feed.id,
    guid,
    url: item.url,
    canonicalUrl,
    title: item.title,
    author: cleanOptional(item.author),
    summary: cleanOptional(item.summary),
    publishedAt: item.publishedAt,
    discoveredAt: now,
    contentHash,
    dedupeKey,
    status: "active" as const,
    now
  };
}

function articleDedupeKey(input: {
  canonicalUrl: string | null;
  guid: string | null;
  item: ParsedFeedItem;
}): string {
  // MVP dedupe is intentionally stable and inspectable: GUID, then URL, then title/date.
  if (input.guid) {
    return `guid:${input.guid}`;
  }

  if (input.canonicalUrl) {
    return `url:${input.canonicalUrl}`;
  }

  return `fallback:${input.item.title}|${input.item.publishedAt ?? ""}`;
}

function canonicalizeArticleUrl(value: string): string | null {
  try {
    const url = new URL(value);
    url.hash = "";
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return null;
  }
}

function cleanOptional(value: string | null): string | null {
  const cleaned = value?.trim();
  return cleaned ? cleaned : null;
}

function isRetentionDeletedArticle(article: ArticleRow): boolean {
  return article.status === "deleted" || article.deletedAt !== null;
}

export function feedIdForUrl(feedUrl: string): string {
  return hashId("feed", feedUrl);
}

export function articleIdForDedupeKey(feedId: string, dedupeKey: string): string {
  return hashId("article", `${feedId}|${dedupeKey}`);
}

function syncJobId(feedId: string, fetchedAt: number): string {
  return `sync_${hashText(`${feedId}|${fetchedAt}`)}`;
}

export function effectiveContentHash(input: {
  title: string;
  summary?: string | null;
  contentText?: string | null;
  contentHtml?: string | null;
  source: "feed" | "full_content";
}): string {
  return hashText(
    [
      `source:${input.source}`,
      input.title,
      input.summary ?? "",
      input.contentHtml ?? "",
      input.contentText ?? ""
    ].join("\n")
  );
}

function hashId(prefix: string, value: string): string {
  return `${prefix}_${hashText(value).slice(0, 20)}`;
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
