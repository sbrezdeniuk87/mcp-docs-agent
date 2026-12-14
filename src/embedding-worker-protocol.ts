import type { Embedding } from "./embeddings.js";

/** Messages between WorkerEmbeddingProvider (main thread) and embedding-worker.ts. */
export interface EmbeddingWorkerData {
  modelId: string;
  dimensions: number;
}

export interface EmbeddingRequest {
  id: number;
  texts: readonly string[];
}

export type EmbeddingResponse =
  | { id: number; vectors: Embedding[]; error?: undefined }
  | { id: number; error: string; vectors?: undefined };
