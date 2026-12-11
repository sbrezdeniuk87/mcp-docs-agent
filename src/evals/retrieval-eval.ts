// Retrieval eval runner (composition root, not the MCP server: console.log is fine here).
//
//   npm run eval:retrieval                          # eval the current index
//   npm run eval:retrieval -- --k 3                 # top 3 documents instead of 5
//   npm run eval:retrieval -- --max-chars 400       # re-index with 400-char chunks first
//   npm run eval:retrieval -- --max-chars 1200 --overlap 150 --label big-chunks
//   npm run eval:retrieval -- --max-chars 400 --overlap 50 --overlap-boundary char
//   npm run eval:retrieval -- --search hybrid --keyword-weight 0.5   # keyword + vector, RRF
//   npm run eval:retrieval -- --rerank                              # + cross-encoder re-ranker
//   npm run eval:retrieval -- --split tune                          # held-out: tune here,
//   npm run eval:retrieval -- --split test                          # report the decision here
//
// --max-chars rewrites the chunks table. The MCP server re-indexes with its own
// settings (400/50, sentence) on its next start, so the index goes back to normal then.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";

import { pool } from "../db.js";
import { getChunkStats } from "../chunks.js";
import { listDocumentIds } from "../documents.js";
import { createIndexer } from "../indexer.js";
import type { OverlapBoundary } from "../chunker.js";
import { LocalEmbeddingProvider } from "../local-embedding-provider.js";
import { LocalCrossEncoderReranker } from "../local-reranker.js";
import { createSearcher, isSearchMode, SEARCH_MODES } from "../searcher.js";
import {
  dedupeByDocument,
  hitAtK,
  mean,
  recallAtK,
  reciprocalRank,
  type RankedDoc,
} from "./metrics.js";
import { saveResult, toNonNegativeInt, toPositiveInt } from "./run-utils.js";

const DATASET_URL = new URL("../../evals/retrieval.json", import.meta.url);

