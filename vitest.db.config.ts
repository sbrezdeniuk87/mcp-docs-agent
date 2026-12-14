import "dotenv/config";
import { defineConfig } from "vitest/config";
import { resolveTestDatabaseUrl } from "./src/test/db/test-database-url.js";

// Opt-in integration tests against a real Postgres + pgvector:
//   npm run test:db
// They run on a separate database (TEST_DATABASE_URL, default: DATABASE_URL with "_test"
// appended to the database name), created and migrated by global-setup.ts. The repositories
// read DATABASE_URL when the pool is created, so it is pointed at the test database here.
const testDatabaseUrl = resolveTestDatabaseUrl(process.env);
// globalSetup runs in this process; `test.env` below only reaches the test workers.
process.env.TEST_DATABASE_URL = testDatabaseUrl;

export default defineConfig({
  test: {
    include: ["src/test/db/**/*.test.ts"],
    globalSetup: ["src/test/db/global-setup.ts"],
    env: { DATABASE_URL: testDatabaseUrl, TEST_DATABASE_URL: testDatabaseUrl, LOG_LEVEL: "silent" },
    // All files share one database: run them one after another.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
