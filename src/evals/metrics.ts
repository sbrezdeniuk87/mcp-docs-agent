// Pure retrieval metrics: no DB, no model, no I/O — easy to unit test.
// Only a *type* import from chunks.ts, so the pg Pool is never loaded here.
import type { ChunkMatch } from "../chunks.js";

/** One document in the search results after collapsing its chunks. */
export interface RankedDoc {
  documentId: string;
  /** 1-based position among documents (not among chunks). */
  rank: number;
  /** Best chunk score of this document. */
  score: number;
}

/**
 * Collapses chunk matches into a ranked list of unique documents.
 * Input is already sorted by score desc (as returned by searchChunks).
 * Keeps the first (= best) occurrence of each document; ranks are 1..n without gaps.
 */
export function dedupeByDocument(matches: ChunkMatch[]): RankedDoc[] {
  const seen = new Set<string>();
  const result: RankedDoc[] = [];

  for (const { documentId, score } of matches) {
    if (seen.has(documentId)) continue;
    seen.add(documentId);
    // rank comes from the position among documents, not the chunk index,
    // otherwise two chunks of one doc would leave a gap in the ranks.
    result.push({ documentId, rank: result.length + 1, score });
  }

  return result;
}

/**
 * Hit/recall/RR are undefined for questions without an answer in the corpus:
 * the runner reports those separately (top score), so calling these with [] is a bug.
 */
function assertHasExpected(expectedDocIds: string[]): void {
  if (expectedDocIds.length === 0) {
    throw new Error("expectedDocIds is empty: no-answer questions need a separate metric");
  }
}

/** Ids of the top k ranked documents. */
function topKIds(ranked: RankedDoc[], k: number): Set<string> {
  return new Set(ranked.slice(0, k).map((doc) => doc.documentId));
}

/** true if at least one expected document is among the top k ranked documents. */
export function hitAtK(ranked: RankedDoc[], expectedDocIds: string[], k: number): boolean {
  assertHasExpected(expectedDocIds);
  const top = topKIds(ranked, k);
  return expectedDocIds.some((id) => top.has(id));
}

/** Share of expected documents found in the top k: found / expected.length (0..1). */
export function recallAtK(ranked: RankedDoc[], expectedDocIds: string[], k: number): number {
  assertHasExpected(expectedDocIds);
  const top = topKIds(ranked, k);
  const found = expectedDocIds.filter((id) => top.has(id)).length;
  return found / expectedDocIds.length;
}

/** 1 / rank of the first relevant document; 0 if none is found. MRR = mean of this over questions. */
export function reciprocalRank(ranked: RankedDoc[], expectedDocIds: string[]): number {
  assertHasExpected(expectedDocIds);
  const expected = new Set(expectedDocIds);
  const firstRelevant = ranked.find((doc) => expected.has(doc.documentId));
  return firstRelevant ? 1 / firstRelevant.rank : 0;
}

/** Arithmetic mean; NaN for an empty array ("no data", not "score 0"). */
export function mean(values: number[]): number {
  if (values.length === 0) return NaN;
  const sum = values.reduce((acc, value) => acc + value, 0);
  return sum / values.length;
}
