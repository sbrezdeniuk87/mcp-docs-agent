// Pure (no DB import): unit tests run without DATABASE_URL.
import { createHash } from "node:crypto";
import type { ChunkOptions } from "./chunker.js";

export interface IndexConfig {
  modelId: string;
  dimensions: number;
  chunkOptions: ChunkOptions;
}

/**
 * What the chunks of a document depend on: its content and the index config. Hashing the
 * config too means a new embedding model or chunk size re-indexes everything on the next
 * start, while plain restarts skip unchanged documents. Bump `v` when chunking logic itself
 * changes in a way the options don't capture.
 */
export function indexFingerprint(content: string, config: IndexConfig): string {
  const { maxChars, overlap, overlapBoundary = "char" } = config.chunkOptions;
  const key = JSON.stringify({
    v: 1,
    model: config.modelId,
    dimensions: config.dimensions,
    chunk: { maxChars, overlap, overlapBoundary },
  });
  return createHash("sha256").update(key).update("\0").update(content).digest("hex");
}
