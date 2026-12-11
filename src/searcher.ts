import { searchChunks, searchChunksFullText, type ChunkMatch } from "./chunks.js";
import type { EmbeddingProvider } from "./embeddings.js";
import { applyRerank, maxRrfScore, reciprocalRankFusion, toOrTsQuery } from "./ranking.js";
import type { Reranker } from "./reranker.js";

/**
 * - `vector`: semantic search only (cosine similarity of embeddings);
 * - `keyword`: Postgres full-text search only (for evals: measures that retriever alone);
 * - `hybrid`: semantic + keyword search, fused with (weighted) RRF.
 */
export const SEARCH_MODES = ["vector", "keyword", "hybrid"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export function isSearchMode(value: string): value is SearchMode {
  return (SEARCH_MODES as readonly string[]).includes(value);
}

export interface SearcherDeps {
  /** Must be the same provider the indexer used: vectors from different models aren't comparable. */
  provider: EmbeddingProvider;
  mode?: SearchMode;
  /**
   * Hybrid: how many chunks each retriever contributes before fusion. More than k, so a
   * chunk ranked mid-list by both retrievers can still win.
   */
  candidates?: number;
  /** RRF constant. */
  rrfK?: number;
  /** Hybrid: weight of the keyword list relative to the vector list (1 = equal). */
  keywordWeight?: number;
  /** Optional second stage: re-orders the top `rerankCandidates` retrieved chunks. */
  reranker?: Reranker;
  rerankCandidates?: number;
}

export type Searcher = ReturnType<typeof createSearcher>;

const chunkKey = (m: ChunkMatch) => `${m.documentId}#${m.chunkIndex}`;

export function createSearcher({
  provider,
  mode = "vector",
  candidates = 30,
  rrfK = 60,
  keywordWeight = 1,
  reranker,
  rerankCandidates = 20,
}: SearcherDeps) {
  /** First stage: cheap retrieval of `n` candidates. */
  async function retrieve(query: string, n: number): Promise<ChunkMatch[]> {
    if (mode === "keyword") return searchChunksFullText(toOrTsQuery(query), n);
    const embedding = await provider.embed(query);
    if (mode === "vector") return searchChunks(embedding, n);

    const depth = Math.max(candidates, n);
    // Independent queries: run them in parallel.
    const [semantic, keyword] = await Promise.all([
      searchChunks(embedding, depth),
      searchChunksFullText(toOrTsQuery(query), depth),
    ]);

    const weights = [1, keywordWeight];
    const best = maxRrfScore(weights, rrfK);
    return reciprocalRankFusion([semantic, keyword], chunkKey, { k: rrfK, weights })
      .slice(0, n)
      .map(({ item, score }) => ({ ...item, score: score / best }));
  }

  return {
    mode,
    reranks: reranker !== undefined,

    /**
     * Returns the k most relevant chunks. `score` is the re-ranker's relevance (0..1)
     * with a re-ranker; otherwise cosine similarity in vector mode, ts_rank_cd in
     * keyword mode and the RRF score scaled to 0..1 in hybrid mode (1 = rank 1 in both).
     */
    async search(query: string, k: number): Promise<ChunkMatch[]> {
      if (!reranker) return retrieve(query, k);

      // Second stage: the re-ranker only sees what the first stage found, so first-stage
      // recall still matters; precision comes from the re-ranker.
      const shortlist = await retrieve(query, Math.max(rerankCandidates, k));
      const scores = await reranker.score(
        query,
        shortlist.map((m) => m.content),
      );
      return applyRerank(shortlist, scores, k);
    },
  };
}
