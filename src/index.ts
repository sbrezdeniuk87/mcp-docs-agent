import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { checkDb, pool } from "./db.js";
import { listDocumentIds } from "./documents.js";
import { createDocsServer } from "./server.js";
import { parseServerConfig } from "./server-config.js";
import { createHttpApp, MCP_PATH } from "./http-app.js";
import { migrate } from "./migrate.js";
import { createIndexer } from "./indexer.js";
import { SERVER_CHUNK_OPTIONS } from "./index-config.js";
import { WorkerEmbeddingProvider } from "./worker-embedding-provider.js";
import { createShutdown } from "./shutdown.js";
import { createSearcher, isSearchMode, SEARCH_MODES } from "./searcher.js";
import { LocalCrossEncoderReranker } from "./local-reranker.js";
import { insertAuditEntry } from "./audit-log.js";
import { createToolAuditor } from "./tool-audit.js";
import { logger } from "./logger.js";

// Composition root: the only place that knows which embedding model and transport are used.
// Invalid configuration throws here, before anything starts.
const config = parseServerConfig(process.env, process.argv.slice(2));

// Composition root: the only place that knows which embedding model is used.
// One provider instance for indexing and search: the model loads once, and queries
// are embedded by the same model as the documents. It runs in a worker thread, so
// embedding (startup indexing, re-index after a write) doesn't block the event loop:
// measured in README ("Robustness").
const embeddingProvider = new WorkerEmbeddingProvider();
const indexer = createIndexer({ provider: embeddingProvider, chunkOptions: SERVER_CHUNK_OPTIONS });

// Plain vector search by default: hybrid (keyword + vector, RRF) and the cross-encoder
// re-ranker were measured and are not better on this corpus (evals/README.md,
// Experiments 5-6), but they stay one env var away for corpora with more exact terms.
const searchMode = process.env.SEARCH_MODE ?? "vector";
if (!isSearchMode(searchMode)) {
  throw new Error(`SEARCH_MODE must be one of ${SEARCH_MODES.join(", ")}, got "${searchMode}"`);
}
const searcher = createSearcher({
  provider: embeddingProvider,
  mode: searchMode,
  ...(process.env.SEARCH_RERANK === "1" ? { reranker: new LocalCrossEncoderReranker() } : {}),
});
logger.info({ searchMode, rerank: searcher.reranks }, "search configured");

// Every tool handler is wrapped with audited(): the log is written on the server,
// so calls from any client (our chat, Claude Desktop, Inspector) are recorded.
// Each call also produces one "tool call" log line; trace ids come from the request
// context, so they are on every line logged inside the call too.
const audited = createToolAuditor({
  write: insertAuditEntry,
  fallbackSessionId: randomUUID(),
  onWriteError: (err) => logger.error({ err }, "audit log write failed"),
  onEntry: ({ isError, approvalStatus, durationMs, sessionId }) =>
    logger.info({ isError, approval: approvalStatus, durationMs, sessionId }, "tool call"),
});

/**
 * Re-indexes a document after a write. The document itself is already saved
 * (source of truth), so an indexing failure must not turn the tool call into
 * an error: the agent would retry a write that actually succeeded. Instead we
 * log it and tell the agent that search may be stale.
 */
async function reindexAfterWrite(docId: string): Promise<string> {
  try {
    await indexer.indexDocument(docId);
    return "";
  } catch (err) {
    logger.error({ err, docId }, "re-index after write failed");
    return " (warning: search index was not updated, search results for it may be stale)";
  }
}

/**
 * Incremental: documents whose content and index config match the stored fingerprint
 * are skipped, so a restart doesn't re-embed the whole corpus.
 */
async function indexAllDocuments(): Promise<void> {
  const ids = await listDocumentIds();
  const started = performance.now();
  const counts = { indexed: 0, unchanged: 0, superseded: 0 };
  let chunks = 0;
  for (const id of ids) {
    const result = await indexer.indexDocument(id);
    counts[result.status]++;
    chunks += result.chunks;
    logger.debug({ docId: id, ...result }, "document indexed");
  }
  logger.info(
    {
      documents: ids.length,
      ...counts,
      chunks,
      durationMs: Math.round(performance.now() - started),
    },
    "startup indexing done",
  );
}

/**
 * With incremental indexing an unchanged corpus needs no embedding at startup, so the
 * model would load on the first search (~0.7 s). Load it in the background right after
 * connecting instead: it runs in the worker, so requests aren't blocked meanwhile, and
 * a search that arrives first just waits for the same load.
 */
function warmUpEmbeddingModel(): void {
  const started = performance.now();
  embeddingProvider.embed("warm up").then(
    () =>
      logger.info({ durationMs: Math.round(performance.now() - started) }, "embedding model ready"),
    (err: unknown) => {
      // The next embedding call retries the load; only worth a warning.
      if (!shutdown.started) logger.warn({ err }, "embedding model warm-up failed");
    },
  );
}

const docsServerDeps = { searcher, audited, reindexAfterWrite };

/** Ready = not shutting down and the DB answers. Used by /healthz (load balancer checks). */
async function isReady(): Promise<boolean> {
  if (shutdown.started) return false;
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    const applied = await migrate(client);
    logger.info({ scripts: applied.length }, "database migrated");
  } finally {
    client.release();
  }
}

async function startStdio(): Promise<() => Promise<void>> {
  const server = createDocsServer(docsServerDeps);
  await server.connect(new StdioServerTransport());
  logger.info("docs-server running on stdio");
  return () => server.close();
}

async function startHttp(host: string, port: number, apiKey: string): Promise<() => Promise<void>> {
  const httpServer: Server = createServer(
    createHttpApp({
      apiKey,
      createServer: () => createDocsServer(docsServerDeps),
      isReady,
      log: logger,
    }),
  );
  // Longer than the idle timeout of typical load balancers (60 s): otherwise Node may
  // close a kept-alive connection the balancer is about to reuse, and the client gets a 502.
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => resolve());
  });
  logger.info({ url: `http://${host}:${port}${MCP_PATH}` }, "docs-server running on http");

  // Stop accepting, let in-flight requests finish (the shutdown timeout bounds this).
  return () =>
    new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
      httpServer.closeIdleConnections();
    });
}

// Shutdown: stop taking requests, stop the embedding worker, close the DB pool, exit.
// Registered before startup indexing, so Ctrl+C during a long first index is clean too.
let stopAccepting: () => Promise<void> = async () => {};
const shutdown = createShutdown({
  steps: [
    { name: "transport", run: () => stopAccepting() },
    { name: "embedding worker", run: () => embeddingProvider.close() },
    { name: "db pool", run: () => pool.end() },
    { name: "logger", run: () => new Promise<void>((done) => logger.flush(() => done())) },
  ],
  log: logger,
});
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
// A stdio server's normal end is the client closing stdin; the transport doesn't watch
// for that, and the open pool would keep the process alive until the client kills it.
// Not for HTTP: in a container stdin is closed from the start.
if (config.transport === "stdio") {
  process.stdin.once("end", () => void shutdown("stdin closed"));
}

try {
  if (config.migrateOnStart) await runMigrations();
  await checkDb();
  // Index before accepting requests, so the first search sees every document.
  await indexAllDocuments();
  stopAccepting =
    config.transport === "stdio"
      ? await startStdio()
      : await startHttp(config.host, config.port, config.apiKey);
  warmUpEmbeddingModel();
} catch (err) {
  // A failure caused by shutting down mid-startup (pool closed under a query) is expected.
  if (!shutdown.started) {
    logger.fatal({ err }, "startup failed");
    await shutdown("startup failed", 1);
  }
}
