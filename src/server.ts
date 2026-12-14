import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { ChunkMatch } from "./chunks.js";
import { createDocument, getDocument, listDocumentIds, updateDocument } from "./documents.js";
import type { Searcher } from "./searcher.js";
import type { ToolAuditor } from "./tool-audit.js";

export interface DocsServerDeps {
  searcher: Searcher;
  /** Wraps every tool handler: audit entry + request context (see tool-audit.ts). */
  audited: ToolAuditor;
  /** Re-indexes a written document; returns a note for the agent ("" when fine). */
  reindexAfterWrite: (docId: string) => Promise<string>;
}

function formatMatches(matches: ChunkMatch[]): string {
  return matches
    .map(
      (m, i) =>
        `[${i + 1}] ${m.documentId} (chunk ${m.chunkIndex}, score ${m.score.toFixed(2)})\n${m.content}`,
    )
    .join("\n\n---\n\n");
}

/**
 * The MCP surface (tools, resources, prompts) over shared services. Cheap to create:
 * stdio makes one per process, stateless HTTP one per request; the expensive parts
 * (model, DB pool, indexer) are created once in the composition root and passed in.
 */
export function createDocsServer({
  searcher,
  audited,
  reindexAfterWrite,
}: DocsServerDeps): McpServer {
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
          return {
            content: [{ type: "text", text: `Document ${doc_id} not found` }],
            isError: true,
          };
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

      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text: content ?? "Not found" }],
      };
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
            text: `Read document "${doc_id}" with the read_doc_contents tool, rewrite it in clean Markdown, then save it with edit_document.`,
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

  return server;
}
