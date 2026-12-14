import { readFile } from "node:fs/promises";
import type { ClientBase } from "pg";

// Every script is idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING), so applying them to
// a database that already has some or all of them is safe.
export const SCHEMA_SCRIPTS = [
  "01-schema.sql",
  "04-audit-log.sql",
  "05-audit-log-trace-ids.sql",
  "06-chunks-full-text.sql",
  "07-documents-index-fingerprint.sql",
];
export const SEED_SCRIPTS = ["02-seed.sql", "03-seed-long-docs.sql"];

/** db/ next to src/ or dist/: the same relative path from source and from the build. */
const DB_DIR = new URL("../db/", import.meta.url);

/** Arbitrary constant: the advisory lock that serializes concurrent migrations. */
const MIGRATION_LOCK_ID = 7_310_001;

/**
 * Applies the schema scripts (and optionally the seed documents) in order. Holds a session
 * advisory lock meanwhile: two instances starting together with DB_MIGRATE=1 would otherwise
 * race on CREATE ... IF NOT EXISTS, which isn't safe concurrently in Postgres.
 * Returns the scripts applied.
 */
export async function migrate(client: ClientBase, { seed = false } = {}): Promise<string[]> {
  const scripts = seed ? [...SCHEMA_SCRIPTS, ...SEED_SCRIPTS] : SCHEMA_SCRIPTS;

  await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
  try {
    for (const script of scripts) {
      await client.query(await readFile(new URL(script, DB_DIR), "utf8"));
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]);
  }
  return scripts;
}
