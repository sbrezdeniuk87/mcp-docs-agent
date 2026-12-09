import { searchChunks, type ChunkMatch } from "./chunks.js";
import type { EmbeddingProvider } from "./embeddings.js";

export interface SearcherDeps {
  /** Must be the same provider the indexer used: vectors from different models aren't comparable. */
  provider: EmbeddingProvider;
}

export type Searcher = ReturnType<typeof createSearcher>;

export function createSearcher({ provider }: SearcherDeps) {
  return {
    /** Semantic search: embeds the query and returns the k most similar chunks. */
    async search(query: string, k: number): Promise<ChunkMatch[]> {
      const embedding = await provider.embed(query);
      return searchChunks(embedding, k);
    },
  };
}
