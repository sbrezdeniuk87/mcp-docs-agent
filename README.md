# docs-server: MCP server with RAG over Postgres + pgvector

[![CI](https://github.com/sbrezdeniuk87/mcp-docs-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/sbrezdeniuk87/mcp-docs-agent/actions/workflows/ci.yml)

A TypeScript [MCP](https://modelcontextprotocol.io) server that stores documents in Postgres,
indexes them with local embeddings (pgvector) and exposes semantic search to an LLM. Comes with
its own MCP client, an interactive Claude chat with a tool-use agent loop, and a retrieval
eval suite that chose the chunking settings.

## Features

| MCP primitive | Name | What it does | Annotations |
|---|---|---|---|
| Tool | `search_docs` | Semantic search over document chunks (top-k with scores) | read-only |
| Tool | `read_doc_contents` | Full text of one document | read-only |
| Tool | `create_doc` | Create a document, then index it | write, never overwrites |
| Tool | `edit_document` | Replace exact text in a document, then re-index it | destructive |
| Resource | `docs://documents`, `docs://documents/{doc_id}` | Document list / one document | |
| Prompt | `format`, `summarize` | Reusable prompts for a document | |

**RAG pipeline:** document → chunker (paragraphs → sentences → chars, 400 chars, 50 overlap
starting at a sentence boundary) → local embeddings (`Xenova/all-MiniLM-L6-v2`, 384 dims, no API
calls) → `chunks` table with an HNSW cosine index (and a generated `tsvector` with a GIN index for
keyword search) → `search_docs` embeds the query and returns the nearest chunks.
Re-indexing a document replaces its chunks in one transaction, is safe to run concurrently, and
is skipped when nothing changed (see [Robustness](#robustness)). Embedding runs in a worker thread.

Search is configurable through `.env`, all measured in [`evals/README.md`](evals/README.md):

| Variable | Default | |
|---|---|---|
| `SEARCH_MODE` | `vector` | `vector`, `keyword` (Postgres full-text) or `hybrid` (both, Reciprocal Rank Fusion) |
| `SEARCH_RERANK` | off | `1`: re-order the top 20 chunks with a local cross-encoder (`ms-marco-MiniLM-L-6-v2`, ~50× latency) |

Existing database: apply `db/06-chunks-full-text.sql` and `db/07-documents-index-fingerprint.sql`, e.g.
`docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/07-documents-index-fingerprint.sql`
(the server refuses to start without the columns).

## Stack

Node.js, TypeScript (ESM), `@modelcontextprotocol/sdk`, `zod`, Postgres 17 + pgvector (Docker),
`pg`, `@huggingface/transformers`, `@anthropic-ai/sdk`, `vitest`.

## Quick start

```bash
cp .env.example .env        # fill in Postgres credentials, DATABASE_URL, ANTHROPIC_API_KEY
docker compose up -d        # Postgres + pgvector; schema and seed documents load on first start
npm install
npm run build
npm run chat                # interactive Claude chat that uses the server's tools
```

The first start downloads the embedding model and indexes all documents; later starts only
re-index documents that changed.

| Command | |
|---|---|
| `npm run dev` | Run the server with tsx |
| `npm run inspect` | MCP Inspector in the browser |
| `npm test` | Fast unit tests (fake embeddings, no DB) |
| `npm run test:model` | Tests with the real embedding model |
| `npm run test:db` | Integration tests against a real Postgres (separate `<db>_test` database, created automatically) |
| `npm run bench:indexing -- --provider local\|worker` | Event-loop blocking during re-indexing |
| `npm run lint` / `npm run lint:fix` | Lint with oxlint |
| `npm run format` / `npm run format:check` | Format / check formatting with Prettier |
| `npm run typecheck` | `tsc` without emitting, including tests |
| `npm run smoke` | Calls every MCP primitive once; cleans up the document it creates |
| `npm run eval:retrieval` | Retrieval evals (see below) |
| `npm run eval:answers` | Answer-quality evals: agent + graders + LLM judge (see below) |
| `npm run eval:compare -- <a> <b>` | Which questions changed rank between two retrieval runs (+ sign test) |

## Human-in-the-loop and audit log

Every agent decision that touches data is approved by a human and recorded.

**Approval (client side).** Each tool declares standard MCP
[annotations](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
(`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on the server. The chat
reads them from `listTools()` and asks before any tool that is not explicitly read-only; a tool
without annotations needs approval too (fail closed: annotations are hints from a server the
client may not trust).

```
You: Create a document hitl-check.md with the content "hello"
  → create_doc({"doc_id":"hitl-check.md","content":"hello"})

  ⚠ create_doc wants to change data:
    { "doc_id": "hitl-check.md", "content": "hello" }
  Approve? (y/n) n
  ✗ denied

Claude: I didn't create hitl-check.md. The create request was denied, so no document was written.
```

A denied call never reaches the server; the model gets an error `tool_result` saying the user
declined, so it explains instead of retrying. `runAgent` takes the approver as an injected
`approve()` function; evals pass none and run every call as `auto`.

**Audit log (server side).** Every tool handler is wrapped, so calls from any client (this chat,
Claude Desktop, MCP Inspector) land in `agent_audit_log`: session, tool, input, result summary,
error flag, approval status (reported by the client in the request's `_meta`, `unknown` if it
didn't say) and duration. Inputs and results are masked first: e-mails, API keys (`sk-…`, AWS,
GitHub), JWTs, bearer tokens, passwords in connection strings and values under keys like
`password` / `apiKey` / `token`; long strings are truncated.

```sql
-- What did the agent change today, and who approved it?
SELECT created_at, tool_name, input->>'doc_id' AS doc, approval_status, is_error, duration_ms
FROM agent_audit_log
WHERE tool_name NOT IN ('search_docs', 'read_doc_contents')
  AND created_at > now() - interval '1 day'
ORDER BY created_at DESC;
```

Existing database: apply the table without wiping data (the server refuses to start without it):

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/04-audit-log.sql
```

Known limits: the approval status is client-reported (the server can't verify a human said yes);
denied calls are visible in the chat, not in the server log; calls rejected by input validation
before the handler runs are not logged; masking is regex based, best effort.

## Observability: logs and traces

One user question can be followed end to end by a single **trace id**:

```
chat / eval ──runAgent──► Langfuse trace  (agent span → generations + tool spans, tokens, latency)
      │
      └─ tools/call with _meta { "docs-agent/trace": { traceId, toolCallId } }
             ▼
        docs-server ──► JSON log lines with traceId / toolCallId   (logs/docs-server.log)
                    └─► agent_audit_log.trace_id / tool_call_id
```

**Logs.** The server logs with [pino](https://getpino.io) as JSON, to stderr or `LOG_FILE`, never
stdout (stdout carries the MCP protocol). Level via `LOG_LEVEL`; `LOG_PRETTY=1` for readable
output in development. The server wraps every tool call in an `AsyncLocalStorage` context, so
every line logged during the call (the tool itself, re-indexing, audit failures) carries
`traceId`, `toolCallId` and `tool` without passing a logger around. The chat and the evals
start the server with `LOG_FILE=logs/docs-server.log`, so its logs don't mix with the chat:

```bash
grep ce2af85a47e28130c4f367f8cf1592eb logs/docs-server.log
{"level":30,"time":"…","service":"docs-server","traceId":"ce2af85a47e28130c4f367f8cf1592eb",
 "toolCallId":"toolu_01GVCZGuX7cBpzmwYuYzugmM","tool":"search_docs","isError":false,
 "approval":"not_required","durationMs":49,"msg":"tool call"}
```

**Traces.** With `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` in `.env` (cloud free tier or
self-hosted), every agent run is one [Langfuse](https://langfuse.com) trace: an `agent` span
with the question and answer, a `generation` per model call (model, messages, token usage,
stop reason) and a `tool` span per tool call (input, output, approval; `ERROR` for failed
calls, `WARNING` for denied ones). Chat questions share a session per chat; the chat prints
the trace id after every answer. Without keys a noop tracer still generates trace ids for the
logs. `runAgent` only knows an `AgentTracer` interface; Langfuse is chosen in the composition
roots (`src/tracing/init.ts`).

**Eval runs.** Each eval question is a trace in the session `eval-<label>-<timestamp>`, tagged
with the run label and the dataset tags; its `traceId` is saved in the results file. After
grading, the judge and code grades are attached to the trace as Langfuse scores
(`faithfulness`, `correctness`, `refused`, `called_search`, `cited_expected_docs`, `completed`)
with deterministic ids, so re-grading updates them. In Langfuse you can filter e.g.
`faithfulness < 4` and open exactly what the agent did.

Existing database: add the trace columns to the audit log (the server refuses to start without
them):

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < db/05-audit-log-trace-ids.sql
```

## Robustness

**Concurrent re-indexing.** Embedding is slow and runs outside any transaction, so two re-indexes
of one document can overlap (two quick edits, or an edit during startup indexing). Both failure
modes were reproduced with integration tests against the old code before fixing:

- *lost update*: a re-index that read the old content but finished last overwrote the chunks of
  the newer content, so search served text that was no longer in the document;
- *conflict*: two `DELETE` + `INSERT` transactions collided on `UNIQUE (document_id, chunk_index)`
  (`duplicate key value violates unique constraint`).

`replaceChunks` now locks the document row (`SELECT ... FOR UPDATE`), checks the content is still
the one that was embedded, and only then swaps the chunks; otherwise it writes nothing and reports
`superseded` (the newer re-index owns the document). Embedding stays *outside* the lock (optimistic
check at write time), so the lock is held only for one `DELETE` + one batched `INSERT`
(`unnest`, instead of one round trip per chunk). The alternative, locking first and embedding
inside the transaction, would block edits of the document for the whole model run.

**Incremental indexing.** `documents.index_fingerprint` = sha256 of the content *and* the index
config (embedding model, dimensions, chunk options), written in the same transaction as the chunks.
On startup, documents with a matching fingerprint are skipped. Hashing the config too means changing
the model or chunk size re-indexes everything automatically (also after a retrieval eval that
re-indexed with other `--max-chars`).

**Embedding in a worker thread.** `WorkerEmbeddingProvider` runs the model in `worker_threads`;
the main thread only posts texts and gets vectors back. A crashed worker rejects the calls in flight
and is restarted on the next call; an idle worker doesn't keep the process alive. `npm run
bench:indexing` re-indexes all 11 documents (44 chunks) while measuring event-loop delay and the
latency of a DB query due every 20 ms (stand-in for a request arriving during indexing):

| per full re-index | in-thread (before) | worker (after) |
|---|---|---|
| Duration | ~1.0–1.1 s | ~1.0–1.1 s (unchanged) |
| Longest event-loop block | 150–210 ms | 25–31 ms |
| Worst query latency | 140–200 ms | 20–30 ms |
| Model load: longest block | ~335 ms | ~30 ms |

The remaining ~25 ms is the main thread's own work plus Windows timer granularity (~15 ms).
Indexing is not faster: the gain is responsiveness, not throughput. The opt-in cross-encoder
re-ranker still runs on the main thread.

**Graceful shutdown.** On `SIGINT`, `SIGTERM` or stdin closing (the normal end of a stdio server:
the client closes the pipe), the server closes the MCP server, terminates the worker, ends the DB
pool and flushes logs, in that order; guarded against double calls, failing steps are logged and
the rest still run, and a 5 s timeout forces `exit(1)`. Before, the open pool kept the process
alive after stdin closed, and the SDK client killed it after its 2 s grace period. Startup errors
are logged as `fatal` and exit with code 1.

| measured with our MCP client, 3 runs | `main` | this branch |
|---|---|---|
| Startup (spawn → connected), unchanged documents | ~2.0 s | ~0.8 s |
| `client.close()` | ~2.08 s | ~65 ms |
| First search 1 s after connect | ~20 ms | ~25 ms |
| First search immediately after connect | ~20 ms | ~0.7 s |

The last row is the trade-off of skipping unchanged documents: the model is no longer loaded by
startup indexing. It is warmed up in the background right after connecting (in the worker, so it
blocks nothing), and a search that arrives earlier waits for that load. Time to the first answer
is still shorter than before (0.8 + 0.7 s vs 2.0 s). Retrieval is unchanged: MRR 0.925 (36 q).

**Integration tests.** `npm run test:db` runs repository, indexer and concurrency tests against a
real Postgres + pgvector, on a separate database (`TEST_DATABASE_URL`, default `DATABASE_URL` with
`_test` appended; refusing the dev database itself). Setup creates it and applies the schema scripts
(no seeds). In CI the same tests run in a second job with a `pgvector/pgvector:pg17` service
container. Race tests are deterministic: a gated fake embedding provider pauses one re-index between
reading the content and writing the chunks.

## Deployment: HTTP transport and Docker

The server speaks stdio (default: a local client spawns it) or **Streamable HTTP**
(`MCP_TRANSPORT=http` or `--http`), one code path for both: `createDocsServer()` builds the MCP
surface over shared services (model worker, DB pool, indexer) created once per process.

**HTTP design choices**

- **Stateless:** every `POST /mcp` gets a fresh `McpServer` + transport; nothing is kept between
  requests, so any instance behind a load balancer can serve any request (no sticky sessions, no
  session store). Cost: no server-to-client stream (`GET`/`DELETE /mcp` are 405) and no MCP session
  id: audit rows of one process share its fallback session id; trace ids still link a call to its
  agent run.
- **JSON responses, not SSE:** our tools don't stream progress, and plain JSON survives proxies that
  buffer streams.
- **Auth:** `Authorization: Bearer <MCP_API_KEY>`, compared in constant time; checked *before* the
  body is read. Fail closed: HTTP mode refuses to start without a key of at least 32 characters.
  A shared static key is the minimum: no per-user identity, no rotation without a restart (OAuth,
  as the MCP spec describes for remote servers, is the production step).
- **Limits and timeouts:** 1 MiB body limit (413), `keepAliveTimeout` 65 s (longer than a load
  balancer's 60 s idle timeout, otherwise Node closes connections the balancer reuses → 502s).
- `GET /healthz` (no auth): 200 when the DB answers, 503 otherwise or while shutting down.

**Docker image** (`Dockerfile`, multi-stage): build stage compiles TypeScript; prod-deps stage
installs production dependencies only, drops onnxruntime's macOS/Windows binaries (~220 MB) and
downloads the embedding model *into the image* (no ~90 MB download per cold start, no outbound
access to Hugging Face needed); runtime stage runs as the unprivileged `node` user with read-only
app files, a `HEALTHCHECK`, and `node` as PID 1 (the server handles SIGTERM itself).
Debian slim, not Alpine: onnxruntime-node ships glibc binaries only.

```bash
echo "MCP_API_KEY=$(openssl rand -hex 32)" >> .env
docker compose --profile app up -d --build      # Postgres + server on 127.0.0.1:3000
curl localhost:3000/healthz
MCP_SERVER_URL=http://localhost:3000/mcp npm run chat   # our chat against the container
```

Managed Postgres doesn't run Docker init scripts: `DB_MIGRATE=1` applies the idempotent
`db/*.sql` at startup under a Postgres advisory lock (instances starting together don't race on
`CREATE ... IF NOT EXISTS`), or once by hand: `npm run db:migrate -- --seed`.

**CI** (`docker` job, after the tests): builds the image, runs `scripts/docker-smoke.sh` against a
Postgres service container (empty DB + `DB_MIGRATE=1` → `/healthz` → 401 without key → MCP
`initialize` + `tools/list` → `docker stop` must log a graceful shutdown), and on `main` pushes
`ghcr.io/<owner>/<repo>:latest` and `:sha-…`.

**Known limits:** the opt-in re-ranker model is not baked into the image (it would be downloaded
at runtime into a read-only directory, so `SEARCH_RERANK=1` doesn't work in the container);
no rate limiting; `onnxruntime-web` (~140 MB, a transformers.js dependency) stays in the image.

## Connect to Claude Code / Claude Desktop

The server reads `DATABASE_URL` from the environment (or from `.env` in the working directory,
which a desktop client usually does not start in), so pass it explicitly:

```bash
claude mcp add docs-server --env DATABASE_URL=postgres://... -- node /FULL/PATH/dist/index.js
```

```json
{
  "mcpServers": {
    "docs-server": {
      "command": "node",
      "args": ["/FULL/PATH/dist/index.js"],
      "env": { "DATABASE_URL": "postgres://..." }
    }
  }
}
```

Over HTTP (the Docker container or a deployed server), Claude Code connects directly:

```bash
claude mcp add --transport http docs-server http://localhost:3000/mcp \
  --header "Authorization: Bearer $MCP_API_KEY"
```

Claude Desktop's remote connectors expect OAuth, not a static key; the
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge runs locally over stdio and
adds the header:

```json
{
  "mcpServers": {
    "docs-server": {
      "command": "npx",
      "args": ["mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization: Bearer ${MCP_API_KEY}"],
      "env": { "MCP_API_KEY": "..." }
    }
  }
}
```

## Evaluation

Retrieval quality is measured, not guessed: 36 questions over 11 documents (paraphrases,
details inside long documents, confusable documents, exact terms, multi-document and no-answer
questions), with hit@k, recall@k and MRR at the document level, and a held-out split: settings
are chosen on one half and reported on the other.

| Chunk size / overlap (sentence boundary) | tune MRR | **held-out test: hit@1 / MRR** |
|---|---|---|
| 250 / 30 | 0.902 | 0.750 / 0.846 |
| **400 / 50 (default)** | **0.931** | **0.875 / 0.919** |
| 800 / 100 | 0.873 | 0.625 / 0.794 |
| 1200 / 150 | 0.902 | 0.688 / 0.804 |

| Search (400 / 50, held-out test) | hit@1 | MRR | latency |
|---|---|---|---|
| **vector (default)** | **0.875** | **0.919** | 9 ms |
| hybrid: Postgres full-text + vector, RRF | 0.688 | 0.804 | 10 ms |
| vector + cross-encoder re-ranker | 0.813 | 0.874 | 467 ms |

- **Chunk size:** quality peaks around 400 characters: bigger chunks mix topics and dilute the
  embedding, smaller ones make competing documents win. Confirmed on the held-out half.
- **Hybrid search and re-ranking don't pay off on this corpus.** Both win exactly where vector
  search is weak (exact terms like "HTTP 401" or "#releases": 5/5 vs 4/5 at rank 1) and lose more
  on paraphrased questions, which dominate here. Both are implemented and one env var away
  (`SEARCH_MODE=hybrid`, `SEARCH_RERANK=1`) for corpora full of codes and names.
- **No relevance threshold:** top-1 cosine scores of correct answers and of wrong / no-answer
  results overlap at every chunk size (a near-miss question scores 0.50, above the mean correct
  answer). Deciding "the documents don't answer this" is left to the LLM; the answer-quality
  evals below check that it does.
- **Caveats:** a small dataset (one test question ≈ 0.03–0.06 MRR; differences come with a sign
  test, and most are not significant) written by the author of the documents.

**Answer quality (end to end).** The same agent loop as the chat answers every question; code-based
graders check tool use and citations, and an LLM judge (Claude Opus 5.5, spot-checked against draft hand labels)
scores faithfulness to the retrieved text, correctness against expected facts, and refusal on
questions the documents can't answer. Two runs per config, Haiku 5.5 as the agent:

| | no system prompt | with system prompt (default) |
|---|---|---|
| faithfulness (1–5) | 4.61 / 4.29 | **4.93 / 4.93** |
| answer cites the source document | 11% / 36% | **100% / 100%** |
| refuses when docs have no answer | 3/3 / 2/3 | **3/3 / 3/3** |
| correctness (1–5) | 4.93 / 4.75 | 5.00 / 4.96 |

Without a system prompt Haiku pads answers with unsupported general knowledge and once skipped
search entirely; the prompt ("search first, answer only from the documents, cite ids, say when
they don't answer") removes that for ~$0.002 more per 31-question run (measured before the
`exact-term` questions were added).

Details, per-tag results and all caveats: [`evals/README.md`](evals/README.md).

```bash
npm run eval:retrieval                                   # retrieval, current index
npm run eval:retrieval -- --max-chars 400 --overlap 50   # re-index with these chunks, then eval
npm run eval:answers -- --system                         # answer quality (agent + judge, ~$0.45)
```

## Hand-rolled agent loop vs Vercel AI SDK

The same agent is implemented twice: `src/agent.ts` (own loop on `@anthropic-ai/sdk`) and
`src/frameworks/ai-sdk/agent.ts` (`generateText` from the [AI SDK](https://ai-sdk.dev) v7). Both
return the same result shape, so the same answer evals grade both:

```bash
npm run chat:ai-sdk                                   # REPL on the AI SDK agent
npm run eval:answers -- --system --impl ai-sdk        # answer evals on it
```

**Answer quality: the same** (36 questions, Haiku 5.5, system prompt, Opus 5.5 judge):
correctness 4.88 vs 4.91, faithfulness 4.94 vs 4.88, refusals 3/3 for both, same tokens, cost
and time. Differences are single questions, within run-to-run noise
([Experiment 8](evals/README.md)). The framework changes the code, not the answers.

| | hand-rolled (`src/agent.ts`) | Vercel AI SDK |
|---|---|---|
| Code (non-comment lines) | loop 199 + tracer interface/Langfuse 131 | 172 (of which the loop itself ≈ 30) |
| Tool loop, stop condition | own `for` loop, `stop_reason` | `stopWhen: stepCountIs(n)` |
| Human-in-the-loop | `approve()` before `callTool` | `toolApproval` hook (also a pausing `user-approval` mode for UIs) |
| Tool errors to the model | `is_error` tool_result | thrown error → `is_error` tool_result |
| MCP | own `MCPClient` | `@ai-sdk/mcp` exists, **but can't send `_meta`** → our `MCPClient` behind `dynamicTool` |
| Tracing | own `AgentTracer` interface, hand-written Langfuse spans | built-in OpenTelemetry (`@ai-sdk/otel`), GenAI semantic conventions |
| Streaming / UI | write it yourself | `streamText`, `useChat`, UI message streams |
| Provider switch | Anthropic only | one line (`@ai-sdk/openai`, …) |
| Anthropic-only features | everything, immediately | through `providerOptions`, after the provider supports them |
| Dependencies | `@anthropic-ai/sdk` | `ai`, `@ai-sdk/anthropic`, `@ai-sdk/otel` (~20 MB) |

**What decided the details:**

- **The adapter is most of the code.** The loop is ~30 lines of `generateText` options; the rest
  maps between the AI SDK and our contract: MCP tools → `dynamicTool` + `jsonSchema`, steps →
  `toolCalls` records, `finishReason` → Anthropic stop reasons for the graders, denied calls.
  A greenfield project without these contracts would be much shorter.
- **`@ai-sdk/mcp` is not used.** Its `tools()` is one line, but its `callTool` has no `_meta`,
  and the server's audit log and log correlation depend on it (approval status, trace id, the
  model's `tool_use` id). With it every audit row would say approval `unknown` and lose the trace.
  Tools are executed through our `MCPClient` instead; verified: audit rows carry the same trace
  id the eval saved and the real `toolu_…` id.
- **One trace id everywhere.** The AI SDK creates its spans inside `generateText`, so the agent
  wraps the run in its own root span first: its id is returned, sent to the server and is the
  Langfuse trace (AI SDK spans `invoke_agent` → `step` → `chat` / `execute_tool` nest under it).
  Trace name, session and tags come from Langfuse's `propagateAttributes`, shared with the
  hand-rolled tracer.
- **Same HITL semantics.** `toolApproval` runs before each call; the terminal prompt is shared
  (`src/terminal-approver.ts`); a denied call returns the same "don't retry" message.

**When which:** the AI SDK pays off for a web product (streaming UI, `useChat`, several
providers, standard OpenTelemetry). The hand-rolled loop is ~200 lines, has no abstraction
between the code and the Messages API (new Anthropic features on day one, every request byte
visible), and is what this project's evals and audit log were built on, so it stays the default.

## Project structure

```
src/index.ts          MCP server, composition root (tools, resources, prompts)
src/client.ts         MCP client
src/agent.ts          tool-use agent loop (runAgent), shared by chat and evals
src/chat.ts           REPL chat, asks before non-read-only tools
src/frameworks/ai-sdk/  the same agent and chat on the Vercel AI SDK (Stage 9)
src/tool-policy.ts    needsApproval (from MCP annotations), approval status in _meta
src/tool-audit.ts     wraps tool handlers: audit entry for every call
src/audit-log.ts      audit log repository (SQL)
src/searcher.ts       search modes (vector / keyword / hybrid) + optional re-rank stage
src/ranking.ts        pure: OR tsquery, Reciprocal Rank Fusion, re-rank ordering
src/reranker.ts, src/local-reranker.ts   Reranker interface + local cross-encoder
src/redact.ts         masks secrets/PII before logging
src/logger.ts         pino logger (stderr or LOG_FILE, never stdout)
src/request-context.ts  AsyncLocalStorage: trace ids on every log line of a tool call
src/trace-context.ts  trace ids in the tool call's _meta
src/tracing/          AgentTracer interface + noop, Langfuse implementation, initTracing
src/prompts/system.ts agent system prompt (chosen by answer evals)
src/documents.ts      documents repository (SQL)
src/chunks.ts         chunks repository: replaceChunks, searchChunks (SQL)
src/chunker.ts        text chunking with overlap
src/embeddings.ts     EmbeddingProvider interface
src/local-embedding-provider.ts   transformers.js implementation
src/worker-embedding-provider.ts, src/embedding-worker.ts   the same model in a worker thread
src/indexer.ts, src/searcher.ts   indexing (fingerprint, skip unchanged) and search, dependencies injected
src/index-config.ts   the server's chunk options
src/shutdown.ts       ordered, guarded shutdown with a timeout
src/bench/            indexing benchmark (event-loop delay)
src/evals/            eval runners, metrics, code graders, LLM judge
src/test/             vitest tests, fake embedding provider, smoke client
src/test/db/          integration tests against a real Postgres (npm run test:db)
db/                   schema and seed SQL (run on a fresh Docker volume)
evals/                eval datasets and results write-up
```

Schema or seed changes need a fresh volume: `docker compose down -v && docker compose up -d`.
