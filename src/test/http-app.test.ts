import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createHttpApp, isAuthorized } from "../http-app.js";

const API_KEY = "test-key-".padEnd(40, "x");

/** Stand-in for createDocsServer: one tool, no DB. */
function echoServer(): McpServer {
  const server = new McpServer({ name: "echo", version: "0.0.0" });
  server.registerTool("echo", { inputSchema: { text: z.string() } }, async ({ text }) => ({
    content: [{ type: "text", text }],
  }));
  return server;
}

let httpServer: Server;
let baseUrl: string;
let ready: boolean;
let serversCreated: number;
const log = {
  info: vi.fn<(obj: object, msg: string) => void>(),
  warn: vi.fn<(obj: object, msg: string) => void>(),
  error: vi.fn<(obj: object, msg: string) => void>(),
};

beforeEach(async () => {
  ready = true;
  serversCreated = 0;
  httpServer = createServer(
    createHttpApp({
      apiKey: API_KEY,
      createServer: () => {
        serversCreated++;
        return echoServer();
      },
      isReady: async () => ready,
      log,
      maxBodyBytes: 10_000,
    }),
  );
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterEach(async () => {
  httpServer.closeAllConnections();
  await new Promise((resolve) => httpServer.close(resolve));
});

async function connect(key = API_KEY): Promise<Client> {
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    }),
  );
  return client;
}

const post = (body: string, headers: Record<string, string> = {}) =>
  fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body,
  });

describe("isAuthorized", () => {
  it("accepts only 'Bearer <exact key>'", () => {
    expect(isAuthorized(`Bearer ${API_KEY}`, API_KEY)).toBe(true);
    expect(isAuthorized(`Bearer ${API_KEY}x`, API_KEY)).toBe(false);
    expect(isAuthorized(API_KEY, API_KEY)).toBe(false);
    expect(isAuthorized(`Basic ${API_KEY}`, API_KEY)).toBe(false);
    expect(isAuthorized(undefined, API_KEY)).toBe(false);
  });
});

describe("createHttpApp", () => {
  it("serves MCP to an SDK client with the right key, a fresh server per request", async () => {
    const client = await connect();

    const tools = await client.listTools();
    const result = await client.callTool({ name: "echo", arguments: { text: "hi" } });

    expect(tools.tools.map((t) => t.name)).toEqual(["echo"]);
    expect(result.content).toEqual([{ type: "text", text: "hi" }]);
    // initialize + initialized notification + listTools + callTool
    expect(serversCreated).toBeGreaterThanOrEqual(3);
    await client.close();
  });

  it("rejects a wrong key with 401 before reading the body", async () => {
    await expect(connect("wrong")).rejects.toThrow(/401|Unauthorized/);

    const res = await post("{not json", { Authorization: "Bearer wrong" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect(serversCreated).toBe(0);
  });

  it("rejects bodies over the limit with 413", async () => {
    const res = await post(JSON.stringify({ padding: "x".repeat(20_000) }));
    expect(res.status).toBe(413);
  });

  it("answers invalid JSON with a JSON-RPC parse error", async () => {
    const res = await post("{not json");
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(-32700);
  });

  it("has no GET / DELETE on /mcp: stateless, no sessions or streams", async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  it("/healthz needs no key and follows readiness", async () => {
    expect((await fetch(`${baseUrl}/healthz`)).status).toBe(200);
    ready = false;
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "unavailable" });
  });

  it("404 for other paths", async () => {
    expect((await fetch(`${baseUrl}/admin`)).status).toBe(404);
  });
});
