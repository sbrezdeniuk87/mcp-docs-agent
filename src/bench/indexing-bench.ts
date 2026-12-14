// Standalone script (not the server): console.log and pool.end() are fine here.
//
// Measures how much full re-indexing blocks the event loop, i.e. how long a request that
// arrives during indexing (a tool call, a search) has to wait.
//   npm run bench:indexing -- [--provider local|worker] [--rounds 3]
// Re-indexes every document with the server's chunk options (force), so the index ends up
// exactly as the server would build it.
import { monitorEventLoopDelay } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { pool } from "../db.js";
import { listDocumentIds } from "../documents.js";
import type { EmbeddingProvider } from "../embeddings.js";
import { SERVER_CHUNK_OPTIONS } from "../index-config.js";
import { createIndexer } from "../indexer.js";
import { LocalEmbeddingProvider } from "../local-embedding-provider.js";
import { WorkerEmbeddingProvider } from "../worker-embedding-provider.js";

const { values } = parseArgs({
  options: {
    provider: { type: "string", default: "local" },
    rounds: { type: "string", default: "3" },
  },
});
const rounds = Number(values.rounds);

let provider: EmbeddingProvider & { close?: () => Promise<void> };
if (values.provider === "local") provider = new LocalEmbeddingProvider();
else if (values.provider === "worker") provider = new WorkerEmbeddingProvider();
else throw new Error(`--provider must be local or worker, got "${values.provider}"`);

const ms = (ns: number) => Math.round(ns / 1e6);
const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;

/** Runs fn while measuring event-loop delay and the latency of a DB ping due every 20 ms. */
async function underLoad<T>(fn: () => Promise<T>) {
  const delay = monitorEventLoopDelay({ resolution: 5 });
  const pings: number[] = [];
  const state = { pinging: true };
  const pinger = (async () => {
    while (state.pinging) {
      // Latency from when the request was due, so time spent waiting for a blocked
      // event loop counts, as it would for a real request.
      const due = performance.now() + 20;
      await new Promise((r) => setTimeout(r, 20));
      await pool.query("SELECT 1");
      pings.push(performance.now() - due);
    }
  })();

  delay.enable();
  const started = performance.now();
  const result = await fn();
  const durationMs = Math.round(performance.now() - started);
  delay.disable();
  state.pinging = false;
  await pinger;

  const sortedPings = pings.toSorted((a, b) => a - b);
  return {
    result,
    durationMs,
    loopDelayMaxMs: ms(delay.max),
    loopDelayP99Ms: ms(delay.percentile(99)),
    pingCount: pings.length,
    pingP50Ms: Math.round(percentile(sortedPings, 0.5)),
    pingMaxMs: Math.round(sortedPings.at(-1) ?? 0),
  };
}

const indexer = createIndexer({ provider, chunkOptions: SERVER_CHUNK_OPTIONS });
const ids = await listDocumentIds();

const load = await underLoad(() => provider.embed("warm up: loads the model"));
console.log(`provider=${values.provider}, ${ids.length} documents, ${rounds} rounds`);
console.log("model load:", { ...load, result: undefined });

for (let round = 1; round <= rounds; round++) {
  const run = await underLoad(async () => {
    let chunks = 0;
    for (const id of ids) chunks += (await indexer.indexDocument(id, { force: true })).chunks;
    return chunks;
  });
  console.log(`round ${round}:`, { chunks: run.result, ...run, result: undefined });
}

await provider.close?.();
await pool.end();
