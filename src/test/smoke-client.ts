import { MCPClient } from "../client.js";

const client = new MCPClient("node", ["dist/index.js"]);
await client.connect();

const created = await client.callTool("create_doc", { doc_id: "test.md", content: "Hello MCP" });
console.log("create_doc:", created.content);

const read = await client.callTool("read_doc_contents", { doc_id: "test.md" });
console.log("read_doc_contents:", read.content);

const listPrompts = await client.listPrompts();
console.log("listPrompts:", listPrompts);

const getPro = await client.getPrompt("summarize", { doc_id: "plan.md" });
console.log("getPro:", getPro);

const getResource = await client.readResource("docs://documents");
console.log("getResource:", getResource);

const getResourceLong = await client.readResource("docs://documents/plan.md");
console.log("getResourceLong:", getResourceLong);

await client.close();