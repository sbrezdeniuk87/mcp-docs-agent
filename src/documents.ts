import { pool } from "./db.js";

export async function getDocument(id: string): Promise<string | null> {
  const result = await pool.query<{ content: string }>(
    "SELECT content FROM documents WHERE id = $1",
    [id]
  );

  return result.rows[0]?.content ?? null;
}

export async function listDocumentIds():Promise<string[]> {
  const result = await pool.query<{ id: string }>(
    "SELECT id FROM documents ORDER BY id"
  );

  return result.rows.map((item) => item.id);
}

export async function createDocument(id: string, content: string): Promise<boolean> {
  const result = await pool.query(
    "INSERT INTO documents (id, content) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
    [id, content]
  );

  return result.rowCount === 1;
}

export async function updateDocument(id: string, oldStr: string, newStr: string): Promise<boolean> {
  const result = await pool.query(
    "UPDATE documents SET content = replace(content, $2, $3), updated_at = now() WHERE id = $1",
    [id, oldStr, newStr]
  );

  return result.rowCount === 1;
}