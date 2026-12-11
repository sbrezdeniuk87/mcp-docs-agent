export type Embedding = number[];

export interface EmbeddingProvider {
  /** Vector length produced by the model; must match the DB column (vector(384)). */
  readonly dimensions: number;
  embed(text: string): Promise<Embedding>;
  embedBatch(texts: readonly string[]): Promise<Embedding[]>;
}
