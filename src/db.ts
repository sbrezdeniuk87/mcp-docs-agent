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

  // Fail fast on a database older than the code: init scripts only run on a fresh volume,
  // so an existing database needs the later db/*.sql applied by hand.
  //  - agent_audit_log.trace_id (db/04 + db/05): without it every tool call runs unaudited;
  //  - chunks.content_tsv (db/06): keyword / hybrid search would fail on every query;
  //  - documents.index_fingerprint (db/07): indexing would fail for every document.
  const required = [
    {
      table: "agent_audit_log",
      column: "trace_id",
      scripts: "db/04-audit-log.sql, db/05-audit-log-trace-ids.sql",
    },
    { table: "chunks", column: "content_tsv", scripts: "db/06-chunks-full-text.sql" },
    {
      table: "documents",
      column: "index_fingerprint",
      scripts: "db/07-documents-index-fingerprint.sql",
    },
  ];
  const columns = await pool.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE (table_name, column_name) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
    [required.map((r) => r.table), required.map((r) => r.column)],
  );
  const missing = required.filter(
    (r) => !columns.rows.some((c) => c.table_name === r.table && c.column_name === r.column),
  );
  if (missing.length > 0) {
    throw new Error(
      "Database schema is outdated, apply: " +
        missing.map((m) => m.scripts).join(", ") +
        " (see the comment at the top of each file)",
    );
  }

  logger.info({ pgvector: result.rows[0].extversion }, "database ok");
}
