import { describe, expect, it } from "vitest";
import type { ToolCallRecord } from "../agent.js";
import { docsSeen, gradeRun, mentionsDoc, type GradableRun } from "../evals/graders.js";

const search = (output: string, isError = false): ToolCallRecord => ({
  name: "search_docs",
  input: { query: "q" },
  isError,
  output,
});
const read = (docId: string, isError = false): ToolCallRecord => ({
  name: "read_doc_contents",
  input: { doc_id: docId },
  isError,
  output: isError ? "Document not found" : "content",
});

const SEARCH_OUTPUT = [
  "[1] vacation-policy.md (chunk 0, score 0.52)",
  "Full-time employees receive 26 paid vacation days.",
  "",
  "---",
  "",
  "[2] faq.md (chunk 1, score 0.31)",
  "Can I work remotely? Yes, ... [3] not-a-hit.md (chunk 9, inside text)",
].join("\n");

function run(overrides: Partial<GradableRun> = {}): GradableRun {
  return {
    answer: "You get 26 days (vacation-policy.md).",
    expectedDocIds: ["vacation-policy.md"],
    toolCalls: [search(SEARCH_OUTPUT)],
    iterations: 2,
    stopReason: "end_turn",
    error: null,
    ...overrides,
  };
}

describe("docsSeen", () => {
  it("collects search hits from line starts only", () => {
    expect(docsSeen([search(SEARCH_OUTPUT)])).toEqual(new Set(["vacation-policy.md", "faq.md"]));
  });

  it("adds successfully read documents and ignores failed calls", () => {
    const seen = docsSeen([
      read("plan.md"),
      read("nope.md", true),
      search("[1] x.md (chunk 0, score 1)", true),
    ]);
    expect(seen).toEqual(new Set(["plan.md"]));
  });
});

describe("mentionsDoc", () => {
  it("matches the full id case-insensitively", () => {
    expect(mentionsDoc("See FAQ.md for details", "faq.md")).toBe(true);
  });

  it("does not match a bare stem", () => {
    expect(mentionsDoc("The Q1 plan says ship it", "plan.md")).toBe(false);
  });
});

describe("gradeRun", () => {
  it("grades a good run", () => {
    expect(gradeRun(run())).toEqual({
      completed: true,
      calledSearch: true,
      retrievedExpectedDocs: 1,
      citedExpectedDocs: 1,
      toolErrors: 0,
      iterations: 2,
    });
  });

  it("gives shares for multi-doc questions", () => {
    const grades = gradeRun(
      run({
        expectedDocIds: ["vacation-policy.md", "security-policy.md"],
        answer: "vacation-policy.md says…",
      }),
    );
    expect(grades.retrievedExpectedDocs).toBe(0.5);
    expect(grades.citedExpectedDocs).toBe(0.5);
  });

  it("returns null doc shares for no-answer questions", () => {
    const grades = gradeRun(run({ expectedDocIds: [] }));
    expect(grades.retrievedExpectedDocs).toBeNull();
    expect(grades.citedExpectedDocs).toBeNull();
  });

  it("flags a run that answered without searching", () => {
    expect(gradeRun(run({ toolCalls: [] })).calledSearch).toBe(false);
  });

  it("counts tool errors and marks cut-off or failed runs as not completed", () => {
    expect(gradeRun(run({ toolCalls: [read("nope.md", true)] })).toolErrors).toBe(1);
    expect(gradeRun(run({ stopReason: "max_iterations" })).completed).toBe(false);
    expect(gradeRun(run({ stopReason: "error", error: "boom" })).completed).toBe(false);
  });
});
