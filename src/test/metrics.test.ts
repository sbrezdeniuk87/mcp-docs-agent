import { describe, it, expect } from "vitest";
import type { ChunkMatch } from "../chunks.js";
import type { RankedDoc } from "../evals/metrics.js";
import {
  dedupeByDocument,
  hitAtK,
  recallAtK,
  reciprocalRank,
  mean,
} from "../evals/metrics.js";

/** Test helper: builds a ChunkMatch with only the fields metrics care about. */
function match(documentId: string, score: number, chunkIndex = 0): ChunkMatch {
  return { documentId, chunkIndex, content: "", score };
}

/** Test helper: ranked list from ids in order (rank 1, 2, 3...). */
function ranked(...ids: string[]): RankedDoc[] {
  return ids.map((documentId, i) => ({ documentId, rank: i + 1, score: 1 - i * 0.1 }));
}

describe("dedupeByDocument", () => {
  it("returns [] for no matches", () => {
    expect(dedupeByDocument([])).toEqual([]);
  });

  it("keeps the best chunk of a document and drops the rest", () => {
    const result = dedupeByDocument([
      match("a.md", 0.9, 2),
      match("a.md", 0.8, 0),
      match("b.md", 0.7),
    ]);

    expect(result).toEqual([
      { documentId: "a.md", rank: 1, score: 0.9 },
      { documentId: "b.md", rank: 2, score: 0.7 },
    ]);
  });

  it("assigns ranks 1..n among documents without gaps", () => {
    const result = dedupeByDocument([
      match("a.md", 0.9),
      match("a.md", 0.85, 1),
      match("a.md", 0.8, 2),
      match("b.md", 0.7),
      match("c.md", 0.6),
    ]);

    expect(result.map((d) => [d.documentId, d.rank])).toEqual([
      ["a.md", 1],
      ["b.md", 2],
      ["c.md", 3],
    ]);
  });
});

describe("hitAtK", () => {
  it("is true when an expected doc is within top k", () => {
    expect(hitAtK(ranked("a.md", "b.md", "c.md"), ["b.md"], 2)).toBe(true);
  });

  it("is false when the expected doc is ranked below k", () => {
    expect(hitAtK(ranked("a.md", "b.md", "c.md"), ["c.md"], 2)).toBe(false);
  });

  it("is true when any one of several expected docs is in top k", () => {
    expect(hitAtK(ranked("a.md", "b.md"), ["x.md", "a.md"], 1)).toBe(true);
  });

  it("throws for a no-answer question", () => {
    expect(() => hitAtK(ranked("a.md"), [], 1)).toThrow(/expectedDocIds is empty/);
  });
});

describe("recallAtK", () => {
  it("is 0.5 when one of two expected docs is found", () => {
    expect(recallAtK(ranked("a.md", "b.md", "c.md"), ["a.md", "c.md"], 2)).toBe(0.5);
  });

  it("is 1 when all expected docs are found", () => {
    expect(recallAtK(ranked("a.md", "b.md", "c.md"), ["a.md", "c.md"], 3)).toBe(1);
  });

  it("is 0 when nothing expected is found", () => {
    expect(recallAtK(ranked("a.md", "b.md"), ["x.md"], 2)).toBe(0);
  });

  it("throws for a no-answer question", () => {
    expect(() => recallAtK(ranked("a.md"), [], 1)).toThrow(/expectedDocIds is empty/);
  });
});

describe("reciprocalRank", () => {
  it("is 1 when the first result is relevant", () => {
    expect(reciprocalRank(ranked("a.md", "b.md"), ["a.md"])).toBe(1);
  });

  it("is 1/3 when the first relevant doc is at rank 3", () => {
    expect(reciprocalRank(ranked("a.md", "b.md", "c.md"), ["c.md"])).toBeCloseTo(1 / 3);
  });

  it("uses the best-ranked of several expected docs", () => {
    expect(reciprocalRank(ranked("a.md", "b.md", "c.md"), ["c.md", "b.md"])).toBe(0.5);
  });

  it("is 0 when no relevant doc is found", () => {
    expect(reciprocalRank(ranked("a.md", "b.md"), ["x.md"])).toBe(0);
  });

  it("throws for a no-answer question", () => {
    expect(() => reciprocalRank(ranked("a.md"), [])).toThrow(/expectedDocIds is empty/);
  });
});

describe("mean", () => {
  it("averages values", () => {
    expect(mean([1, 0, 0.5])).toBeCloseTo(0.5);
    expect(mean([0.1, 0.2])).toBeCloseTo(0.15);
  });

  it("returns NaN for an empty array (no data, not a zero score)", () => {
    expect(mean([])).toBeNaN();
  });
});
