// What runAgent reports about a run. agent.ts depends only on this interface;
// composition roots (chat, evals) pick the implementation: noop or Langfuse.
import { randomBytes } from "node:crypto";
import type { ApprovalStatus } from "../tool-policy.js";

export type RunAttributes = {
  /** Trace name, e.g. "chat-turn" or "answer-eval". */
  name: string;
  /** Groups traces: one chat session, one eval run. */
  sessionId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
};

export type TokenUsage = { inputTokens: number; outputTokens: number };

export interface GenerationObserver {
  end(result: { output: unknown; usage: TokenUsage; stopReason: string | null }): void;
  fail(error: unknown): void;
}

export interface ToolObserver {
  end(result: { output: string; isError: boolean; approval: ApprovalStatus }): void;
}

export interface RunObserver {
  /** Sent to the MCP server with every tool call, so logs and audit rows link back here. */
  readonly traceId: string;
  generation(params: {
    model: string;
    input: unknown;
    iteration: number;
    modelParameters?: Record<string, string | number>;
  }): GenerationObserver;
  tool(params: { name: string; toolCallId: string; input: unknown }): ToolObserver;
  end(result: { output: unknown; metadata?: Record<string, unknown>; error?: unknown }): void;
}

export interface AgentTracer {
  /** Runs `fn` as one trace; everything observed inside belongs to it. */
  run<T>(
    attributes: RunAttributes & { input: unknown },
    fn: (run: RunObserver) => Promise<T>,
  ): Promise<T>;
}

/** W3C/OpenTelemetry-shaped id (32 hex chars), so noop and Langfuse ids look the same in logs. */
export function newTraceId(): string {
  return randomBytes(16).toString("hex");
}

const noopGeneration: GenerationObserver = { end: () => {}, fail: () => {} };
const noopTool: ToolObserver = { end: () => {} };

/** Records nothing, but still gives every run a trace id for the server logs. */
export const noopTracer: AgentTracer = {
  run: (_attributes, fn) =>
    fn({
      traceId: newTraceId(),
      generation: () => noopGeneration,
      tool: () => noopTool,
      end: () => {},
    }),
};
