import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export interface HttpAppLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface HttpAppOptions {
  /** Expected bearer token (see server-config.ts). */
  apiKey: string;
  /** A fresh MCP server per request (stateless mode). */
  createServer: () => McpServer;
  /** Readiness for /healthz, e.g. a DB ping. Must not throw. */
  isReady: () => Promise<boolean>;
  log: HttpAppLogger;
  /** JSON-RPC bodies are small; anything bigger is refused before parsing. */
  maxBodyBytes?: number;
}

export const MCP_PATH = "/mcp";
export const HEALTH_PATH = "/healthz";

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/**
 * Constant-time comparison of a presented bearer token with the expected key. Both are
 * hashed first, so the comparison doesn't leak the key's length either.
 */
export function isAuthorized(authorization: string | undefined, apiKey: string): boolean {
  const match = /^Bearer (.+)$/.exec(authorization ?? "");
  if (!match) return false;
  return timingSafeEqual(sha256(match[1]), sha256(apiKey));
}

/**
 * Node `http` request listener for the MCP Streamable HTTP transport, stateless:
 * every POST gets its own McpServer + transport, nothing is kept between requests, so
 * any instance behind a load balancer can serve any request. JSON responses, no SSE:
 * our tools don't stream progress, and plain JSON survives proxies that buffer streams.
 * Without sessions there is no server-to-client stream, so GET / DELETE are 405.
 *
 *   GET  /healthz  no auth: 200 when ready (DB reachable), else 503
 *   POST /mcp      Authorization: Bearer <MCP_API_KEY>
 */
export function createHttpApp({
  apiKey,
  createServer,
  isReady,
  log,
  maxBodyBytes = 1024 * 1024,
}: HttpAppOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    try {
      if (path === HEALTH_PATH && req.method === "GET") {
        const ready = await isReady();
        return sendJson(res, ready ? 200 : 503, { status: ready ? "ok" : "unavailable" });
      }

      if (path !== MCP_PATH) return sendJson(res, 404, { error: "not found" });

      // Authenticate before reading the body: unauthenticated input is never parsed.
      if (!isAuthorized(req.headers.authorization, apiKey)) {
        log.warn({ method: req.method, ip: req.socket.remoteAddress }, "unauthorized request");
        res.setHeader("WWW-Authenticate", 'Bearer realm="docs-server"');
        return sendJsonRpcError(res, 401, -32001, "Unauthorized");
      }

      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        return sendJsonRpcError(res, 405, -32000, "Method not allowed (stateless server)");
      }

      const raw = await readBody(req, maxBodyBytes);
      if (raw === null) return sendJsonRpcError(res, 413, -32000, "Request body too large");

      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return sendJsonRpcError(res, 400, -32700, "Parse error");
      }

      const server = createServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      // Freed when the response is done (or the client went away).
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      log.error({ err, path }, "http request failed");
      if (!res.headersSent) sendJsonRpcError(res, 500, -32603, "Internal server error");
      else res.end();
    }
  };
}

/** The body as text, or null if it exceeds `limit` bytes (reading stops early). */
async function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  const declared = Number(req.headers["content-length"]);
  if (declared > limit) return null;

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

function sendJsonRpcError(res: ServerResponse, status: number, code: number, message: string) {
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null });
}
