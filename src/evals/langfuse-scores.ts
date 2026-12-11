// Attaches eval grades to the Langfuse trace of each question, so in Langfuse you can
// filter traces by score (e.g. faithfulness < 4) and open exactly what the agent did.
import { LangfuseClient } from "@langfuse/client";
import type { GradedItem } from "./answer-grading.js";

export type TraceScore = {
  /** Deterministic: re-grading the same run updates the scores instead of duplicating them. */
  id: string;
  traceId: string;
  name: string;
  value: number;
  dataType: "NUMERIC" | "BOOLEAN";
  comment?: string;
  metadata: Record<string, unknown>;
};

/** Pure mapping from one graded item to its scores; items without a trace get none. */
export function scoresFor(
  item: GradedItem,
  context: { label: string; judgeModel: string | null },
): TraceScore[] {
  if (!item.traceId) return [];
  const { traceId } = item;
  const metadata = { questionId: item.id, label: context.label, judgeModel: context.judgeModel };
  const score = (
    name: string,
    value: number,
    dataType: TraceScore["dataType"],
    comment?: string,
  ): TraceScore => ({
    id: `${traceId}-${name}`,
    traceId,
    name,
    value,
    dataType,
    ...(comment ? { comment } : {}),
    metadata,
  });

  const scores = [
    score("completed", Number(item.code.completed), "BOOLEAN"),
    score("called_search", Number(item.code.calledSearch), "BOOLEAN"),
  ];
  if (item.code.citedExpectedDocs !== null) {
    scores.push(score("cited_expected_docs", item.code.citedExpectedDocs, "NUMERIC"));
  }
  if (item.judge) {
    scores.push(
      score("faithfulness", item.judge.faithfulness, "NUMERIC", item.judge.reasoning),
      score("correctness", item.judge.correctness, "NUMERIC"),
      score("refused", Number(item.judge.refused), "BOOLEAN"),
    );
  }
  return scores;
}

/** Sends the scores and waits until they are delivered. Returns how many were sent. */
export async function postScores(
  items: GradedItem[],
  context: { label: string; judgeModel: string | null },
): Promise<number> {
  const scores = items.flatMap((item) => scoresFor(item, context));
  if (scores.length === 0) return 0;

  const langfuse = new LangfuseClient();
  for (const score of scores) langfuse.score.create(score);
  await langfuse.shutdown();
  return scores.length;
}
