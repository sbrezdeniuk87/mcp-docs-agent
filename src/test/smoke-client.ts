// Smoke test: calls every MCP primitive once through our own client.
// Standalone script (not the server): console.log and pool.end() are fine here.
//
// It creates a document, so it must clean up after itself: otherwise the document
// stays in the DB, gets indexed, and shows up in search results and retrieval evals.
import { MCPClient } from "../client.js";
import { pool } from "../db.js";
import { deleteDocument } from "../documents.js";

// Unique id: a crashed earlier run can't make create_doc fail with "already exists",
// and the smoke document can never collide with a real one.
const docId = `smoke-test-${Date.now()}.md`;

// Always the local build: the cleanup below deletes from the local database.
const client = MCPClient.stdio("node", ["dist/index.js"]);

try {
  await client.connect();

  const created = await client.callTool("create_doc", { doc_id: docId, content: "Hello MCP" });
  console.log("create_doc:", created.content);

  const read = await client.callTool("read_doc_contents", { doc_id: docId });
  console.log("read_doc_contents:", read.content);

  const listPrompts = await client.listPrompts();
  console.log("listPrompts:", listPrompts);

  const getPro = await client.getPrompt("summarize", { doc_id: "plan.md" });
  console.log("getPro:", getPro);

  const getResource = await client.readResource("docs://documents");
  console.log("getResource:", getResource);

  const getResourceLong = await client.readResource("docs://documents/plan.md");
  console.log("getResourceLong:", getResourceLong);
} finally {
  // Close the server first so it can't re-index the document after we delete it.
  await client.close();
  const deleted = await deleteDocument(docId);
  console.log(`cleanup: ${docId} ${deleted ? "deleted" : "was not created"}`);
  await pool.end();
}
