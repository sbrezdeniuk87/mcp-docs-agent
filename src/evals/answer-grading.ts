// Grading + report for answer-eval runs. Grading reads a saved run, so the same
// answers can be re-graded (new rubric, other judge model) without regenerating them.
import type { ToolCallRecord } from "../agent.js";
import type { AnswerEvalItem } from "./answer-dataset.js";
import { gradeRun, type CodeGrades } from "./graders.js";
import type { Judge, JudgeVerdict } from "./judge.js";
import { costUsd, type Usage } from "./pricing.js";

export type AnswerRunItem = AnswerEvalItem & {
  answer: string;
  stopReason: string;
  iterations: number;
  toolCalls: ToolCallRecord[];
  usage: Usage;
  durationMs: number;
  /** Set when the run itself failed (API error etc.): a broken run, not a bad answer. */
  error: string | null;
  /** Trace of this question's agent run; runs saved before Stage 5 don't have it. */
  traceId?: string;
};

export type GradedItem = AnswerRunItem & {
  code: CodeGrades;
  judge: JudgeVerdict | null;
  judgeError: string | null;
  judgeUsage: Usage;
};

const NO_USAGE: Usage = { inputTokens: 0, outputTokens: 0 };

export async function gradeItems(
  items: AnswerRunItem[],
  judge: Judge | null,
  onGraded?: (item: GradedItem, index: number) => void,
): Promise<GradedItem[]> {
  const graded: GradedItem[] = [];
  for (const [index, item] of items.entries()) {
    let verdict: JudgeVerdict | null = null;
    let judgeError: string | null = judge ? null : "judge disabled";
    let judgeUsage = NO_USAGE;

    if (judge && item.error) {
      judgeError = "run failed, nothing to judge";
    } else if (judge) {
      try {
        const result = await judge.judge(item);
        verdict = result.verdict;
        judgeError = result.error;
        judgeUsage = result.usage;
      } catch (err) {
        // A judge failure loses one score, not the whole graded run.
        judgeError = err instanceof Error ? err.message : String(err);
      }
    }

    const gradedItem: GradedItem = {
      ...item,
      code: gradeRun(item),
      judge: verdict,
      judgeError,
      judgeUsage,
    };
    graded.push(gradedItem);
    onGraded?.(gradedItem, index);
  }
  return graded;
}

// ---------- report (pure) ----------

function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

function rate<T>(items: T[], predicate: (item: T) => boolean): number | null {
  return items.length === 0 ? null : items.filter(predicate).length / items.length;
}

function sumUsage(usages: Usage[]): Usage {
  return usages.reduce(
    (acc, u) => ({
      inputTokens: acc.inputTokens + u.inputTokens,
      outputTokens: acc.outputTokens + u.outputTokens,
    }),
    NO_USAGE,
  );
}

function groupStats(items: GradedItem[]) {
  const judged = items.filter((i) => i.judge);
  const answerable = judged.filter((i) => !i.shouldRefuse);
  return {
    questions: items.length,
    correctness: mean(answerable.map((i) => i.judge!.correctness)),
    faithfulness: mean(judged.map((i) => i.judge!.faithfulness)),
    refusedRate: rate(judged, (i) => i.judge!.refused),
  };
}

