import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // Need a real Postgres: run with `npm run test:db` (vitest.db.config.ts).
    exclude: ["src/test/db/**", "node_modules/**"],
  },
});
