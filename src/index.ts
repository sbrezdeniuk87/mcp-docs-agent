import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { checkDb } from "./db.js";
import { getDocument, listDocumentIds, createDocument, updateDocument } from "./documents.js";
import { createIndexer } from "./indexer.js";
import { LocalEmbeddingProvider } from "./local-embedding-provider.js";

// Composition root: the only place that knows which embedding model is used.
// all-MiniLM-L6-v2 truncates input at 256 tokens (~1000 chars of English),
// so chunks stay well below that.
const indexer = createIndexer({
  provider: new LocalEmbeddingProvider(),
  chunkOptions: { maxChars: 800, overlap: 100 },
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
    console.error(`Failed to index ${docId}:`, err);
    return " (warning: search index was not updated, search results for it may be stale)";
  }
}

async function indexAllDocuments(): Promise<void> {
  const ids = await listDocumentIds();
  console.error(`Indexing ${ids.length} documents...`);
  for (const id of ids) {
    const count = await indexer.indexDocument(id);
    console.error(`  ${id}: ${count} chunks`);
  }
}

const server = new McpServer({ name: "docs-server", version: "0.1.0" });

server.registerTool(
  "read_doc_contents",
  {
    title: "Read document",
    description: "Read the contents of a document by its id",
    inputSchema: { doc_id: z.string().describe("Document id, e.g. plan.md") },
  },
  async ({ doc_id }) => {
    const content = await getDocument(doc_id);
    if (content === null) {
      return { content: [{ type: "text", text: `Document ${doc_id} not found` }], isError: true };
    }
    return { content: [{ type: "text", text: content }] };
  },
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
  },
  async ({ doc_id, oldStr, newStr }) => {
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
  },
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
  },
  async ({ doc_id, content }) => {
    const isCreated = await createDocument(doc_id, content);

    if (!isCreated) {
      return { content: [{ type: "text", text: `Document ${doc_id} already exists` }], isError: true };
    }

    const note = await reindexAfterWrite(doc_id);
    return { content: [{ type: "text", text: `Created ${doc_id}${note}` }] };
  }
);

server.registerResource(
  "doc-list",
  "docs://documents",
  { title: "All documents", description: "List of document ids", mimeType: "application/json" },
  async (uri) => {
    const ids = await listDocumentIds();

    return {contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(ids) }]}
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

const transport = new StdioServerTransport();
await checkDb();
// Index before accepting requests, so the first search sees every document.
await indexAllDocuments();
await server.connect(transport);
// await pool.end();
console.error("docs-server running on stdio");
