import { describe, expect, it } from "vitest";
import { indexFingerprint, type IndexConfig } from "../index-fingerprint.js";

const config: IndexConfig = {
  modelId: "model-a",
  dimensions: 384,
  chunkOptions: { maxChars: 400, overlap: 50, overlapBoundary: "sentence" },
};

describe("indexFingerprint", () => {
  it("is stable for the same content and config", () => {
    expect(indexFingerprint("hello", config)).toBe(indexFingerprint("hello", { ...config }));
    expect(indexFingerprint("hello", config)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes with the content", () => {
    expect(indexFingerprint("hello", config)).not.toBe(indexFingerprint("hello!", config));
  });

  it.each<[string, Partial<IndexConfig>]>([
    ["model", { modelId: "model-b" }],
    ["dimensions", { dimensions: 768 }],
    ["maxChars", { chunkOptions: { ...config.chunkOptions, maxChars: 800 } }],
    ["overlap", { chunkOptions: { ...config.chunkOptions, overlap: 0 } }],
    ["overlapBoundary", { chunkOptions: { ...config.chunkOptions, overlapBoundary: "word" } }],
  ])("changes with the %s", (_, change) => {
    expect(indexFingerprint("hello", config)).not.toBe(
      indexFingerprint("hello", { ...config, ...change }),
    );
  });

  it("treats a missing overlapBoundary as the default 'char'", () => {
    const implicit = { ...config, chunkOptions: { maxChars: 400, overlap: 50 } };
    const explicit = {
      ...config,
      chunkOptions: { maxChars: 400, overlap: 50, overlapBoundary: "char" as const },
    };
    expect(indexFingerprint("x", implicit)).toBe(indexFingerprint("x", explicit));
  });
});
