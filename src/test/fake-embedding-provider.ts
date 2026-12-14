import { createHash } from "node:crypto";
import type { Embedding, EmbeddingProvider } from "../embeddings.js";

/**
 * Deterministic, model-free EmbeddingProvider for tests.
 * Same text → same vector; vectors are L2-normalized like the real model's.
 * It does NOT capture meaning: similar texts are not close to each other.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly modelId = "fake-sha256";

  constructor(readonly dimensions: number = 384) {}

  async embed(text: string): Promise<Embedding> {
    return this.vectorFor(text);
  }

  async embedBatch(texts: readonly string[]): Promise<Embedding[]> {
    return texts.map((text) => this.vectorFor(text));
  }

  private vectorFor(text: string): Embedding {
    const bytes = createHash("sha256").update(text).digest();
    // Shift 0..255 to -127.5..127.5: mixed signs like real embeddings,
    // and never exactly 0, so the norm is always > 0.
    const raw = Array.from({ length: this.dimensions }, (_, i) => bytes[i % bytes.length] - 127.5);
    return normalize(raw);
  }
}

function normalize(vector: Embedding): Embedding {
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  return vector.map((x) => x / norm);
}
