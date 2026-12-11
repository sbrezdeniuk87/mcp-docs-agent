import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { answerDatasetSchema, loadAnswerDataset } from "../evals/answer-dataset.js";

const RETRIEVAL_URL = new URL("../../evals/retrieval.json", import.meta.url);

type RetrievalItem = { id: string; question: string; expectedDocIds: string[]; tags: string[] };

describe("evals/answers.json", () => {
  it("is valid against the schema", async () => {
    await expect(loadAnswerDataset()).resolves.toBeDefined();
  });

  it("matches retrieval.json, so both evals measure the same questions", async () => {
    // answers.json copies questions instead of referencing them by id: each file is
    // self-contained. This test is the price of the copy: it catches drift.
    const answers = await loadAnswerDataset();
    const retrieval = JSON.parse(await readFile(RETRIEVAL_URL, "utf8")) as RetrievalItem[];
    const pick = ({ id, question, expectedDocIds, tags }: RetrievalItem) => ({
      id,
      question,
      expectedDocIds,
      tags,
    });

    expect(answers.map(pick)).toEqual(retrieval.map(pick));
  });

  it("has refusal questions to measure the refusal rate", async () => {
    const answers = await loadAnswerDataset();

    expect(answers.filter((item) => item.shouldRefuse).length).toBeGreaterThan(0);
  });
});

describe("answerDatasetSchema", () => {
  const valid = {
    id: "q1",
    question: "How many vacation days?",
    expectedDocIds: ["vacation-policy.md"],
    shouldRefuse: false,
    expectedFacts: ["26 days"],
    tags: [],
  };

  it("accepts a consistent answerable and refusal item", () => {
    const refusal = {
      ...valid,
      id: "q2",
      expectedDocIds: [],
      shouldRefuse: true,
      expectedFacts: [],
    };

    expect(answerDatasetSchema.safeParse([valid, refusal]).success).toBe(true);
  });

  it("rejects an answerable item without facts", () => {
    expect(answerDatasetSchema.safeParse([{ ...valid, expectedFacts: [] }]).success).toBe(false);
  });

  it("rejects a refusal item that still has expected documents or facts", () => {
    expect(answerDatasetSchema.safeParse([{ ...valid, shouldRefuse: true }]).success).toBe(false);
  });

  it("rejects duplicate ids", () => {
    expect(answerDatasetSchema.safeParse([valid, valid]).success).toBe(false);
  });
});
