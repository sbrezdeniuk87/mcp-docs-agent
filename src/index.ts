import { randomUUID } from "node:crypto";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { checkDb, pool } from "./db.js";
import { getDocument, listDocumentIds, createDocument, updateDocument } from "./documents.js";
import type { ChunkMatch } from "./chunks.js";
import { createIndexer } from "./indexer.js";
import { SERVER_CHUNK_OPTIONS } from "./index-config.js";
import { WorkerEmbeddingProvider } from "./worker-embedding-provider.js";
import { createShutdown } from "./shutdown.js";
import { createSearcher, isSearchMode, SEARCH_MODES } from "./searcher.js";
import { LocalCrossEncoderReranker } from "./local-reranker.js";
import { insertAuditEntry } from "./audit-log.js";
import { createToolAuditor } from "./tool-audit.js";
import { logger } from "./logger.js";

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

function formatMatches(matches: ChunkMatch[]): string {
  return matches
    .map(
      (m, i) =>
        `[${i + 1}] ${m.documentId} (chunk ${m.chunkIndex}, score ${m.score.toFixed(2)})\n${m.content}`,
    )
    .join("\n\n---\n\n");
}

const server = new McpServer({ name: "docs-server", version: "0.1.0" });

server.registerTool(
  "search_docs",
  {
    title: "Search documents",
    description:
      "Semantic search over all documents: finds passages by meaning, not exact words. " +
      "Use it when you don't know which document contains the answer. " +
      "The documents are in English and the search model only understands English, " +
      "so always write the query in English, translating the user's question if needed. " +
      "Returns the most relevant passages with their document id and a relevance score " +
      "(higher is more relevant); use read_doc_contents to read a whole document.",
    inputSchema: {
      query: z.string().min(1).describe("What to look for, in natural language, in English"),
      k: z.number().int().min(1).max(20).default(5).describe("How many passages to return"),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  audited("search_docs", async ({ query, k }) => {
    const matches = await searcher.search(query, k);

    if (matches.length === 0) {
      return { content: [{ type: "text", text: "No indexed documents to search yet." }] };
    }

    return { content: [{ type: "text", text: formatMatches(matches) }] };
  }),
);

server.registerTool(
  "read_doc_contents",
  {
    title: "Read document",
    description: "Read the contents of a document by its id",
    inputSchema: { doc_id: z.string().describe("Document id, e.g. plan.md") },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  audited("read_doc_contents", async ({ doc_id }) => {
    const content = await getDocument(doc_id);
    if (content === null) {
      return { content: [{ type: "text", text: `Document ${doc_id} not found` }], isError: true };
    }
    return { content: [{ type: "text", text: content }] };
  }),
);

server.registerTool(
  "edit_document",
  {
    title: "Edit document",
    description: "Replace a string in a document with new text",
    inputSchema: {
      doc_id: z.string(),
      oldStr: z.string().min(1).describe("Exact text to replace"),
      newStr: z.string().describe("Replacement text"),
    },
    // Destructive: overwrites existing text. Not idempotent: if newStr contains oldStr,
    // a repeated call changes the document again.
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  audited("edit_document", async ({ doc_id, oldStr, newStr }) => {
    const result = await updateDocument(doc_id, oldStr, newStr);

    switch (result) {
      case "updated": {
        const note = await reindexAfterWrite(doc_id);
        return { content: [{ type: "text", text: `Updated ${doc_id}${note}` }] };
      }
      case "document_not_found":
        return { content: [{ type: "text", text: `Document ${doc_id} not found` }], isError: true };
      case "text_not_found":
        return {
          content: [
            {
              type: "text",
              text: `Text not found in ${doc_id}. Read the document with read_doc_contents and pass the exact text as oldStr.`,
            },
          ],
          isError: true,
        };
    }
  }),
);

server.registerTool(
  "create_doc",
  {
    title: "Create document",
    description: "Create a new document with the given id and content",
    inputSchema: {
      doc_id: z.string().describe("Id of the new document, e.g. todo.md"),
      content: z.string().describe("Initial content of the document"),
    },
    // Writes, but never overwrites (INSERT ... ON CONFLICT DO NOTHING): not destructive,
    // and a repeated call only returns "already exists".
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  audited("create_doc", async ({ doc_id, content }) => {
    const isCreated = await createDocument(doc_id, content);

    if (!isCreated) {
      return {
        content: [{ type: "text", text: `Document ${doc_id} already exists` }],
        isError: true,
      };
    }

    const note = await reindexAfterWrite(doc_id);
    return { content: [{ type: "text", text: `Created ${doc_id}${note}` }] };
  }),
);

server.registerResource(
  "doc-list",
  "docs://documents",
  { title: "All documents", description: "List of document ids", mimeType: "application/json" },
  async (uri) => {
    const ids = await listDocumentIds();

    return {
      contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(ids) }],
    };
  },
);

server.registerResource(
  "doc",
  new ResourceTemplate("docs://documents/{doc_id}", { list: undefined }),
  { title: "Document", description: "Contents of a single document", mimeType: "text/plain" },
  async (uri, { doc_id }) => {
    const content = await getDocument(String(doc_id));

    return { contents: [{ uri: uri.href, mimeType: "text/plain", text: content ?? "Not found" }] };
  },
);

server.registerPrompt(
  "format",
  {
    title: "Rewrite as Markdown",
    description: "Rewrite a document in clean Markdown",
    argsSchema: { doc_id: z.string() },
  },
  ({ doc_id }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `Read document "${doc_id}" with the read_doc tool, rewrite it in clean Markdown, then save it with edit_doc.`,
        },
      },
    ],
  }),
);

server.registerPrompt(
  "summarize",
  {
    title: "Summarize",
    description: "Summarize a document ",
    argsSchema: { doc_id: z.string() },
  },
  ({ doc_id }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `Read the document "${doc_id}" using the read_doc_contents tool.
                  Then write a concise summary:
                  - 3 – 5 bullet points with the key information
                  - one sentence with the main takeaway
                  Do not modify the document. Respond only with the summary.`,
        },
      },
    ],
  }),
);

// Shutdown: stop taking requests, stop the embedding worker, close the DB pool, exit.
// Registered before startup indexing, so Ctrl+C during a long first index is clean too.
// A stdio server's normal end is the client closing stdin; the transport doesn't watch
// for that, and the open pool would keep the process alive until the client kills it.
const shutdown = createShutdown({
  steps: [
    { name: "mcp server", run: () => server.close() },
    { name: "embedding worker", run: () => embeddingProvider.close() },
    { name: "db pool", run: () => pool.end() },
    { name: "logger", run: () => new Promise<void>((done) => logger.flush(() => done())) },
  ],
  log: logger,
});
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.stdin.once("end", () => void shutdown("stdin closed"));

try {
  await checkDb();
  // Index before accepting requests, so the first search sees every document.
  await indexAllDocuments();
  await server.connect(new StdioServerTransport());
  logger.info("docs-server running on stdio");
  warmUpEmbeddingModel();
} catch (err) {
  // A failure caused by shutting down mid-startup (pool closed under a query) is expected.
  if (!shutdown.started) {
    logger.fatal({ err }, "startup failed");
    await shutdown("startup failed", 1);
  }
}
