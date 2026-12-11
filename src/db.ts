import "dotenv/config";
import { Pool } from "pg";

const connectionString: string | undefined = process.env.DATABASE_URL;

if (!connectionString) throw new Error("DATABASE_URL is not set");

export const pool = new Pool({ connectionString });

export async function checkDb() {
  const result = await pool.query<{ extversion: string }>(
    "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
  );

  if (!result.rows[0]) throw new Error("pgvector extension is not installed");

  console.error("result.rows[0]", result.rows[0]);
}
