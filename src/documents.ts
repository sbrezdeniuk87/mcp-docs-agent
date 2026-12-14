import { pool } from "./db.js";

export async function getDocument(id: string): Promise<string | null> {
  const result = await pool.query<{ content: string }>(
    "SELECT content FROM documents WHERE id = $1",
    [id],
  );

  return result.rows[0]?.content ?? null;
}

export interface IndexState {
  content: string;
  /** Fingerprint of the content + config the current chunks were built from; null = never. */
  indexFingerprint: string | null;
}

export async function getIndexState(id: string): Promise<IndexState | null> {
  const result = await pool.query<IndexState>(
    `SELECT content, index_fingerprint AS "indexFingerprint" FROM documents WHERE id = $1`,
    [id],
  );

  return result.rows[0] ?? null;
}

export async function listDocumentIds(): Promise<string[]> {
  const result = await pool.query<{ id: string }>("SELECT id FROM documents ORDER BY id");

  return result.rows.map((item) => item.id);
}

export async function createDocument(id: string, content: string): Promise<boolean> {
  const result = await pool.query(
    "INSERT INTO documents (id, content) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
    [id, content],
  );

  return result.rowCount === 1;
}

export type UpdateResult = "updated" | "document_not_found" | "text_not_found";

export async function updateDocument(
  id: string,
  oldStr: string,
  newStr: string,
): Promise<UpdateResult> {
  // strpos (not LIKE): oldStr is matched literally, so % and _ from the LLM aren't wildcards.
  const result = await pool.query(
    `UPDATE documents
        SET content = replace(content, $2, $3), updated_at = now()
      WHERE id = $1 AND strpos(content, $2) > 0`,
    [id, oldStr, newStr],
  );

  if (result.rowCount === 1) {
    return "updated";
  }

  // Happy path stays one query; the extra lookup only runs on failure, to tell the agent why.
  return (await documentExists(id)) ? "text_not_found" : "document_not_found";
}

async function documentExists(id: string): Promise<boolean> {
  const result = await pool.query("SELECT 1 FROM documents WHERE id = $1", [id]);

  return result.rowCount === 1;
}

export async function deleteDocument(id: string): Promise<boolean> {
  // Chunks go with it: chunks.document_id has ON DELETE CASCADE.
  const result = await pool.query("DELETE FROM documents WHERE id = $1", [id]);

  return result.rowCount === 1;
}
