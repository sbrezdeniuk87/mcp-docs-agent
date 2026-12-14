import { readFile } from "node:fs/promises";
import { Client } from "pg";

// Schema only, no seeds: the tests create the documents they need.
// Every script is idempotent, so re-running on an existing test database is fine.
const SCHEMA_SCRIPTS = [
  "db/01-schema.sql",
  "db/04-audit-log.sql",
  "db/05-audit-log-trace-ids.sql",
  "db/06-chunks-full-text.sql",
  "db/07-documents-index-fingerprint.sql",
];

/** Creates the test database if it's missing and applies the schema. */
export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set (see vitest.db.config.ts)");

  const target = new URL(url);
  const dbName = decodeURIComponent(target.pathname.slice(1));
  const admin = new URL(url);
  admin.pathname = "/postgres";

  const adminClient = new Client({ connectionString: admin.toString() });
  await adminClient.connect();
  try {
    const exists = await adminClient.query("SELECT 1 FROM pg_database WHERE datname = $1", [
      dbName,
    ]);
    if (exists.rowCount === 0) {
      // Identifiers can't be parameters; quote it the way Postgres does.
      await adminClient.query(`CREATE DATABASE "${dbName.replaceAll('"', '""')}"`);
    }
  } finally {
    await adminClient.end();
  }

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    for (const script of SCHEMA_SCRIPTS) {
      await client.query(await readFile(script, "utf8"));
    }
  } finally {
    await client.end();
  }
}
