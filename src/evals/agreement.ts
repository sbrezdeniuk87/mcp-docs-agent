// Judge sanity check: how often does the LLM judge agree with human labels?
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { GradedItem } from "./answer-grading.js";

export const HUMAN_LABELS_URL = new URL("../../evals/human-labels.json", import.meta.url);

const score = z.number().int().min(1).max(5);

export const humanLabelsSchema = z.object({
  /** File name of the answer run the labels were made on: labels only fit those exact answers. */
  answersRun: z.string().min(1),
  labeler: z.string().min(1),
  note: z.string().optional(),
  labels: z
    .array(
      z.object({
        id: z.string().min(1),
        faithfulness: score,
        correctness: score,
        refused: z.boolean(),
        note: z.string().optional(),
      }),
    )
    .min(1),
});

export type HumanLabels = z.infer<typeof humanLabelsSchema>;
type Label = HumanLabels["labels"][number];

export async function loadHumanLabels(url: URL = HUMAN_LABELS_URL): Promise<HumanLabels> {
  return humanLabelsSchema.parse(JSON.parse(await readFile(url, "utf8")));
}

type ScoreField = "faithfulness" | "correctness";

export type Disagreement = {
  id: string;
  field: ScoreField | "refused";
  human: number | boolean;
  judge: number | boolean;
};

function scoreAgreement(pairs: { human: number; judge: number }[]) {
  const n = pairs.length;
  const diffs = pairs.map((p) => Math.abs(p.human - p.judge));
  return {
    exact: n ? diffs.filter((d) => d === 0).length / n : null,
    within1: n ? diffs.filter((d) => d <= 1).length / n : null,
    meanAbsDiff: n ? diffs.reduce((a, b) => a + b, 0) / n : null,
    /** Mean of judge minus human: > 0 means the judge is more lenient. */
    bias: n ? pairs.reduce((sum, p) => sum + (p.judge - p.human), 0) / n : null,
  };
}

export function compareWithJudge(labels: Label[], graded: GradedItem[]) {
  const byId = new Map(graded.map((item) => [item.id, item]));
  const pairs: { label: Label; judge: NonNullable<GradedItem["judge"]> }[] = [];
  const missing: string[] = [];

  for (const label of labels) {
    const judge = byId.get(label.id)?.judge;
    if (judge) pairs.push({ label, judge });
    else missing.push(label.id);
  }

  const disagreements: Disagreement[] = [];
  for (const { label, judge } of pairs) {
    for (const field of ["faithfulness", "correctness"] as const) {
      if (label[field] !== judge[field]) {
        disagreements.push({ id: label.id, field, human: label[field], judge: judge[field] });
      }
    }
    if (label.refused !== judge.refused) {
      disagreements.push({
        id: label.id,
        field: "refused",
        human: label.refused,
        judge: judge.refused,
      });
    }
  }

  const n = pairs.length;
  return {
    compared: n,
    missing,
    faithfulness: scoreAgreement(
      pairs.map((p) => ({ human: p.label.faithfulness, judge: p.judge.faithfulness })),
    ),
    correctness: scoreAgreement(
      pairs.map((p) => ({ human: p.label.correctness, judge: p.judge.correctness })),
    ),
    refusedAgreement: n
      ? pairs.filter((p) => p.label.refused === p.judge.refused).length / n
      : null,
    disagreements,
  };
}
