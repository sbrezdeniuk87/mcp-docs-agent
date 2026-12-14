export type Embedding = number[];

/** sentence-transformers all-MiniLM-L6-v2 (ONNX port): 384 dims, English. */
export const DEFAULT_EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";

export interface EmbeddingProvider {
  /** Identifies the model; part of the index fingerprint, so switching models re-indexes. */
  readonly modelId: string;
  /** Vector length produced by the model; must match the DB column (vector(384)). */
  readonly dimensions: number;
  embed(text: string): Promise<Embedding>;
  embedBatch(texts: readonly string[]): Promise<Embedding[]>;
}
