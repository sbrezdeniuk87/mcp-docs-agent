import { defineConfig } from "vitest/config";

// Opt-in config for slow tests that load the real embedding model.
export default defineConfig({
  test: {
    include: ["src/test/local-embedding-provider.test.ts"],
    env: { RUN_MODEL_TESTS: "1" },
  },
});
