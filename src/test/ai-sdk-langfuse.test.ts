// The AI SDK agent's trace as Langfuse would receive it: the real LangfuseSpanProcessor
// (default export filter, trace-level attributes) with an in-memory exporter.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { context } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider, InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { LangfuseOtelSpanAttributes } from "@langfuse/tracing";
import type { LanguageModelV4GenerateResult } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import type { MCPClient } from "../client.js";
import { runAiSdkAgent } from "../frameworks/ai-sdk/agent.js";
import { withTraceAttributes } from "../tracing/langfuse-tracer.js";

const exporter = new InMemorySpanExporter();
const processor = new LangfuseSpanProcessor({
  exporter,
  exportMode: "immediate",
  publicKey: "pk-test",
  secretKey: "sk-test",
});
const provider = new BasicTracerProvider({ spanProcessors: [processor] });

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
});

afterAll(async () => {
  context.disable();
  await provider.shutdown();
});

const usage: LanguageModelV4GenerateResult["usage"] = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
};

describe("AI SDK agent tracing", () => {
  it("one trace with our ids: server _meta, returned traceId and Langfuse agree", async () => {
    const model = new MockLanguageModelV4({
      modelId: "test-model",
      doGenerate: [
        {
          content: [
            {
              type: "tool-call",
              toolCallId: "c1",
              toolName: "search_docs",
              input: '{"query":"q"}',
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage,
          warnings: [],
        },
        {
          content: [{ type: "text", text: "26 days" }],
          finishReason: { unified: "stop", raw: "end_turn" },
          usage,
          warnings: [],
        },
      ],
    });
    let sentMeta: Record<string, unknown> | undefined;
    const mcp = {
      callTool: async (_name: string, _args: unknown, meta?: Record<string, unknown>) => {
        sentMeta = meta;
        return { content: [{ type: "text", text: "26 days" }] };
      },
    } as unknown as MCPClient;

    const result = await withTraceAttributes(
      { name: "chat-turn", sessionId: "chat-1", tags: ["chat"] },
      () =>
        runAiSdkAgent({
          model,
          mcp,
          mcpTools: [{ name: "search_docs", inputSchema: { type: "object" } }],
          messages: [{ role: "user", content: "How many vacation days?" }],
          tracer: provider.getTracer("ai"),
          functionId: "chat-turn",
        }),
    );

    await processor.forceFlush();
    const spans = exporter.getFinishedSpans();
    const names = spans.map((s) => s.name);
    expect(names).toContain("chat-turn");
    expect(names).toContain("execute_tool search_docs");
    expect(names.filter((n) => n.startsWith("chat test-model"))).toHaveLength(2);

    // Every exported span is in the trace whose id the run returned and sent to the server.
    expect(new Set(spans.map((s) => s.spanContext().traceId))).toEqual(new Set([result.traceId]));
    expect(sentMeta?.["docs-agent/trace"]).toEqual({ traceId: result.traceId, toolCallId: "c1" });

    for (const span of spans) {
      expect(span.attributes[LangfuseOtelSpanAttributes.TRACE_NAME]).toBe("chat-turn");
      expect(span.attributes[LangfuseOtelSpanAttributes.TRACE_SESSION_ID]).toBe("chat-1");
    }
  });
});