// The dataset is hand-written: validate it instead of trusting the shape.
const datasetSchema = z
  .array(
    z.object({
      id: z.string().min(1),
      question: z.string().min(1),
      expectedDocIds: z.array(z.string()),
      tags: z.array(z.string()).default([]),
      /** Held-out split: tune settings on "tune", report the decision on "test". */
      split: z.enum(["tune", "test"]),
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
      "overlap-boundary": { type: "string" },
      search: { type: "string", default: "vector" },
      candidates: { type: "string", default: "30" },
      "rrf-k": { type: "string", default: "60" },
      "keyword-weight": { type: "string", default: "1" },
      rerank: { type: "boolean", default: false },
      split: { type: "string", default: "all" },
      "rerank-candidates": { type: "string", default: "20" },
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
  // Default = the server's setting, so a plain --max-chars run measures what users get.
  const overlapBoundary = values["overlap-boundary"] ?? "sentence";
  if (!isOverlapBoundary(overlapBoundary)) {
    throw new Error(`--overlap-boundary must be char, word or sentence, got "${overlapBoundary}"`);
  }
  if (values["overlap-boundary"] !== undefined && maxChars === null) {
    throw new Error("--overlap-boundary only makes sense together with --max-chars");
  }
  const label = values.label ?? (maxChars !== null ? `chunks-${maxChars}` : "current-index");

  const search = values.search;
  if (!isSearchMode(search)) {
    throw new Error(`--search must be one of ${SEARCH_MODES.join(", ")}, got "${search}"`);
  }
  const keywordWeight = Number(values["keyword-weight"]);
  if (!Number.isFinite(keywordWeight) || keywordWeight < 0) {
    throw new Error(
      `--keyword-weight must be a non-negative number, got "${values["keyword-weight"]}"`,
    );
  }
  const candidates = toPositiveInt(values.candidates, "--candidates");
  const rrfK = toNonNegativeInt(values["rrf-k"], "--rrf-k");

  return {
    k,
    fetch,
    maxChars,
    overlap,
    overlapBoundary,
    search,
    candidates,
    rrfK,
    keywordWeight,
    rerank: values.rerank,
    split: parseSplit(values.split),
    rerankCandidates: toPositiveInt(values["rerank-candidates"], "--rerank-candidates"),
    label,
  };
}

function parseSplit(value: string): "tune" | "test" | "all" {
  if (value === "tune" || value === "test" || value === "all") return value;
  throw new Error(`--split must be tune, test or all, got "${value}"`);
}

function isOverlapBoundary(value: string): value is OverlapBoundary {
  return value === "char" || value === "word" || value === "sentence";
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

const fmt = (n: number | null, digits = 3) =>
  n === null || Number.isNaN(n) ? "n/a" : n.toFixed(digits);
const pad = (s: string, width: number) =>
  s.length > width ? s.slice(0, width - 1) + "…" : s.padEnd(width);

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
  return {
    n: scores.length,
    min: Math.min(...scores),
    mean: mean(scores),
    max: Math.max(...scores),
  };
}

function buildReport(results: QuestionResult[]) {
  const answerable = results.filter((r): r is AnswerableResult => r.kind === "answerable");
  const noAnswer = results.filter((r): r is NoAnswerResult => r.kind === "no-answer");

  const tags = [...new Set(answerable.flatMap((r) => r.tags))].toSorted();
  const byTag = Object.fromEntries(
    tags.map((tag) => [tag, summarize(answerable.filter((r) => r.tags.includes(tag)))]),
  );

  // Threshold tuning: top-1 score when the top doc is right vs when it is wrong / there is no answer.
  const correctTopScores = answerable
    .filter((r) => r.topIsRelevant && r.topScore !== null)
    .map((r) => r.topScore!);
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
  console.log(
    `${pad("id", 5)} ${pad("hit", 4)} ${pad("recall", 7)} ${pad("rank", 5)} ${pad("top score", 10)} ${pad("top doc", 27)} question`,
  );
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
    console.log(
      `${pad(r.id, 5)} ${pad(fmt(r.topScore), 10)} ${pad(r.topDocId ?? "-", 27)} ${pad(r.question, 60)}`,
    );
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
  console.log(
    `  correct top-1        n=${c.n}  min ${fmt(c.min)}  mean ${fmt(c.mean)}  max ${fmt(c.max)}`,
  );
  console.log(
    `  wrong / no answer    n=${w.n}  min ${fmt(w.min)}  mean ${fmt(w.mean)}  max ${fmt(w.max)}`,
  );
  if (c.n > 0 && w.n > 0) {
    console.log(
      w.max < c.min
        ? `  separable: any threshold in (${fmt(w.max)}, ${fmt(c.min)}) splits them`
        : `  overlap: ranges intersect in [${fmt(c.min)}, ${fmt(w.max)}], a threshold will cost some correct answers`,
    );
  }
}

function latencyStats(ms: number[]) {
  const sorted = ms.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return {
    meanMs: Math.round(mean(ms)),
    p95Ms: Math.round(at(0.95)),
    maxMs: Math.round(sorted.at(-1)!),
  };
}

// ---------- main ----------

async function main() {
  const options = parseCli();
  const dataset = (await loadDataset()).filter(
    (item) => options.split === "all" || item.split === options.split,
  );

  // One provider for indexing and search: vectors must come from the same model.
  const provider = new LocalEmbeddingProvider();

  if (options.maxChars !== null) {
    const chunkOptions = {
      maxChars: options.maxChars,
      overlap: options.overlap!,
      overlapBoundary: options.overlapBoundary,
    };
    console.log(
      `Re-indexing with maxChars=${chunkOptions.maxChars}, overlap=${chunkOptions.overlap}, ` +
        `overlapBoundary=${chunkOptions.overlapBoundary}...`,
    );
    const indexer = createIndexer({ provider, chunkOptions });
    for (const id of await listDocumentIds()) {
      await indexer.indexDocument(id);
    }
  }

  const index = await getChunkStats();
  if (index.chunks === 0)
    throw new Error("The chunks table is empty: start the server once or pass --max-chars");
  console.log(
    `Index: ${index.documents} docs, ${index.chunks} chunks, avg ${index.avgChars} / max ${index.maxChars} chars per chunk`,
  );
  console.log(
    `Dataset: ${dataset.length} questions (split ${options.split}), k=${options.k}, ` +
      `fetching ${options.fetch} chunks per question`,
  );

  const searcher = createSearcher({
    provider,
    mode: options.search,
    candidates: options.candidates,
    rrfK: options.rrfK,
    keywordWeight: options.keywordWeight,
    ...(options.rerank
      ? { reranker: new LocalCrossEncoderReranker(), rerankCandidates: options.rerankCandidates }
      : {}),
  });
  console.log(
    `Search: ${options.search}` +
      (options.search === "hybrid"
        ? ` (candidates ${options.candidates}, RRF k ${options.rrfK}, keyword weight ${options.keywordWeight})`
        : ""),
  );
  if (options.rerank)
    console.log(`Re-rank: top ${options.rerankCandidates} chunks with a cross-encoder`);
  // Warm-up: the first embed() loads the model; don't count it as search latency.
  await searcher.search("warm up", 1);

  const results: QuestionResult[] = [];
  const latenciesMs: number[] = [];
  for (const item of dataset) {
    const started = performance.now();
    const matches = await searcher.search(item.question, options.fetch);
    latenciesMs.push(performance.now() - started);
    results.push(evaluate(item, dedupeByDocument(matches), options.k));
  }

  const report = { ...buildReport(results), latency: latencyStats(latenciesMs) };
  printReport(results, report, options.k);
  console.log(
    `\nSearch latency: mean ${report.latency.meanMs} ms, p95 ${report.latency.p95Ms} ms, ` +
      `max ${report.latency.maxMs} ms (${latenciesMs.length} queries)`,
  );

  const startedAt = new Date().toISOString();
  const path = await saveResult(startedAt, options.label, {
    startedAt,
    label: options.label,
    options,
    index,
    report,
    results,
  });
  console.log(`\nSaved ${path}`);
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
