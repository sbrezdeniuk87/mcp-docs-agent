import { describe, it, expect } from "vitest";
import type { Embedding } from "../embeddings.js";
import { FakeEmbeddingProvider } from "./fake-embedding-provider.js";

function norm(vector: Embedding): number {
  return Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
}

describe("FakeEmbeddingProvider", () => {
  const provider = new FakeEmbeddingProvider();

  it("uses 384 dimensions by default, like all-MiniLM-L6-v2", () => {
    expect(provider.dimensions).toBe(384);
  });

  it("returns the same vector for the same text", async () => {
    const first = await provider.embed("hello");
    const second = await provider.embed("hello");

    expect(second).toEqual(first);
  });

  it("returns different vectors for different texts", async () => {
    const hello = await provider.embed("hello");
    const world = await provider.embed("world");

    expect(world).not.toEqual(hello);
  });

  it("returns vectors of length `dimensions`", async () => {
    const vector = await provider.embed("hello");

    expect(vector).toHaveLength(provider.dimensions);
  });

  it("supports custom dimensions", async () => {
    const small = new FakeEmbeddingProvider(8);

    expect(small.dimensions).toBe(8);
    expect(await small.embed("hello")).toHaveLength(8);
  });

  it("returns normalized vectors (L2 norm ≈ 1)", async () => {
    for (const text of ["hello", "a", "a much longer piece of text"]) {
      expect(norm(await provider.embed(text))).toBeCloseTo(1, 5);
    }
  });

  it("embedBatch keeps the order of input texts", async () => {
    const texts = ["first", "second", "third"];

    const batch = await provider.embedBatch(texts);
    const single = await Promise.all(texts.map((t) => provider.embed(t)));

    expect(batch).toEqual(single);
  });

  it("embedBatch returns an empty array for no texts", async () => {
    expect(await provider.embedBatch([])).toEqual([]);
  });

  it("handles an empty string without producing NaN", async () => {
    const vector = await provider.embed("");

    expect(vector.every(Number.isFinite)).toBe(true);
    expect(norm(vector)).toBeCloseTo(1, 5);
  });
});
