-- 001 uses internal-content FTS5. c0 is the UNINDEXED article_id,
-- id is the FTS rowid (NOT articles.rowid). SQLite maintains this ordinary
-- non-unique index, including for older writers. Never write shadow rows.
create index idx_article_fts_article on article_fts_content(c0);

-- Live chronological traversal, also covering feed visibility for unread counts.
create index idx_reader_time on articles(
  coalesce(published_at, discovered_at) desc, id desc, feed_id
) where deleted_at is null and status != 'deleted';

-- Each batch of the reader sidebar samples the most recent items per feed.
-- Avoid sorting each feed's whole archive on the HTTP thread.
create index idx_reader_feed_time on articles(
  feed_id, coalesce(published_at, discovered_at) desc, id
) where deleted_at is null and status != 'deleted';

-- Match the order of the article_states primary key. Global counts can
-- stream a set difference instead of doing one random lookup per article.
-- The identical unary + in countUnseen is intentional: make this partial
-- index ineligible for unrelated joins. IS NULL is independent of affinity.
create index idx_reader_live_id on articles(id, feed_id)
  where +deleted_at is null and status != 'deleted';

create index idx_reader_window on article_rank_scores(rank_context, rerank_window_id)
  where rerank_window_id is not null;

-- A terminal backfill check should not read vector blobs or article bodies
-- for already indexed articles.
create index idx_embedding_revision on article_embeddings(article_id, embedding_index_id, content_hash);
