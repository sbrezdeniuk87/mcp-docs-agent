import { describe, it, expect } from "vitest";
import type { Embedding } from "../embeddings.js";
import { LocalEmbeddingProvider } from "../local-embedding-provider.js";
import { WorkerEmbeddingProvider } from "../worker-embedding-provider.js";

// Slow (loads a ~90 MB model, downloads it on the first run), so opt-in:
//   npm run test:model
const runModelTests = process.env.RUN_MODEL_TESTS === "1";

// Vectors are normalized, so cosine similarity is just the dot product.
const similarity = (a: Embedding, b: Embedding) => a.reduce((sum, x, i) => sum + x * b[i], 0);

describe.skipIf(!runModelTests)("LocalEmbeddingProvider (real model)", () => {
  const provider = new LocalEmbeddingProvider();
  const TIMEOUT = 120_000;

  it(
    "returns 384-dim normalized vectors",
    async () => {
      const vector = await provider.embed("hello world");

      expect(vector).toHaveLength(384);
      expect(Math.sqrt(similarity(vector, vector))).toBeCloseTo(1, 5);
    },
    TIMEOUT,
  );

  it("returns [] for an empty batch", async () => {
    expect(await provider.embedBatch([])).toEqual([]);
  });

  it(
    "places texts with similar meaning closer than unrelated ones",
    async () => {
      const [question, related, unrelated] = await provider.embedBatch([
        "How many vacation days do I have?",
        "Annual leave policy",
        "How to rollback a deploy",
      ]);

      expect(similarity(question, related)).toBeGreaterThan(similarity(question, unrelated));
    },
    TIMEOUT,
  );

  it(
    "fails fast when the model's dimensions don't match",
    async () => {
      const wrong = new LocalEmbeddingProvider(undefined, 768);

      await expect(wrong.embed("hello")).rejects.toThrow(/384-dim.*expected 768/);
    },
    TIMEOUT,
  );
});

describe.skipIf(!runModelTests)("WorkerEmbeddingProvider (real model in a worker thread)", () => {
  const TIMEOUT = 120_000;

  it(
    "returns the same vectors as LocalEmbeddingProvider",
    async () => {
      const worker = new WorkerEmbeddingProvider();
      try {
        const texts = ["How many vacation days do I have?", "Annual leave policy"];
        const [fromWorker, inThread] = await Promise.all([
          worker.embedBatch(texts),
          new LocalEmbeddingProvider().embedBatch(texts),
        ]);

        expect(fromWorker).toHaveLength(2);
        fromWorker.forEach((v, i) => expect(similarity(v, inThread[i])).toBeCloseTo(1, 5));
      } finally {
        await worker.close();
      }
    },
    TIMEOUT,
  );

  it(
    "reports a model error from the worker as a rejected call",
    async () => {
      const worker = new WorkerEmbeddingProvider({ dimensions: 768 });
      try {
        await expect(worker.embed("hello")).rejects.toThrow(/384-dim.*expected 768/);
      } finally {
        await worker.close();
      }
    },
    TIMEOUT,
  );
});