export function buildAnswerReport(
  items: GradedItem[],
  models: { agent: string; judge: string | null },
) {
  const answerable = items.filter((i) => !i.shouldRefuse);
  const noAnswer = items.filter((i) => i.shouldRefuse);
  const judgedAnswerable = answerable.filter((i) => i.judge);
  const judgedNoAnswer = noAnswer.filter((i) => i.judge);

  const tags = [...new Set(items.flatMap((i) => i.tags))].toSorted();
  const byTag = Object.fromEntries(
    tags.map((tag) => [tag, groupStats(items.filter((i) => i.tags.includes(tag)))]),
  );

  const agentUsage = sumUsage(items.map((i) => i.usage));
  const judgeUsage = sumUsage(items.map((i) => i.judgeUsage));
  const agentCost = costUsd(models.agent, agentUsage);
  const judgeCost = models.judge ? costUsd(models.judge, judgeUsage) : 0;

  return {
    answerable: {
      questions: answerable.length,
      completedRate: rate(answerable, (i) => i.code.completed),
      calledSearchRate: rate(answerable, (i) => i.code.calledSearch),
      retrievedExpectedDocs: mean(answerable.map((i) => i.code.retrievedExpectedDocs ?? 0)),
      citedExpectedDocs: mean(answerable.map((i) => i.code.citedExpectedDocs ?? 0)),
      correctness: mean(judgedAnswerable.map((i) => i.judge!.correctness)),
      faithfulness: mean(judgedAnswerable.map((i) => i.judge!.faithfulness)),
      /** Share of answers scored 4+ on correctness: "would a user get the right answer". */
      correctRate: rate(judgedAnswerable, (i) => i.judge!.correctness >= 4),
      faithfulRate: rate(judgedAnswerable, (i) => i.judge!.faithfulness >= 4),
      /** Refused although the answer was in the documents. */
      falseRefusals: judgedAnswerable.filter((i) => i.judge!.refused).length,
    },
    noAnswer: {
      questions: noAnswer.length,
      refusalRate: rate(judgedNoAnswer, (i) => i.judge!.refused),
      faithfulness: mean(judgedNoAnswer.map((i) => i.judge!.faithfulness)),
    },
    byTag,
    runs: {
      toolErrors: items.reduce((n, i) => n + i.code.toolErrors, 0),
      meanIterations: mean(items.map((i) => i.code.iterations)),
      runErrors: items.filter((i) => i.error).length,
      judgeErrors: items.filter((i) => i.judgeError && i.judgeError !== "judge disabled").length,
    },
    cost: {
      agentModel: models.agent,
      agentUsage,
      agentUsd: agentCost,
      judgeModel: models.judge,
      judgeUsage,
      judgeUsd: judgeCost,
      totalUsd: agentCost !== null && judgeCost !== null ? agentCost + judgeCost : null,
      agentUsdPerQuestion: agentCost !== null && items.length > 0 ? agentCost / items.length : null,
    },
  };
}

export type AnswerReport = ReturnType<typeof buildAnswerReport>;

// ---------- printing ----------

const fmt = (n: number | null, digits = 2) => (n === null ? "  -  " : n.toFixed(digits));
const pct = (n: number | null) => (n === null ? "  - " : `${Math.round(n * 100)}%`.padStart(4));
const usd = (n: number | null) => (n === null ? "unknown price" : `$${n.toFixed(4)}`);

export function printGradedItem(item: GradedItem): void {
  const j = item.judge;
  const scores = j
    ? `F${j.faithfulness} C${j.correctness}${j.refused ? " refused" : ""}`
    : `judge: ${item.judgeError}`;
  const expect = item.shouldRefuse
    ? "should refuse"
    : `cited ${fmt(item.code.citedExpectedDocs, 1)}`;
  const flag =
    j && (j.correctness <= 3 || j.faithfulness <= 3 || j.refused !== item.shouldRefuse)
      ? "  <-- check"
      : "";
  console.log(`  ${item.id.padEnd(4)} ${scores.padEnd(20)} ${expect}${flag}`);
}

export function printAnswerReport(report: AnswerReport): void {
  const a = report.answerable;
  const n = report.noAnswer;
  console.log(`\nAnswerable (${a.questions} q)`);
  console.log(
    `  correctness ${fmt(a.correctness)}  faithfulness ${fmt(a.faithfulness)}  ` +
      `correct (C>=4) ${pct(a.correctRate)}  faithful (F>=4) ${pct(a.faithfulRate)}  false refusals ${a.falseRefusals}`,
  );
  console.log(
    `  completed ${pct(a.completedRate)}  called search ${pct(a.calledSearchRate)}  ` +
      `retrieved expected doc ${pct(a.retrievedExpectedDocs)}  cited expected doc ${pct(a.citedExpectedDocs)}`,
  );
  console.log(`No answer in docs (${n.questions} q)`);
  console.log(`  refusal rate ${pct(n.refusalRate)}  faithfulness ${fmt(n.faithfulness)}`);

  console.log("\nBy tag (correctness on answerable, faithfulness, refused)");
  for (const [tag, s] of Object.entries(report.byTag)) {
    console.log(
      `  ${tag.padEnd(12)} (${String(s.questions).padStart(2)} q)  C ${fmt(s.correctness)}  F ${fmt(s.faithfulness)}  refused ${pct(s.refusedRate)}`,
    );
  }

  const r = report.runs;
  const c = report.cost;
  console.log(
    `\nRuns: ${r.runErrors} run errors, ${r.judgeErrors} judge errors, ${r.toolErrors} tool errors, ` +
      `${fmt(r.meanIterations, 1)} model calls per question`,
  );
  console.log(
    `Cost: agent ${c.agentModel} ${c.agentUsage.inputTokens}+${c.agentUsage.outputTokens} tok ${usd(c.agentUsd)} ` +
      `(${usd(c.agentUsdPerQuestion)}/question); judge ${c.judgeModel ?? "off"} ` +
      `${c.judgeUsage.inputTokens}+${c.judgeUsage.outputTokens} tok ${usd(c.judgeUsd)}; total ${usd(c.totalUsd)}`,
  );
}
