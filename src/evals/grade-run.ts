// Grades a saved answer run and saves the graded result. Used by answer-eval.ts
// (right after generation) and grade-answers.ts (re-grading a saved run).
import { createHash } from "node:crypto";
import {
  buildAnswerReport,
  gradeItems,
  printAnswerReport,
  printGradedItem,
  type AnswerRunItem,
} from "./answer-grading.js";
import type { Judge } from "./judge.js";
import { JUDGE_SYSTEM_PROMPT } from "./prompts/judge-prompt.js";
import { saveResult } from "./run-utils.js";
import { postScores } from "./langfuse-scores.js";
import { isLangfuseConfigured } from "../tracing/init.js";

export type SavedAnswerRun = {
  kind: "answer-run";
  startedAt: string;
  label: string;
  options: { model: string; system: string | null } & Record<string, unknown>;
  results: AnswerRunItem[];
};

/** Short fingerprint of the judge prompt: graded files made with different rubrics are not comparable. */
export const JUDGE_PROMPT_VERSION = createHash("sha256")
  .update(JUDGE_SYSTEM_PROMPT)
  .digest("hex")
  .slice(0, 8);

export async function gradeAndSave({
  run,
  sourceRun,
  judge,
}: {
  run: SavedAnswerRun;
  /** File name of the answer run, so labels and graded files can be matched to it. */
  sourceRun: string;
  judge: Judge | null;
}) {
  console.log(
    `\nGrading ${run.results.length} answers` +
      (judge ? ` with judge ${judge.model}` : " (code graders only)"),
  );
  const graded = await gradeItems(run.results, judge, (item) => printGradedItem(item));
  const report = buildAnswerReport(graded, {
    agent: run.options.model,
    judge: judge?.model ?? null,
  });
  printAnswerReport(report);

  const gradedAt = new Date().toISOString();
  const path = await saveResult(gradedAt, `graded_${run.label}`, {
    kind: "graded-run",
    gradedAt,
    sourceRun,
    label: run.label,
    agent: { model: run.options.model, system: run.options.system },
    judge: judge ? { model: judge.model, promptVersion: JUDGE_PROMPT_VERSION } : null,
    report,
    items: graded,
  });
  console.log(`\nSaved ${path}`);

  // After saving: a Langfuse outage must not lose the graded file.
  if (isLangfuseConfigured()) {
    try {
      const sent = await postScores(graded, { label: run.label, judgeModel: judge?.model ?? null });
      console.log(`Sent ${sent} scores to Langfuse (items without a traceId are skipped)`);
    } catch (err) {
      console.error("Could not send scores to Langfuse:", err);
    }
  }

  return { graded, report, path };
}
