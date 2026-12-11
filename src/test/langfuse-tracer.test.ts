// Checks the trace shape runAgent produces through the Langfuse tracer, without sending
// anything: the real LangfuseSpanProcessor (it applies trace-level attributes) with an
// in-memory exporter instead of the HTTP one.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { context } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { LangfuseOtelSpanAttributes, setLangfuseTracerProvider } from "@langfuse/tracing";
import type { MCPClient } from "../client.js";
import { runAgent } from "../agent.js";
import { createLangfuseTracer } from "../tracing/langfuse-tracer.js";

const exporter = new InMemorySpanExporter();
const processor = new LangfuseSpanProcessor({
  exporter,
  exportMode: "immediate",
  publicKey: "pk-test",
  secretKey: "sk-test",
});
const provider = new BasicTracerProvider({ spanProcessors: [processor] });
const contextManager = new AsyncLocalStorageContextManager();

beforeAll(() => {
  context.setGlobalContextManager(contextManager.enable());
  setLangfuseTracerProvider(provider);
});

afterAll(async () => {
  setLangfuseTracerProvider(null);
  context.disable();
  await provider.shutdown();
});

beforeEach(() => exporter.reset());

// "immediate" still exports asynchronously; flush before reading the spans.
const finishedSpans = async () => {
  await processor.forceFlush();
  return exporter.getFinishedSpans();
};

function fakeAnthropic(responses: { content: unknown[]; stop_reason: string }[]) {
  return {
    messages: {
      create: async () => {
        const next = responses.shift();
        if (!next) throw new Error("no more fake responses");
        return { ...next, usage: { input_tokens: 100, output_tokens: 20 } };
      },
    },
  } as unknown as Anthropic;
}

const fakeMcp = (text: string, isError = false) =>
  ({
    callTool: async () => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) }),
  }) as unknown as MCPClient;

const attr = (span: ReadableSpan, key: string) => span.attributes[key];
const type = (span: ReadableSpan) => attr(span, LangfuseOtelSpanAttributes.OBSERVATION_TYPE);

describe("Langfuse tracer", () => {
  it("records one trace: agent span with generations and tool calls as children", async () => {
    const anthropic = fakeAnthropic([
      {
        content: [{ type: "tool_use", id: "toolu_1", name: "search_docs", input: { query: "q" } }],
        stop_reason: "tool_use",
      },
      { content: [{ type: "text", text: "26 days" }], stop_reason: "end_turn" },
    ]);

    const result = await runAgent({
      anthropic,
      mcp: fakeMcp("vacation-policy.md: 26 days"),
      tools: [],
      model: "test-model",
      messages: [{ role: "user", content: "How many vacation days?" }],
      tracer: createLangfuseTracer(),
      trace: { name: "chat-turn", sessionId: "chat-1", tags: ["chat"] },
    });

    const spans = await finishedSpans();
    expect(spans.map((s) => s.name)).toEqual([
      "test-model #1",
      "search_docs",
      "test-model #2",
      "chat-turn",
    ]);

    // One trace, and runAgent reports its id (it is what the server logs).
    expect(new Set(spans.map((s) => s.spanContext().traceId))).toEqual(new Set([result.traceId]));

    const root = spans.find((s) => s.name === "chat-turn")!;
    expect(type(root)).toBe("agent");
    for (const child of spans.filter((s) => s !== root)) {
      expect(child.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    }

    const generation = spans[0]!;
    expect(type(generation)).toBe("generation");
    expect(attr(generation, LangfuseOtelSpanAttributes.OBSERVATION_MODEL)).toBe("test-model");
    expect(
      JSON.parse(attr(generation, LangfuseOtelSpanAttributes.OBSERVATION_USAGE_DETAILS) as string),
    ).toEqual({ input: 100, output: 20 });

    expect(type(spans[1]!)).toBe("tool");

    // Trace-level attributes are on every span of the run.
    for (const span of spans) {
      expect(attr(span, LangfuseOtelSpanAttributes.TRACE_NAME)).toBe("chat-turn");
      expect(attr(span, LangfuseOtelSpanAttributes.TRACE_SESSION_ID)).toBe("chat-1");
    }
  });

  it("marks a failed tool call as ERROR and a denied one as WARNING", async () => {
    const anthropic = fakeAnthropic([
      {
        content: [
          { type: "tool_use", id: "t1", name: "read_doc_contents", input: {} },
          { type: "tool_use", id: "t2", name: "edit_document", input: {} },
        ],
        stop_reason: "tool_use",
      },
      { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" },
    ]);

    await runAgent({
      anthropic,
      mcp: fakeMcp("Document not found", true),
      tools: [],
      model: "m",
      messages: [{ role: "user", content: "q" }],
      tracer: createLangfuseTracer(),
      approve: async ({ name }) => (name === "edit_document" ? "denied" : "not_required"),
    });

    const spans = await finishedSpans();
    const level = (name: string) =>
      attr(
        spans.find((s) => s.name === name)!,
        LangfuseOtelSpanAttributes.OBSERVATION_LEVEL,
      );
    expect(level("read_doc_contents")).toBe("ERROR");
    expect(level("edit_document")).toBe("WARNING");
  });

  it("ends the trace with ERROR when the model call throws", async () => {
    const anthropic = {
      messages: {
        create: async () => {
          throw new Error("overloaded");
        },
      },
    } as unknown as Anthropic;

    await expect(
      runAgent({
        anthropic,
        mcp: fakeMcp(""),
        tools: [],
        model: "m",
        messages: [{ role: "user", content: "q" }],
        tracer: createLangfuseTracer(),
        trace: { name: "chat-turn" },
      }),
    ).rejects.toThrow("overloaded");

    const spans = await finishedSpans();
    expect(spans.map((s) => s.name)).toEqual(["m #1", "chat-turn"]);
    for (const span of spans) {
      expect(attr(span, LangfuseOtelSpanAttributes.OBSERVATION_LEVEL)).toBe("ERROR");
    }
  });
});
