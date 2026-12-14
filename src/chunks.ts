import { type Embedding } from "./embeddings.js";
import { pool } from "./db.js";

export interface ReplaceChunksInput {
  documentId: string;
  /** The content the chunks were built from. */
  sourceContent: string;
  /** Stored on the document with the chunks (see indexFingerprint in indexer.ts). */
  fingerprint: string;
  chunks: readonly string[];
  embeddings: readonly Embedding[];
}

/**
 * "replaced": the document's chunks are now `chunks`.
 * "superseded": nothing written, because the document changed (or was deleted) after
 * `sourceContent` was read. A newer re-index is responsible for it.
 */
export type ReplaceChunksResult = "replaced" | "superseded";

/**
 * Replaces a document's chunks, but only if the document still has `sourceContent`.
 *
 * Embedding runs outside any transaction (it's slow), so two re-indexes of one document
 * can overlap. Without a guard, the one that started with older content but finished last
 * would overwrite the newer chunks (lost update), and two DELETE + INSERT transactions
 * would collide on UNIQUE (document_id, chunk_index). So, in one transaction:
 * lock the document row (FOR UPDATE: concurrent re-indexes and edits of it wait), check
 * its content is still the one we embedded, then swap the chunks and the fingerprint.
 */
export async function replaceChunks({
  documentId,
  sourceContent,
  fingerprint,
  chunks,
  embeddings,
}: ReplaceChunksInput): Promise<ReplaceChunksResult> {
  if (chunks.length !== embeddings.length) {
    throw new Error(
      `replaceChunks: got ${chunks.length} chunks but ${embeddings.length} embeddings for "${documentId}"`,
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Compared in SQL, so only a boolean comes back. No row = deleted meanwhile.
    const current = await client.query<{ current: boolean }>(
      "SELECT content = $2 AS current FROM documents WHERE id = $1 FOR UPDATE",
      [documentId, sourceContent],
    );
    if (!current.rows[0]?.current) {
      await client.query("ROLLBACK");
      return "superseded";
    }

    await client.query("DELETE FROM chunks WHERE document_id = $1", [documentId]);
    // One INSERT for all chunks (not one round trip per chunk) keeps the row lock short.
    // Vectors travel as text ('[0.1,...]') and are cast per element.
    await client.query(
      `INSERT INTO chunks (document_id, chunk_index, content, embedding)
       SELECT $1, t.ord - 1, t.content, t.embedding::vector
         FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(content, embedding, ord)`,
      [documentId, chunks, embeddings.map((e) => JSON.stringify(e))],
    );
    await client.query("UPDATE documents SET index_fingerprint = $2 WHERE id = $1", [
      documentId,
      fingerprint,
    ]);

    await client.query("COMMIT");
    return "replaced";
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export interface ChunkMatch {
  documentId: string;
  chunkIndex: number;
  content: string;
  /** Cosine similarity: 1 = same meaning, ~0 = unrelated. */
  score: number;
}

/**
 * Returns the k chunks closest to `embedding` by cosine distance.
 * ORDER BY <distance operator> LIMIT is the shape the HNSW index can serve;
 * sorting by the computed score instead could force a full scan.
 */
export async function searchChunks(embedding: Embedding, k: number): Promise<ChunkMatch[]> {
  const result = await pool.query<ChunkMatch>(
    `SELECT document_id AS "documentId",
            chunk_index AS "chunkIndex",
            content,
            1 - (embedding <=> $1::vector) AS score
       FROM chunks
      WHERE embedding IS NOT NULL
      ORDER BY embedding <=> $1::vector
      LIMIT $2`,
    [JSON.stringify(embedding), k],
  );

  return result.rows;
}

/**
 * Keyword search: chunks matching any word of the question (OR tsquery, see
 * toOrTsQuery), best ts_rank_cd first. `WHERE content_tsv @@ query` is what the GIN
 * index serves. `score` is ts_rank_cd: comparable only within one query, not to cosine.
 */
export async function searchChunksFullText(orQuery: string, k: number): Promise<ChunkMatch[]> {
  if (!orQuery) return [];

  const result = await pool.query<ChunkMatch>(
    `SELECT document_id AS "documentId",
            chunk_index AS "chunkIndex",
            content,
            ts_rank_cd(content_tsv, query) AS score
       FROM chunks, to_tsquery('english', $1) AS query
      WHERE content_tsv @@ query
      ORDER BY score DESC, document_id, chunk_index
      LIMIT $2`,
    [orQuery, k],
  );

  return result.rows;
}

export interface ChunkStats {
  chunks: number;
  documents: number;
  avgChars: number;
  maxChars: number;
}

/** Index summary, recorded with eval runs so results say which index they were measured on. */
export async function getChunkStats(): Promise<ChunkStats> {
  const result = await pool.query<ChunkStats>(
    `SELECT count(*)::int                          AS chunks,
            count(DISTINCT document_id)::int       AS documents,
            coalesce(round(avg(length(content))), 0)::int AS "avgChars",
            coalesce(max(length(content)), 0)::int AS "maxChars"
       FROM chunks`,
  );
  return result.rows[0]!;
}
