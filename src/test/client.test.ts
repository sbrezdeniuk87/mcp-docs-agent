import { MCPClient } from "../client.js";

// ── Тест ─────────────────────────────────────
const client = new MCPClient("node", ["dist/index.js"]);
await client.connect();

console.log("Tools:", (await client.listTools()).map((t) => t.name));
// TODO 5: виклич по черзі:
const created = await client.callTool("create_doc", { doc_id: "test.md", content: "Hello MCP" });
console.log("create_doc:", created.content);

const read = await client.callTool("read_doc_contents", { doc_id: "test.md" });
console.log("read_doc_contents:", read.content);
//   - listPrompts() → назви
const listPrompts = await client.listPrompts();
console.log("listPrompts:", listPrompts);
//   - getPrompt("summarize", { doc_id: "plan.md" })
const getPro = await client.getPrompt("summarize", { doc_id: "plan.md" });
console.log("getPro:", getPro);
//   - readResource("docs://documents")
const getResource = await client.readResource("docs://documents");
console.log("getResource:", getResource);
//   - readResource("docs://documents/plan.md")
const getResourceLong = await client.readResource("docs://documents/plan.md");
console.log("getResourceLong:", getResourceLong);

await client.close();