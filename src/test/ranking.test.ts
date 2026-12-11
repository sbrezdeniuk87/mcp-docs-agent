import { describe, expect, it } from "vitest";
import { applyRerank, maxRrfScore, reciprocalRankFusion, toOrTsQuery } from "../ranking.js";

describe("toOrTsQuery", () => {
  it("joins unique lowercase words with OR", () => {
    expect(toOrTsQuery("How many vacation days? How MANY!")).toBe("how | many | vacation | days");
  });

  it("drops tsquery syntax so user text can't change the query", () => {
    expect(toOrTsQuery("salary & !bonus:* 'quote' (x|y)")).toBe("salary | bonus | quote | x | y");
  });

  it("keeps digits and non-ASCII letters", () => {
    expect(toOrTsQuery("API v2 limit über 100")).toBe("api | v2 | limit | über | 100");
  });

  it("returns an empty string when nothing searchable is left", () => {
    expect(toOrTsQuery("?! ...")).toBe("");
  });
});

const id = (s: string) => s;

describe("reciprocalRankFusion", () => {
  it("ranks an item found by both lists above items found by one", () => {
    const fused = reciprocalRankFusion(
      [
        ["a", "b", "c"],
        ["c", "d"],
      ],
      id,
    );

    expect(fused.map((f) => f.item)).toEqual(["c", "a", "b", "d"]);
    expect(fused[0]).toEqual({ item: "c", score: 1 / 63 + 1 / 61, ranks: [3, 1] });
    expect(fused.find((f) => f.item === "d")!.ranks).toEqual([null, 2]);
  });

  it("is symmetric: rank 1 in either list scores the same", () => {
    const fused = reciprocalRankFusion([["a"], ["b"]], id);
    expect(fused[0]!.score).toBe(fused[1]!.score);
    // Tie: order of first appearance.
    expect(fused.map((f) => f.item)).toEqual(["a", "b"]);
  });

  it("counts only the first occurrence of an item within one list", () => {
    const fused = reciprocalRankFusion([["a", "a"]], id);
    expect(fused).toEqual([{ item: "a", score: 1 / 61, ranks: [1] }]);
  });

  it("uses keyOf to match items and keeps the first list's object", () => {
    const fused = reciprocalRankFusion(
      [[{ id: "x", from: "vector" }], [{ id: "x", from: "text" }]],
      (item) => item.id,
    );
    expect(fused).toHaveLength(1);
    expect(fused[0]!.item.from).toBe("vector");
  });

  it("a smaller k makes top ranks matter more", () => {
    const [top] = reciprocalRankFusion([["a"]], id, { k: 0 });
    expect(top!.score).toBe(1);
    expect(maxRrfScore([1, 1])).toBeCloseTo(2 / 61);
  });

  it("weights scale each list's contribution", () => {
    const fused = reciprocalRankFusion([["a"], ["b"]], id, { weights: [1, 0.5] });
    expect(fused.map((f) => [f.item, f.score])).toEqual([
      ["a", 1 / 61],
      ["b", 0.5 / 61],
    ]);
    expect(() => reciprocalRankFusion([["a"]], id, { weights: [1, 1] })).toThrow(
      "1 lists but 2 weights",
    );
  });
});

describe("applyRerank", () => {
  const candidates = [
    { id: "a", score: 0.9 },
    { id: "b", score: 0.8 },
    { id: "c", score: 0.7 },
  ];

  it("orders by re-ranker score, replaces the score and keeps the top k", () => {
    expect(applyRerank(candidates, [0.1, 0.95, 0.5], 2)).toEqual([
      { id: "b", score: 0.95 },
      { id: "c", score: 0.5 },
    ]);
  });

  it("keeps retrieval order for equal scores and doesn't mutate the input", () => {
    expect(applyRerank(candidates, [0.5, 0.5, 0.5], 3).map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(candidates[0]!.score).toBe(0.9);
  });

  it("rejects a score list of the wrong length", () => {
    expect(() => applyRerank(candidates, [1], 1)).toThrow("3 candidates but 1 scores");
  });
});
