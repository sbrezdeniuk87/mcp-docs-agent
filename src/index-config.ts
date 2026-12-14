import type { ChunkOptions } from "./chunker.js";

// all-MiniLM-L6-v2 truncates input at 256 tokens (~1000 chars of English),
// so chunks stay well below that.
// Chunk size chosen by retrieval evals (evals/README.md): 400/50 gave the best
// MRR, and still does on the held-out test split. Overlap starts at a sentence
// boundary: chunks the LLM reads don't begin mid-word, retrieval is not worse.
export const SERVER_CHUNK_OPTIONS: ChunkOptions = {
  maxChars: 400,
  overlap: 50,
  overlapBoundary: "sentence",
};
