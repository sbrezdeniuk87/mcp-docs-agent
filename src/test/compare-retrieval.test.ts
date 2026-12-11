import { describe, expect, it } from "vitest";
import { rankChanges, signTestP } from "../evals/compare-retrieval.js";

const run = (ranks: Record<string, number | null>) => ({
  label: "x",
  report: { overall: { hitAt1: 0, mrr: 0, questions: Object.keys(ranks).length } },
  results: Object.entries(ranks).map(([id, rank]) => ({
    id,
    kind: "answerable" as const,
    question: `question ${id}`,
    firstRelevantRank: rank,
    reciprocalRank: rank ? 1 / rank : 0,
    topDocId: null,
  })),
});

describe("rankChanges", () => {
  it("lists only questions whose rank changed, biggest change first", () => {
    const changes = rankChanges(
      run({ a: 1, b: 2, c: 3, d: 1 }),
      run({ a: 1, b: 1, c: 4, d: null }),
    );
    expect(changes.map((c) => [c.id, c.before, c.after])).toEqual([
      ["d", 1, null],
      ["b", 2, 1],
      ["c", 3, 4],
    ]);
    expect(changes[1]!.deltaRR).toBeCloseTo(0.5);
  });
});

describe("signTestP", () => {
  it("is 1 when nothing changed or the split is even", () => {
    expect(signTestP(0, 0)).toBe(1);
    expect(signTestP(2, 2)).toBe(1);
  });

  it("matches the binomial distribution", () => {
    // 5 up, 0 down: 2 * 0.5^5
    expect(signTestP(5, 0)).toBeCloseTo(0.0625);
    // 1 up, 4 down: 2 * (1 + 5) / 32
    expect(signTestP(1, 4)).toBeCloseTo(0.375);
  });
});
