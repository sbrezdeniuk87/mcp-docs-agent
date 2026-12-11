// Per-request context for the MCP server. A tool call runs inside
// requestContext.run(...), and every log line written during it (by the tool, the
// indexer, the audit writer) gets the trace and tool-call ids automatically, without
// passing a logger through every function.
import { AsyncLocalStorage } from "node:async_hooks";

export type RequestContext = {
  /** Agent run that caused this call (client's trace id), if the client sent one. */
  traceId: string | null;
  /** The model's tool_use id, if the client sent one. */
  toolCallId: string | null;
  tool: string;
};

export const requestContext = new AsyncLocalStorage<RequestContext>();
