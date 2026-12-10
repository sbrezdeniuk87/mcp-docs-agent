// Answer-quality eval dataset (evals/answers.json): schema + loader.
// Shared by the answer-eval runner and the dataset tests.
import { readFile } from "node:fs/promises";
import { z } from "zod";

export const ANSWER_DATASET_URL = new URL("../../evals/answers.json", import.meta.url);

export const answerItemSchema = z
  .object({
    id: z.string().min(1),
    question: z.string().min(1),
    /** Documents the answer should come from; used by the citedExpectedDoc grader. */
    expectedDocIds: z.array(z.string().min(1)),
    /** True for no-answer questions: the agent must say it doesn't know. */
    shouldRefuse: z.boolean(),
    /** Atomic facts a correct answer must contain; input for the judge's correctness score. */
    expectedFacts: z.array(z.string().min(1)),
    tags: z.array(z.string()).default([]),
  })
  .superRefine((item, ctx) => {
    // A refusal question has nothing to cite and no facts; an answerable one needs both.
    // Catches half-edited items (e.g. facts added, shouldRefuse left true).
    const answerable = !item.shouldRefuse;
    if (answerable !== item.expectedDocIds.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: `${item.id}: shouldRefuse must be true exactly when expectedDocIds is empty`,
      });
    }
    if (answerable !== item.expectedFacts.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: `${item.id}: shouldRefuse must be true exactly when expectedFacts is empty`,
      });
    }
  });

export const answerDatasetSchema = z
  .array(answerItemSchema)
  .min(1)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.id)) ctx.addIssue({ code: "custom", message: `duplicate id ${item.id}` });
      seen.add(item.id);
    }
  });

export type AnswerEvalItem = z.infer<typeof answerItemSchema>;

export async function loadAnswerDataset(url: URL = ANSWER_DATASET_URL): Promise<AnswerEvalItem[]> {
  const raw: unknown = JSON.parse(await readFile(url, "utf8"));
  return answerDatasetSchema.parse(raw);
}
