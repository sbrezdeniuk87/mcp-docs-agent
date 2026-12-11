// Compares two saved retrieval-eval runs question by question: which questions moved,
// and in which direction. With 28 questions, "MRR +0.013" is one question; this shows which.
//
//   npm run eval:compare -- evals/results/<before>.json evals/results/<after>.json
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

type SavedResult = {
  id: string;
  kind: "answerable" | "no-answer";
  question: string;
  firstRelevantRank?: number | null;
  reciprocalRank?: number;
  topDocId: string | null;
};

type SavedRun = {
  label: string;
  report: { overall: { hitAt1: number; mrr: number; questions: number } };
  results: SavedResult[];
};

export type RankChange = {
  id: string;
  question: string;
  before: number | null;
  after: number | null;
  /** Positive: the relevant document moved up. */
  deltaRR: number;
};

/** Pure: answerable questions whose first relevant rank changed, biggest change first. */
export function rankChanges(before: SavedRun, after: SavedRun): RankChange[] {
  const afterById = new Map(after.results.map((r) => [r.id, r]));
  const changes: RankChange[] = [];

  for (const b of before.results) {
    const a = afterById.get(b.id);
    if (!a || b.kind !== "answerable" || a.kind !== "answerable") continue;
    const deltaRR = (a.reciprocalRank ?? 0) - (b.reciprocalRank ?? 0);
    if (Math.abs(deltaRR) < 1e-9) continue;
    changes.push({
      id: b.id,
      question: b.question,
      before: b.firstRelevantRank ?? null,
      after: a.firstRelevantRank ?? null,
      deltaRR,
    });
  }
  return changes.toSorted((x, y) => Math.abs(y.deltaRR) - Math.abs(x.deltaRR));
}

/**
 * Two-sided sign test: if neither config were better, each changed question would be
 * equally likely to go up or down (p = 0.5). Returns the probability of a split at least
 * this lopsided. Ignores how far a question moved, only the direction: crude, but it
 * makes no assumptions, which is all 30 questions can support.
 */
export function signTestP(up: number, down: number): number {
  const n = up + down;
  if (n === 0) return 1;
  const extreme = Math.min(up, down);
  let tail = 0;
  for (let i = 0; i <= extreme; i++) tail += binomial(n, i);
  return Math.min(1, (2 * tail) / 2 ** n);
}

function binomial(n: number, k: number): number {
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
}

async function load(path: string): Promise<SavedRun> {
  return JSON.parse(await readFile(path, "utf8")) as SavedRun;
}

async function main() {
  const [beforePath, afterPath] = process.argv.slice(2);
  if (!beforePath || !afterPath) {
    throw new Error("Usage: npm run eval:compare -- <before.json> <after.json>");
  }
  const [before, after] = await Promise.all([load(beforePath), load(afterPath)]);
  const b = before.report.overall;
  const a = after.report.overall;

  console.log(`before: ${basename(beforePath)}\nafter:  ${basename(afterPath)}\n`);
  console.log(
    `hit@1 ${b.hitAt1.toFixed(3)} → ${a.hitAt1.toFixed(3)}   MRR ${b.mrr.toFixed(3)} → ${a.mrr.toFixed(3)}` +
      `   (one rank 1→2 = ${(0.5 / b.questions).toFixed(3)} MRR)`,
  );

  const changes = rankChanges(before, after);
  if (changes.length === 0) {
    console.log("\nNo question changed rank.");
    return;
  }
  const up = changes.filter((c) => c.deltaRR > 0).length;
  const down = changes.length - up;
  console.log(`\n${up} up, ${down} down (sign test p = ${signTestP(up, down).toFixed(2)}):`);
  for (const c of changes) {
    const arrow = c.deltaRR > 0 ? "▲" : "▼";
    console.log(
      `  ${arrow} ${c.id} rank ${c.before ?? "-"} → ${c.after ?? "-"}  ${c.question.slice(0, 70)}`,
    );
  }
}

// Only run as a CLI, so tests can import rankChanges.
if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  try {
    await main();
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
}
