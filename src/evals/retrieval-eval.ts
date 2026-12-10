// Retrieval eval runner (composition root, not the MCP server: console.log is fine here).
//
//   npm run eval:retrieval                          # eval the current index
//   npm run eval:retrieval -- --k 3                 # top 3 documents instead of 5
//   npm run eval:retrieval -- --max-chars 400       # re-index with 400-char chunks first
//   npm run eval:retrieval -- --max-chars 1200 --overlap 150 --label big-chunks
//
// --max-chars rewrites the chunks table. The MCP server re-indexes with its own
// settings (400/50) on its next start, so the index goes back to normal then.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

import { pool } from "../db.js";
import { getChunkStats } from "../chunks.js";
import { listDocumentIds } from "../documents.js";
import { createIndexer } from "../indexer.js";
import { LocalEmbeddingProvider } from "../local-embedding-provider.js";
import { createSearcher } from "../searcher.js";
import {
  dedupeByDocument,
  hitAtK,
  mean,
  recallAtK,
  reciprocalRank,
  type RankedDoc,
} from "./metrics.js";

const DATASET_URL = new URL("../../evals/retrieval.json", import.meta.url);
const RESULTS_URL = new URL("../../evals/results/", import.meta.url);

// The dataset is hand-written: validate it instead of trusting the shape.
const datasetSchema = z
  .array(
    z.object({
      id: z.string().min(1),
      question: z.string().min(1),
      expectedDocIds: z.array(z.string()),
      tags: z.array(z.string()).default([]),
    }),
  )
  .min(1);
type EvalItem = z.infer<typeof datasetSchema>[number];

interface AnswerableResult {
  kind: "answerable";
  id: string;
  question: string;
  tags: string[];
  expectedDocIds: string[];
  hit: boolean;
  recall: number;
  reciprocalRank: number;
  /** Rank of the first relevant doc in the fetched results, null if not found. */
  firstRelevantRank: number | null;
  topDocId: string | null;
  topScore: number | null;
  /** true if the top-1 document is relevant: used for the score distribution. */
  topIsRelevant: boolean;
  ranked: RankedDoc[];
}

interface NoAnswerResult {
  kind: "no-answer";
  id: string;
  question: string;
  tags: string[];
  topDocId: string | null;
  topScore: number | null;
  ranked: RankedDoc[];
}

type QuestionResult = AnswerableResult | NoAnswerResult;

function parseCli() {
  const { values } = parseArgs({
    options: {
      k: { type: "string", default: "5" },
      fetch: { type: "string" },
      "max-chars": { type: "string" },
      overlap: { type: "string" },
      label: { type: "string" },
    },
  });

  const k = toPositiveInt(values.k, "--k");
  // search() returns chunks; one long doc can take several slots, so after
  // dedupe there could be fewer than k documents. Fetch more chunks than k.
  const fetch = values.fetch ? toPositiveInt(values.fetch, "--fetch") : k * 3;
  const maxChars = values["max-chars"] ? toPositiveInt(values["max-chars"], "--max-chars") : null;
  // Default overlap ~12.5% of the chunk size.
  const overlap =
    values.overlap !== undefined
      ? toNonNegativeInt(values.overlap, "--overlap")
      : maxChars !== null
        ? Math.round(maxChars * 0.125)
        : null;
  if (overlap !== null && maxChars === null) {
    throw new Error("--overlap only makes sense together with --max-chars");
  }
  const label = values.label ?? (maxChars !== null ? `chunks-${maxChars}` : "current-index");

  return { k, fetch, maxChars, overlap, label };
}

function toPositiveInt(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${value}"`);
  return n;
}

