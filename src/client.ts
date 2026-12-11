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

  async listTools() {
    const result = await this.client.listTools();
    return result.tools;
  }

  /** `meta` is sent as the request's `_meta` (e.g. how the call was approved). */
  async callTool(name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) {
    return (await this.client.callTool({
      name,
      arguments: args,
      ...(meta ? { _meta: meta } : {}),
    })) as CallToolResult;
  }

  async listPrompts() {
    const result = await this.client.listPrompts();
    return result.prompts;
  }

  async getPrompt(name: string, args: Record<string, string>) {
    const result = await this.client.getPrompt({ name, arguments: args });
    return result.messages;
  }

  async readResource(uri: string) {
    const result = await this.client.readResource({ uri });
    const resource = result.contents[0];

    if (!resource || !("text" in resource)) {
      throw new Error(`Resource ${uri} is empty or not a text resource`);
    }

    if (resource.mimeType === "application/json") {
      return JSON.parse(resource.text);
    }

    return resource.text;
  }

  async close() {
    await this.client.close();
  }
}
