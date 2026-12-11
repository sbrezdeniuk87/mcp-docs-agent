import { describe, expect, it } from "vitest";
import {
  buildAnswerReport,
  gradeItems,
  type AnswerRunItem,
  type GradedItem,
} from "../evals/answer-grading.js";
import { compareWithJudge } from "../evals/agreement.js";
import type { Judge, JudgeVerdict } from "../evals/judge.js";
import { costUsd } from "../evals/pricing.js";

const SEARCH = {
  name: "search_docs",
  input: {},
  isError: false,
  output: "[1] a.md (chunk 0, score 0.5)\ntext",
};

function runItem(id: string, overrides: Partial<AnswerRunItem> = {}): AnswerRunItem {
  return {
    id,
    question: `question ${id}`,
    expectedDocIds: ["a.md"],
    shouldRefuse: false,
    expectedFacts: ["fact"],
    tags: ["easy"],
    answer: "answer from a.md",
    stopReason: "end_turn",
    iterations: 2,
    toolCalls: [SEARCH],
    usage: { inputTokens: 1000, outputTokens: 100 },
    durationMs: 1,
    error: null,
    ...overrides,
  };
}

function verdict(v: Partial<JudgeVerdict> = {}): JudgeVerdict {
  return { reasoning: "r", faithfulness: 5, correctness: 5, refused: false, ...v };
}

/** Judge fake: returns scripted verdicts by question id. */
function fakeJudge(verdicts: Record<string, JudgeVerdict | Error>): Judge {
  return {
    model: "claude-opus-5-5",
    judge: async (run) => {
      const id = run.question.replace("question ", "");
      const v = verdicts[id];
      if (v instanceof Error) throw v;
      return { verdict: v!, usage: { inputTokens: 2000, outputTokens: 200 }, error: null };
    },
  } as Judge;
}

describe("gradeItems", () => {
  it("keeps grading when the judge throws on one item", async () => {
    const graded = await gradeItems(
      [runItem("q1"), runItem("q2")],
      fakeJudge({ q1: new Error("overloaded"), q2: verdict() }),
    );
    expect(graded[0]!.judge).toBeNull();
    expect(graded[0]!.judgeError).toBe("overloaded");
    expect(graded[1]!.judge).toEqual(verdict());
  });

  it("does not judge a failed run", async () => {
    const graded = await gradeItems(
      [runItem("q1", { error: "API down", stopReason: "error" })],
      fakeJudge({}),
    );
    expect(graded[0]!.judgeError).toBe("run failed, nothing to judge");
  });
});

describe("buildAnswerReport", () => {
  it("separates answerable and no-answer questions and counts false refusals", async () => {
    const items = [
      runItem("q1"),
      runItem("q2"),
      runItem("q3", {
        shouldRefuse: true,
        expectedDocIds: [],
        expectedFacts: [],
        tags: ["no-answer"],
      }),
    ];
    const graded = await gradeItems(
      items,
      fakeJudge({
        q1: verdict({ correctness: 5, faithfulness: 4 }),
        q2: verdict({ correctness: 1, faithfulness: 5, refused: true }),
        q3: verdict({ correctness: 5, refused: true }),
      }),
    );

    const report = buildAnswerReport(graded, {
      agent: "claude-haiku-5-5",
      judge: "claude-opus-5-5",
    });

    expect(report.answerable.questions).toBe(2);
    expect(report.answerable.correctness).toBe(3);
    expect(report.answerable.correctRate).toBe(0.5);
    expect(report.answerable.falseRefusals).toBe(1);
    expect(report.answerable.citedExpectedDocs).toBe(1);
    expect(report.noAnswer.refusalRate).toBe(1);
    expect(report.byTag["no-answer"]!.correctness).toBeNull();
    expect(report.cost.agentUsd).toBeCloseTo(
      costUsd("claude-haiku-5-5", { inputTokens: 3000, outputTokens: 300 })!,
    );
  });
});

describe("compareWithJudge", () => {
  const graded = (id: string, v: JudgeVerdict): GradedItem => ({ id, judge: v }) as GradedItem;

  it("measures agreement and lists disagreements", () => {
    const result = compareWithJudge(
      [
        { id: "q1", faithfulness: 3, correctness: 5, refused: false },
        { id: "q2", faithfulness: 5, correctness: 4, refused: false },
        { id: "q3", faithfulness: 5, correctness: 5, refused: true },
      ],
      [graded("q1", verdict({ faithfulness: 4 })), graded("q2", verdict({ correctness: 4 }))],
    );

    expect(result.compared).toBe(2);
    expect(result.missing).toEqual(["q3"]);
    expect(result.faithfulness.exact).toBe(0.5);
    expect(result.faithfulness.within1).toBe(1);
    expect(result.faithfulness.bias).toBe(0.5);
    expect(result.correctness.exact).toBe(1);
    expect(result.refusedAgreement).toBe(1);
    expect(result.disagreements).toEqual([{ id: "q1", field: "faithfulness", human: 3, judge: 4 }]);
  });
});

describe("costUsd", () => {
  it("prices known models and returns null for unknown ones", () => {
    expect(
      costUsd("claude-haiku-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000 }),
    ).toBeCloseTo(0.6);
    expect(costUsd("some-model", { inputTokens: 1, outputTokens: 1 })).toBeNull();
  });
});
