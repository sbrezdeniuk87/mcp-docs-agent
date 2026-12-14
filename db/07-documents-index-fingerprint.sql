-- Which version of a document its chunks were built from: sha256 of the content plus the
-- index configuration (embedding model, chunk options), set in the same transaction that
-- writes the chunks. Startup indexing skips documents whose fingerprint still matches.
-- NULL = never indexed (or indexed before this column existed): indexed on the next start.
-- Idempotent; apply to an existing database with:
--   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/07-documents-index-fingerprint.sql
ALTER TABLE documents ADD COLUMN IF NOT EXISTS index_fingerprint TEXT;
