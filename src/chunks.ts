import { type Embedding } from "./embeddings.js";
import { pool } from "./db.js";

export async function replaceChunks(
  documentId: string,
  chunks: readonly string[],
  embeddings: readonly Embedding[],
): Promise<void> {
  if (chunks.length !== embeddings.length) {
    throw new Error(
      `replaceChunks: got ${chunks.length} chunks but ${embeddings.length} embeddings for "${documentId}"`,
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM chunks WHERE document_id = $1", [documentId]);

    for (let i = 0; i < chunks.length; i++) {
      await client.query(
        "INSERT INTO chunks (document_id, chunk_index, content, embedding) VALUES ($1, $2, $3, $4::vector)",
        [documentId, i, chunks[i], JSON.stringify(embeddings[i])],
      );
    }

    await client.query("COMMIT");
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
