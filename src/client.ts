import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export class MCPClient {
  private client: Client;
  private transport: StdioClientTransport;

  constructor(command: string, args: string[]) {
    this.client = new Client({ name: "docs-client", version: "0.1.0" });
    this.transport = new StdioClientTransport({ command, args });
  }

  async connect() {
    await this.client.connect(this.transport);
  }

  // Приклад — зроблено за тебе
  async listTools() {
    const result = await this.client.listTools();
    return result.tools;
  }

  // TODO 1: callTool(name: string, args: Record<string, unknown>)
  //   підказка: this.client.callTool({ name, arguments: args })

  async callTool(name: string, args: Record<string, unknown>) {
    return await this.client.callTool({name, arguments: args}) as CallToolResult;
  }

  // TODO 2: listPrompts() — аналогічно listTools, поле .prompts

  async listPrompts() {
    const result = await this.client.listPrompts();
    return result.prompts;
  }

  // TODO 3: getPrompt(name: string, args: Record<string, string>)
  //   підказка: this.client.getPrompt({ name, arguments: args }), повертай .messages

  async getPrompt(name: string, args: Record<string, string>) {
    const result = await this.client.getPrompt({name, arguments: args});
    return result.messages;
  }

  // TODO 4: readResource(uri: string)
  //   підказка: this.client.readResource({ uri }) → result.contents[0]
  //   якщо mimeType === "application/json" → JSON.parse(text), інакше просто text

  async readResource(uri: string) {
    const result = await this.client.readResource({uri});
    const resource = result.contents[0]

    if(!resource || !("text" in resource)) {
      throw new Error(`Resource ${uri} is empty or not a text resource`);      
    }

    if(resource.mimeType === "application/json") {
      return JSON.parse(resource.text)
    }

    return resource.text;

  }

  async close() {
    await this.client.close();
  }
}
