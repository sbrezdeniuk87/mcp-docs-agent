# docs-server: MCP server with RAG over Postgres + pgvector

[![CI](https://github.com/sbrezdeniuk87/mcp-docs-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/sbrezdeniuk87/mcp-docs-agent/actions/workflows/ci.yml)

A TypeScript [MCP](https://modelcontextprotocol.io) server that stores documents in Postgres,
indexes them with local embeddings (pgvector) and exposes semantic search to an LLM. Comes with
its own MCP client, an interactive Claude chat with a tool-use agent loop, and a retrieval
eval suite that chose the chunking settings.

## Features

| MCP primitive | Name | What it does |
|---|---|---|
| Tool | `search_docs` | Semantic search over document chunks (top-k with scores) |
| Tool | `read_doc_contents` | Full text of one document |
| Tool | `create_doc` | Create a document, then index it |
| Tool | `edit_document` | Replace exact text in a document, then re-index it |
| Resource | `docs://documents`, `docs://documents/{doc_id}` | Document list / one document |
| Prompt | `format`, `summarize` | Reusable prompts for a document |

**RAG pipeline:** document → chunker (paragraphs → sentences → chars, 400 chars, 50 overlap) →
local embeddings (`Xenova/all-MiniLM-L6-v2`, 384 dims, no API calls) → `chunks` table with an
HNSW cosine index → `search_docs` embeds the query and returns the nearest chunks.
Re-indexing a document replaces its chunks in one transaction.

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

The first start downloads the embedding model and indexes all documents.

| Command | |
|---|---|
| `npm run dev` | Run the server with tsx |
| `npm run inspect` | MCP Inspector in the browser |
| `npm test` | Fast unit tests (fake embeddings, no DB) |
| `npm run test:model` | Tests with the real embedding model |
| `npm run lint` / `npm run lint:fix` | Lint with oxlint |
| `npm run format` / `npm run format:check` | Format / check formatting with Prettier |
| `npm run typecheck` | `tsc` without emitting, including tests |
| `npm run smoke` | Calls every MCP primitive once; cleans up the document it creates |
| `npm run eval:retrieval` | Retrieval evals (see below) |
| `npm run eval:answers` | Answer-quality evals: agent + graders + LLM judge (see below) |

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

## Evaluation

Retrieval quality is measured, not guessed: 31 questions over 11 documents (paraphrases,
details inside long documents, confusable documents, multi-document and no-answer questions),
with hit@k, recall@k and MRR at the document level.

| Chunk size / overlap | hit@1 | MRR |
|---|---|---|
| 250 / 30 | 0.821 | 0.896 |
| **400 / 50 (default)** | **0.857** | **0.923** |
| 800 / 100 | 0.714 | 0.840 |
| 1200 / 150 | 0.750 | 0.852 |

- **Chunk size:** quality peaks around 400 characters: bigger chunks mix topics and dilute the
  embedding, smaller ones make competing documents win.
- **No relevance threshold:** top-1 cosine scores of correct answers and of wrong / no-answer
  results overlap at every chunk size (a near-miss question scores 0.50, above the mean correct
  answer). Deciding "the documents don't answer this" is left to the LLM; the answer-quality
  evals below check that it does.
- **Caveats:** a small dataset (one question ≈ 0.02–0.04 MRR) and settings tuned on the same set
  they are reported on, so 400 vs 250 may be noise; the trend is the finding.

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
they don't answer") removes that for ~$0.002 more per 31-question run.

Details, per-tag results and all caveats: [`evals/README.md`](evals/README.md).

```bash
npm run eval:retrieval                                   # retrieval, current index
npm run eval:retrieval -- --max-chars 400 --overlap 50   # re-index with these chunks, then eval
npm run eval:answers -- --system                         # answer quality (agent + judge, ~$0.45)
```

## Project structure

```
src/index.ts          MCP server, composition root (tools, resources, prompts)
src/client.ts         MCP client
src/agent.ts          tool-use agent loop (runAgent), shared by chat and evals
src/chat.ts           REPL chat
src/prompts/system.ts agent system prompt (chosen by answer evals)
src/documents.ts      documents repository (SQL)
src/chunks.ts         chunks repository: replaceChunks, searchChunks (SQL)
src/chunker.ts        text chunking with overlap
src/embeddings.ts     EmbeddingProvider interface
src/local-embedding-provider.ts   transformers.js implementation
src/indexer.ts, src/searcher.ts   indexing and search, dependencies injected
src/evals/            eval runners, metrics, code graders, LLM judge
src/test/             vitest tests, fake embedding provider, smoke client
db/                   schema and seed SQL (run on a fresh Docker volume)
evals/                eval datasets and results write-up
```

Schema or seed changes need a fresh volume: `docker compose down -v && docker compose up -d`.
