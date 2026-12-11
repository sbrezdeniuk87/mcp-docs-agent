// Pure helpers for hybrid search: building the keyword query and fusing ranked lists.

/**
 * Turns a natural-language question into an OR tsquery for `to_tsquery('english', ...)`:
 * "How many vacation days?" → "how | many | vacation | days". Postgres then stems the
 * words and drops stop words.
 *
 * OR, not AND (`websearch_to_tsquery`): a question rarely contains *every* word of the
 * passage that answers it, so AND matches almost nothing. With OR, ts_rank does the work:
 * chunks matching more (and rarer) words rank higher.
 *
 * Only letters and digits survive, so the result can't carry tsquery syntax (`&`, `!`,
 * `:*`, quotes) from the user's text. Returns "" when nothing searchable is left.
 */
export function toOrTsQuery(text: string): string {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words)].join(" | ");
}

export type Fused<T> = { item: T; score: number; ranks: (number | null)[] };

/**
 * Reciprocal Rank Fusion (Cormack et al., 2009): score(d) = Σ 1 / (k + rank_i(d)).
 * Uses only ranks, not scores, so lists with incomparable scores (cosine similarity vs
 * ts_rank) can be merged without normalizing them. k = 60 is the paper's default: it
 * damps the difference between ranks 1 and 2 so one list can't dominate.
 *
 * `ranks[i]` is the item's 1-based rank in list i (null if absent). Ties keep the order
 * of first appearance, so the result is deterministic.
 */
export function reciprocalRankFusion<T>(
  lists: readonly (readonly T[])[],
  keyOf: (item: T) => string,
  {
    k = 60,
    weights = lists.map(() => 1),
  }: {
    k?: number;
    /** Per-list weight (weighted RRF): trust one retriever more than another. Default all 1. */
    weights?: readonly number[];
  } = {},
): Fused<T>[] {
  if (weights.length !== lists.length) {
    throw new Error(`reciprocalRankFusion: ${lists.length} lists but ${weights.length} weights`);
  }
  const fused = new Map<string, Fused<T>>();

  lists.forEach((list, listIndex) => {
    list.forEach((item, position) => {
      const key = keyOf(item);
      let entry = fused.get(key);
      if (!entry) {
        entry = { item, score: 0, ranks: lists.map(() => null) };
        fused.set(key, entry);
      }
      // A list may repeat an item; only its best (first) rank counts.
      if (entry.ranks[listIndex] !== null) return;
      entry.ranks[listIndex] = position + 1;
      entry.score += weights[listIndex]! / (k + position + 1);
    });
  });

  // Array.prototype.sort is stable: equal scores keep insertion (first-seen) order.
  return [...fused.values()].toSorted((a, b) => b.score - a.score);
}

/** Best possible RRF score: rank 1 in every list. Used to scale scores to 0..1. */
export function maxRrfScore(weights: readonly number[], k = 60): number {
  return weights.reduce((sum, w) => sum + w, 0) / (k + 1);
}

/**
 * Re-orders candidates by re-ranker scores (stable for equal scores) and keeps the
 * top k; each result's score becomes its re-ranker score.
 */
export function applyRerank<T extends { score: number }>(
  candidates: readonly T[],
  scores: readonly number[],
  k: number,
): T[] {
  if (scores.length !== candidates.length) {
    throw new Error(`applyRerank: ${candidates.length} candidates but ${scores.length} scores`);
  }
  return candidates
    .map((item, i) => ({ ...item, score: scores[i]! }))
    .toSorted((a, b) => b.score - a.score)
    .slice(0, k);
}
