import { describe, expect, it } from "vitest";
import type { GradedItem } from "../evals/answer-grading.js";
import { scoresFor } from "../evals/langfuse-scores.js";

function graded(overrides: Partial<GradedItem> = {}): GradedItem {
  return {
    id: "q01",
    question: "How many vacation days?",
    expectedDocIds: ["vacation-policy.md"],
    shouldRefuse: false,
    expectedFacts: ["26 days"],
    tags: ["easy"],
    answer: "26 days (vacation-policy.md)",
    stopReason: "end_turn",
    iterations: 2,
    toolCalls: [],
    usage: { inputTokens: 1, outputTokens: 1 },
    durationMs: 1,
    error: null,
    traceId: "trace1",
    code: {
      completed: true,
      calledSearch: true,
      retrievedExpectedDocs: 1,
      citedExpectedDocs: 1,
      toolErrors: 0,
      iterations: 2,
    },
    judge: { reasoning: "All supported.", faithfulness: 5, correctness: 4, refused: false },
    judgeError: null,
    judgeUsage: { inputTokens: 0, outputTokens: 0 },
    ...overrides,
  };
}

const context = { label: "baseline", judgeModel: "claude-opus-5-5" };

describe("scoresFor", () => {
  it("maps code grades and the judge verdict to trace scores", () => {
    const scores = scoresFor(graded(), context);

    expect(scores.map((s) => [s.name, s.value, s.dataType])).toEqual([
      ["completed", 1, "BOOLEAN"],
      ["called_search", 1, "BOOLEAN"],
      ["cited_expected_docs", 1, "NUMERIC"],
      ["faithfulness", 5, "NUMERIC"],
      ["correctness", 4, "NUMERIC"],
      ["refused", 0, "BOOLEAN"],
    ]);
    expect(scores.every((s) => s.traceId === "trace1")).toBe(true);
    expect(scores.find((s) => s.name === "faithfulness")!.comment).toBe("All supported.");
    expect(scores[0]!.metadata).toEqual({
      questionId: "q01",
      label: "baseline",
      judgeModel: "claude-opus-5-5",
    });
  });

  it("uses deterministic ids, so re-grading updates scores instead of duplicating them", () => {
    const ids = scoresFor(graded(), context).map((s) => s.id);
    expect(ids).toEqual(scoresFor(graded(), context).map((s) => s.id));
    expect(ids).toContain("trace1-faithfulness");
  });

  it("skips judge scores without a verdict and doc scores for no-answer questions", () => {
    const names = scoresFor(
      graded({ judge: null, code: { ...graded().code, citedExpectedDocs: null } }),
      context,
    ).map((s) => s.name);
    expect(names).toEqual(["completed", "called_search"]);
  });

  it("returns nothing for runs saved without a trace id", () => {
    expect(scoresFor(graded({ traceId: undefined }), context)).toEqual([]);
  });
});
