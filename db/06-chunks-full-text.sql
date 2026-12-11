-- Full-text search over chunks, for hybrid (keyword + vector) search.
-- A generated column keeps the tsvector in sync with content automatically: no trigger,
-- and replaceChunks doesn't need to know about it. 'english' = stemming + stop words.
-- Idempotent; apply to an existing database with:
--   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/06-chunks-full-text.sql
ALTER TABLE chunks
  ADD COLUMN IF NOT EXISTS content_tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('english', content)) STORED;

CREATE INDEX IF NOT EXISTS chunks_content_tsv_idx ON chunks USING gin (content_tsv);
