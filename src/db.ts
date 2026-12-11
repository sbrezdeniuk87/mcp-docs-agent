import "dotenv/config";
import { Pool } from "pg";
import { logger } from "./logger.js";

const connectionString: string | undefined = process.env.DATABASE_URL;

if (!connectionString) throw new Error("DATABASE_URL is not set");

export const pool = new Pool({ connectionString });

export async function checkDb() {
  const result = await pool.query<{ extversion: string }>(
    "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
  );

  if (!result.rows[0]) throw new Error("pgvector extension is not installed");

  // Fail fast: without the audit table (or its latest columns) every tool call would
  // run unaudited. trace_id is the newest column (db/05), so it proves both scripts ran.
  const audit = await pool.query<{ has_trace_id: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_name = 'agent_audit_log' AND column_name = 'trace_id'
     ) AS has_trace_id`,
  );

  if (!audit.rows[0]?.has_trace_id) {
    throw new Error(
      "agent_audit_log is missing or outdated: apply db/04-audit-log.sql and " +
        "db/05-audit-log-trace-ids.sql (see the comment at the top of each)",
    );
  }

  logger.info({ pgvector: result.rows[0].extversion }, "database ok");
}