function toNonNegativeInt(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer, got "${value}"`);
  return n;
}

async function loadDataset(): Promise<EvalItem[]> {
  const raw = JSON.parse(await readFile(DATASET_URL, "utf8"));
  const items = datasetSchema.parse(raw);

  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) throw new Error(`Duplicate question id in dataset: ${item.id}`);
    ids.add(item.id);
  }
  return items;
}

function evaluate(item: EvalItem, ranked: RankedDoc[], k: number): QuestionResult {
  const top = ranked[0];
  const base = {
    id: item.id,
    question: item.question,
    tags: item.tags,
    topDocId: top?.documentId ?? null,
    topScore: top?.score ?? null,
    ranked,
  };

  if (item.expectedDocIds.length === 0) {
    return { kind: "no-answer", ...base };
  }

  const expected = new Set(item.expectedDocIds);
  const firstRelevant = ranked.find((doc) => expected.has(doc.documentId));

  return {
    kind: "answerable",
    ...base,
    expectedDocIds: item.expectedDocIds,
    hit: hitAtK(ranked, item.expectedDocIds, k),
    recall: recallAtK(ranked, item.expectedDocIds, k),
    reciprocalRank: reciprocalRank(ranked, item.expectedDocIds),
    firstRelevantRank: firstRelevant?.rank ?? null,
    topIsRelevant: top !== undefined && expected.has(top.documentId),
  };
}

// ---------- report ----------

const fmt = (n: number | null, digits = 3) => (n === null || Number.isNaN(n) ? "n/a" : n.toFixed(digits));
const pad = (s: string, width: number) => (s.length > width ? s.slice(0, width - 1) + "…" : s.padEnd(width));

function summarize(results: AnswerableResult[]) {
  return {
    questions: results.length,
    // hit@1 does not saturate on a small corpus the way hit@k does: always report it.
    hitAt1: mean(results.map((r) => (r.topIsRelevant ? 1 : 0))),
    hitAtK: mean(results.map((r) => (r.hit ? 1 : 0))),
    recallAtK: mean(results.map((r) => r.recall)),
    mrr: mean(results.map((r) => r.reciprocalRank)),
  };
}

function scoreStats(scores: number[]) {
  if (scores.length === 0) return { n: 0, min: NaN, mean: NaN, max: NaN };
  return { n: scores.length, min: Math.min(...scores), mean: mean(scores), max: Math.max(...scores) };
}

function buildReport(results: QuestionResult[]) {
  const answerable = results.filter((r): r is AnswerableResult => r.kind === "answerable");
  const noAnswer = results.filter((r): r is NoAnswerResult => r.kind === "no-answer");

  const tags = [...new Set(answerable.flatMap((r) => r.tags))].sort();
  const byTag = Object.fromEntries(tags.map((tag) => [tag, summarize(answerable.filter((r) => r.tags.includes(tag)))]));

  // Threshold tuning: top-1 score when the top doc is right vs when it is wrong / there is no answer.
  const correctTopScores = answerable.filter((r) => r.topIsRelevant && r.topScore !== null).map((r) => r.topScore!);
  const wrongTopScores = [
    ...answerable.filter((r) => !r.topIsRelevant && r.topScore !== null).map((r) => r.topScore!),
    ...noAnswer.filter((r) => r.topScore !== null).map((r) => r.topScore!),
  ];

  return {
    overall: summarize(answerable),
    byTag,
    scoreDistribution: {
      correctTop1: scoreStats(correctTopScores),
      wrongTop1OrNoAnswer: scoreStats(wrongTopScores),
    },
  };
}

function printReport(results: QuestionResult[], report: ReturnType<typeof buildReport>, k: number) {
  const answerable = results.filter((r): r is AnswerableResult => r.kind === "answerable");
  const noAnswer = results.filter((r): r is NoAnswerResult => r.kind === "no-answer");

  console.log(`\nAnswerable questions (k = ${k})`);
  console.log(`${pad("id", 5)} ${pad("hit", 4)} ${pad("recall", 7)} ${pad("rank", 5)} ${pad("top score", 10)} ${pad("top doc", 27)} question`);
  for (const r of answerable) {
    const mark = r.hit ? (r.topIsRelevant ? "✓" : "~") : "✗";
    console.log(
      `${pad(r.id, 5)} ${pad(mark, 4)} ${pad(fmt(r.recall, 2), 7)} ${pad(String(r.firstRelevantRank ?? "-"), 5)} ` +
        `${pad(fmt(r.topScore), 10)} ${pad(r.topDocId ?? "-", 27)} ${pad(r.question, 60)}`,
    );
  }
  console.log("  ✓ relevant doc is top-1   ~ hit, but not top-1   ✗ miss");

  console.log("\nNo-answer questions (lower top score is better)");
  for (const r of noAnswer) {
    console.log(`${pad(r.id, 5)} ${pad(fmt(r.topScore), 10)} ${pad(r.topDocId ?? "-", 27)} ${pad(r.question, 60)}`);
  }

  console.log("\nSummary");
  const { overall } = report;
  console.log(
    `  overall (${overall.questions} q): hit@1 ${fmt(overall.hitAt1)}  hit@${k} ${fmt(overall.hitAtK)}  recall@${k} ${fmt(overall.recallAtK)}  MRR ${fmt(overall.mrr)}`,
  );
  for (const [tag, s] of Object.entries(report.byTag)) {
    console.log(
      `  ${pad(tag, 12)} (${String(s.questions).padStart(2)} q): hit@1 ${fmt(s.hitAt1)}  hit@${k} ${fmt(s.hitAtK)}  recall@${k} ${fmt(s.recallAtK)}  MRR ${fmt(s.mrr)}`,
    );
  }

  const { correctTop1: c, wrongTop1OrNoAnswer: w } = report.scoreDistribution;
  console.log("\nTop-1 score distribution (for the relevance threshold)");
  console.log(`  correct top-1        n=${c.n}  min ${fmt(c.min)}  mean ${fmt(c.mean)}  max ${fmt(c.max)}`);
  console.log(`  wrong / no answer    n=${w.n}  min ${fmt(w.min)}  mean ${fmt(w.mean)}  max ${fmt(w.max)}`);
  if (c.n > 0 && w.n > 0) {
    console.log(
      w.max < c.min
        ? `  separable: any threshold in (${fmt(w.max)}, ${fmt(c.min)}) splits them`
        : `  overlap: ranges intersect in [${fmt(c.min)}, ${fmt(w.max)}], a threshold will cost some correct answers`,
    );
  }
}

// ---------- main ----------

async function main() {
  const options = parseCli();
  const dataset = await loadDataset();

  // One provider for indexing and search: vectors must come from the same model.
  const provider = new LocalEmbeddingProvider();

  if (options.maxChars !== null) {
    const chunkOptions = { maxChars: options.maxChars, overlap: options.overlap! };
    console.log(`Re-indexing with maxChars=${chunkOptions.maxChars}, overlap=${chunkOptions.overlap}...`);
    const indexer = createIndexer({ provider, chunkOptions });
    for (const id of await listDocumentIds()) {
      await indexer.indexDocument(id);
    }
  }

  const index = await getChunkStats();
  if (index.chunks === 0) throw new Error("The chunks table is empty: start the server once or pass --max-chars");
  console.log(
    `Index: ${index.documents} docs, ${index.chunks} chunks, avg ${index.avgChars} / max ${index.maxChars} chars per chunk`,
  );
  console.log(`Dataset: ${dataset.length} questions, k=${options.k}, fetching ${options.fetch} chunks per question`);

  const searcher = createSearcher({ provider });
  const results: QuestionResult[] = [];
  for (const item of dataset) {
    const matches = await searcher.search(item.question, options.fetch);
    results.push(evaluate(item, dedupeByDocument(matches), options.k));
  }

  const report = buildReport(results);
  printReport(results, report, options.k);

  const startedAt = new Date().toISOString();
  await mkdir(RESULTS_URL, { recursive: true });
  // Windows forbids ":" in file names.
  const fileUrl = new URL(`${startedAt.replace(/[:.]/g, "-")}_${options.label}.json`, RESULTS_URL);
  await writeFile(
    fileUrl,
    JSON.stringify({ startedAt, label: options.label, options, index, report, results }, null, 2) + "\n",
  );
  console.log(`\nSaved ${fileURLToPath(fileUrl)}`);
}

try {
  await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  // Standalone script: close the pool, otherwise open connections keep the process alive.
  await pool.end();
}
