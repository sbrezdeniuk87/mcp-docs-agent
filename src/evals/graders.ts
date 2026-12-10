// Code-based graders: cheap, deterministic checks on one agent run.
// Pure functions (no I/O): unit-tested in src/test/graders.test.ts.
import type { ToolCallRecord } from "../agent.js";

export type GradableRun = {
  answer: string;
  expectedDocIds: string[];
  toolCalls: ToolCallRecord[];
  iterations: number;
  stopReason: string;
  error: string | null;
};

export type CodeGrades = {
  /** The run finished with a normal answer (not cut off, not crashed). */
  completed: boolean;
  /** The agent used search_docs at least once. */
  calledSearch: boolean;
  /** Share of expected documents that appeared in tool results (null: no expected docs). */
  retrievedExpectedDocs: number | null;
  /** Share of expected documents the answer names by id (null: no expected docs). */
  citedExpectedDocs: number | null;
  toolErrors: number;
  iterations: number;
};

// search_docs output lines look like: "[1] vacation-policy.md (chunk 0, score 0.52)"
const SEARCH_HIT = /^\[\d+\] (\S+) \(chunk \d+/gm;

/** Document ids the agent actually saw: search hits + successfully read documents. */
export function docsSeen(toolCalls: ToolCallRecord[]): Set<string> {
  const seen = new Set<string>();
  for (const call of toolCalls) {
    if (call.isError) continue;
    if (call.name === "search_docs") {
      for (const match of call.output.matchAll(SEARCH_HIT)) seen.add(match[1]!);
    }
    if (call.name === "read_doc_contents") {
      const docId = (call.input as { doc_id?: unknown } | null)?.doc_id;
      if (typeof docId === "string") seen.add(docId);
    }
  }
  return seen;
}

/**
 * Does the answer name the document? Full id only ("plan.md", not "plan"): a bare stem
 * would match ordinary words and count citations that aren't there.
 */
export function mentionsDoc(answer: string, docId: string): boolean {
  return answer.toLowerCase().includes(docId.toLowerCase());
}

function share(expected: string[], hit: (docId: string) => boolean): number | null {
  if (expected.length === 0) return null;
  return expected.filter(hit).length / expected.length;
}

export function gradeRun(run: GradableRun): CodeGrades {
  const seen = docsSeen(run.toolCalls);
  return {
    completed: run.error === null && run.stopReason === "end_turn",
    calledSearch: run.toolCalls.some((call) => call.name === "search_docs"),
    retrievedExpectedDocs: share(run.expectedDocIds, (id) => seen.has(id)),
    citedExpectedDocs: share(run.expectedDocIds, (id) => mentionsDoc(run.answer, id)),
    toolErrors: run.toolCalls.filter((call) => call.isError).length,
    iterations: run.iterations,
  };
}
