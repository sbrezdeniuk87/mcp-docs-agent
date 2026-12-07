import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// "База даних" у пам'яті — така ж ідея, як у курсі Anthropic (документ-сервер)
const docs: Record<string, string> = {
  "plan.md": "Q1 plan: ship MCP server, write tests, deploy.",
  "report.pdf": "Quarterly report: revenue grew 12%.",
  "notes.txt": "Remember: tools = actions, resources = data, prompts = templates.",
};

const server = new McpServer({ name: "docs-server", version: "0.1.0" });

// ─────────────────────────────────────────────
// 1. TOOLS — дії, які модель викликає сама
// ─────────────────────────────────────────────
server.registerTool(
  "read_doc_contents",
  {
    title: "Read document",
    description: "Read the contents of a document by its id",
    inputSchema: { doc_id: z.string().describe("Document id, e.g. plan.md") },
  },
  async ({ doc_id }) => {
    const content = docs[doc_id];
    if (content === undefined) {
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
      oldStr: z.string().describe("Exact text to replace"),
      newStr: z.string().describe("Replacement text"),
    },
  },
  async ({ doc_id, oldStr, newStr }) => {
    const content = docs[doc_id];
    if (content === undefined) {
      return { content: [{ type: "text", text: `Document ${doc_id} not found` }], isError: true };
    }
    docs[doc_id] = content.replace(oldStr, newStr);
    return { content: [{ type: "text", text: `Updated ${doc_id}` }] };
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
  async ({doc_id, content}) => {

    if (Object.hasOwn(docs, doc_id)) {
      return { content: [{ type: "text", text: `Document ${doc_id} already exists` }], isError: true };
    }

    docs[doc_id] = content;

    return { content: [{ type: "text", text: `Created ${doc_id}` }] };
  }
);

// ─────────────────────────────────────────────
// 2. RESOURCES — дані, які додаток (клієнт) читає сам
// ─────────────────────────────────────────────
// Статичний resource: фіксований URI
server.registerResource(
  "doc-list",
  "docs://documents",
  { title: "All documents", description: "List of document ids", mimeType: "application/json" },
  async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(Object.keys(docs)) }],
  }),
);

// Шаблонний resource: URI з параметром
server.registerResource(
  "doc",
  new ResourceTemplate("docs://documents/{doc_id}", { list: undefined }),
  { title: "Document", description: "Contents of a single document", mimeType: "text/plain" },
  async (uri, { doc_id }) => ({
    contents: [{ uri: uri.href, mimeType: "text/plain", text: docs[String(doc_id)] ?? "Not found" }],
  }),
);

// ─────────────────────────────────────────────
// 3. PROMPTS — готові шаблони, які обирає користувач
// ─────────────────────────────────────────────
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

// ─────────────────────────────────────────────
// Транспорт: stdio (клієнт запускає сервер як дочірній процес)
// ВАЖЛИВО: у stdio-сервері НЕ пиши console.log — stdout зайнятий протоколом.
// Для логів використовуй console.error.
// ─────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
console.error("docs-server running on stdio");
