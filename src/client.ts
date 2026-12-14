import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export class MCPClient {
  private client: Client;

  constructor(private readonly transport: Transport) {
    this.client = new Client({ name: "docs-client", version: "0.1.0" });
  }

  /** Spawns the server; `env` is added to the SDK's safe default environment. */
  static stdio(command: string, args: string[], env?: Record<string, string>): MCPClient {
    return new MCPClient(new StdioClientTransport({ command, args, ...(env ? { env } : {}) }));
  }

  /** A server already running behind Streamable HTTP, e.g. the Docker image. */
  static http(url: string, apiKey?: string): MCPClient {
    const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    return new MCPClient(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
  }

  /**
   * What chat and evals connect to: MCP_SERVER_URL (+ MCP_API_KEY) if set, else our own
   * build spawned over stdio with serverEnv().
   */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): { client: MCPClient; target: string } {
    if (env.MCP_SERVER_URL) {
      return {
        client: MCPClient.http(env.MCP_SERVER_URL, env.MCP_API_KEY),
        target: env.MCP_SERVER_URL,
      };
    }
    const serverEnv = MCPClient.serverEnv();
    return {
      client: MCPClient.stdio("node", ["dist/index.js"], serverEnv),
      target: `node dist/index.js (stdio), logs: ${serverEnv.LOG_FILE}`,
    };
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

  /**
   * Environment for a docs-server spawned by our own clients (chat, evals). Its stderr
   * would land in the chat terminal, so server logs go to a file by default:
   * `grep <traceId> logs/docs-server.log` follows one question.
   */
  static serverEnv(): Record<string, string> {
    return {
      LOG_LEVEL: process.env.SERVER_LOG_LEVEL ?? process.env.LOG_LEVEL ?? "info",
      LOG_FILE: process.env.SERVER_LOG_FILE ?? "logs/docs-server.log",
    };
  }

  async close() {
    await this.client.close();
  }
}
