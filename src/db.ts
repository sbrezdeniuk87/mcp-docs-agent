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

  // Fail fast: without this table every tool call would run unaudited.
  const audit = await pool.query<{ name: string | null }>(
    "SELECT to_regclass('agent_audit_log')::text AS name",
  );

  if (!audit.rows[0]?.name) {
    throw new Error(
      "Table agent_audit_log is missing: apply db/04-audit-log.sql (see the comment at its top)",
    );
  }

  console.error(`Database OK (pgvector ${result.rows[0].extversion})`);
}
