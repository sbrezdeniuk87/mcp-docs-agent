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
        [documentId, i, chunks[i], JSON.stringify(embeddings[i])]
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