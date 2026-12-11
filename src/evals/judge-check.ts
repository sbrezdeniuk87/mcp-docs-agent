// Judge sanity check: compare the judge's scores in a graded file with human labels.
//
//   npm run eval:judge-check -- evals/results/<ts>_graded_baseline.json
import { readFile } from "node:fs/promises";

import type { GradedItem } from "./answer-grading.js";
import { compareWithJudge, loadHumanLabels } from "./agreement.js";

const pct = (n: number | null) => (n === null ? "-" : `${Math.round(n * 100)}%`);
const num = (n: number | null) => (n === null ? "-" : n.toFixed(2));

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Usage: npm run eval:judge-check -- <graded file>");

  const graded = JSON.parse(await readFile(file, "utf8")) as {
    kind: string;
    sourceRun: string;
    judge: { model: string; promptVersion: string } | null;
    items: GradedItem[];
  };
  if (graded.kind !== "graded-run" || !graded.judge)
    throw new Error(`${file} is not a judged graded run`);

  const labels = await loadHumanLabels();
  // Labels describe specific answer texts: comparing them with another run's answers is meaningless.
  if (labels.answersRun !== graded.sourceRun) {
    throw new Error(`Labels are for ${labels.answersRun}, but ${file} grades ${graded.sourceRun}`);
  }

  const result = compareWithJudge(labels.labels, graded.items);
  console.log(
    `Judge ${graded.judge.model} (prompt ${graded.judge.promptVersion}) vs ${labels.labeler}: ${result.compared} answers`,
  );
  if (result.missing.length) console.log(`  not judged: ${result.missing.join(", ")}`);
  for (const field of ["faithfulness", "correctness"] as const) {
    const s = result[field];
    console.log(
      `  ${field.padEnd(13)} exact ${pct(s.exact)}  within 1 ${pct(s.within1)}  mean |diff| ${num(s.meanAbsDiff)}  bias (judge - human) ${num(s.bias)}`,
    );
  }
  console.log(`  refused       agreement ${pct(result.refusedAgreement)}`);

  if (result.disagreements.length) {
    console.log("\nDisagreements");
    const notes = new Map(labels.labels.map((l) => [l.id, l.note]));
    const reasoning = new Map(graded.items.map((i) => [i.id, i.judge?.reasoning]));
    for (const d of result.disagreements) {
      console.log(`  ${d.id} ${d.field}: human ${d.human}, judge ${d.judge}`);
      console.log(`     human: ${notes.get(d.id) ?? "-"}`);
      console.log(`     judge: ${reasoning.get(d.id) ?? "-"}`);
    }
  }
}

try {
  await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
