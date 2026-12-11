/**
 * Scores how well each passage answers the query. Unlike the embedding model
 * (bi-encoder: query and passage are embedded separately, then compared), a
 * cross-encoder reads query and passage together, so it sees whether the passage
 * actually answers the question, not only whether it is about the same topic.
 * Slower (one model pass per pair), so it only re-orders a short candidate list.
 */
export interface Reranker {
  /** Relevance per passage, in the same order, 0..1 (higher = more relevant). */
  score(query: string, passages: readonly string[]): Promise<number[]>;
}
