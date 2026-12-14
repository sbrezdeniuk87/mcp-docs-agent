import type { LanguageModelV4GenerateResult } from "@ai-sdk/provider";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import type { McpTool } from "../agent.js";
import type { MCPClient } from "../client.js";
import { runAiSdkAgent } from "../frameworks/ai-sdk/agent.js";

const usage = (input: number, output: number): LanguageModelV4GenerateResult["usage"] => ({
  inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 },
});

const toolCallStep = (id: string, name: string, input: object): LanguageModelV4GenerateResult => ({
  content: [{ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls", raw: "tool_use" },
  usage: usage(100, 10),
  warnings: [],
});

const answerStep = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: "end_turn" },
  usage: usage(200, 20),
  warnings: [],
});

const searchTool: McpTool = {
  name: "search_docs",
  description: "Search",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};

type CallTool = MCPClient["callTool"];

function fakeMcp(reply: (name: string) => { text: string; isError?: boolean }) {
  const callTool = vi.fn<CallTool>(async (name) => {
    const { text, isError } = reply(name);
    return { content: [{ type: "text", text }], isError };
  });
  return { mcp: { callTool } as unknown as MCPClient, callTool };
}

const question = [{ role: "user" as const, content: "How many vacation days?" }];

describe("runAiSdkAgent", () => {
  it("runs the tool loop and returns the same shape as runAgent", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        toolCallStep("call-1", "search_docs", { query: "vacation" }),
        answerStep("26 days (vacation-policy.md)."),
      ],
    });
    const { mcp } = fakeMcp(() => ({ text: "Employees receive 26 days." }));

    const result = await runAiSdkAgent({ model, mcp, mcpTools: [searchTool], messages: question });

    expect(result.answer).toBe("26 days (vacation-policy.md).");
    expect(result.stopReason).toBe("end_turn");
    expect(result.iterations).toBe(2);
    expect(result.usage).toEqual({ inputTokens: 300, outputTokens: 30 });
    expect(result.toolCalls).toEqual([
      {
        name: "search_docs",
        input: { query: "vacation" },
        isError: false,
        output: "Employees receive 26 days.",
        approval: "auto",
      },
    ]);
    // History: question + assistant tool call + tool result + final answer.
    expect(result.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(result.traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it("sends approval status and trace ids to the server in _meta", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [toolCallStep("call-1", "search_docs", { query: "x" }), answerStep("ok")],
    });
    const { mcp, callTool } = fakeMcp(() => ({ text: "result" }));

    const result = await runAiSdkAgent({
      model,
      mcp,
      mcpTools: [searchTool],
      messages: question,
      approve: async () => "approved",
    });

    expect(callTool).toHaveBeenCalledExactlyOnceWith(
      "search_docs",
      { query: "x" },
      {
        "docs-agent/approval": "approved",
        "docs-agent/trace": { traceId: result.traceId, toolCallId: "call-1" },
      },
    );
  });

  it("reports a tool error to the model and records it", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [toolCallStep("call-1", "search_docs", { query: "x" }), answerStep("Sorry.")],
    });
    const { mcp } = fakeMcp(() => ({ text: "Document not found", isError: true }));

    const result = await runAiSdkAgent({ model, mcp, mcpTools: [searchTool], messages: question });

    expect(result.toolCalls[0]).toMatchObject({ isError: true, output: "Document not found" });
    // The second model call saw the failure as an is_error tool result.
    const secondCall = model.doGenerateCalls[1].prompt;
    const toolMessage = secondCall.find((m) => m.role === "tool");
    expect(JSON.stringify(toolMessage)).toContain("Document not found");
    expect(JSON.stringify(toolMessage)).toContain("error-text");
  });

  it("a denied call never reaches the server; the model is told not to retry", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        toolCallStep("call-1", "create_doc", { doc_id: "a.md", content: "x" }),
        answerStep("I did not create it."),
      ],
    });
    const { mcp, callTool } = fakeMcp(() => ({ text: "Created" }));
    const onToolCall = vi.fn<(name: string, input: unknown) => void>();

    const result = await runAiSdkAgent({
      model,
      mcp,
      mcpTools: [{ ...searchTool, name: "create_doc" }],
      messages: question,
      onToolCall,
      approve: async () => "denied",
    });

    expect(callTool).not.toHaveBeenCalled();
    expect(onToolCall).toHaveBeenCalledWith("create_doc", { doc_id: "a.md", content: "x" });
    expect(result.toolCalls[0]).toMatchObject({ isError: true, approval: "denied" });
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain("Do not retry it");
  });

  it("stops at maxIterations with stopReason max_iterations and no answer", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        toolCallStep("call-1", "search_docs", { query: "a" }),
        toolCallStep("call-2", "search_docs", { query: "b" }),
      ],
    });
    const { mcp } = fakeMcp(() => ({ text: "r" }));

    const result = await runAiSdkAgent({
      model,
      mcp,
      mcpTools: [searchTool],
      messages: question,
      maxIterations: 2,
    });

    expect(result.stopReason).toBe("max_iterations");
    expect(result.answer).toBe("");
    expect(result.iterations).toBe(2);
    expect(result.toolCalls).toHaveLength(2);
  });

  it("passes system prompt and max tokens to the model", async () => {
    const model = new MockLanguageModelV4({ doGenerate: [answerStep("hi")] });
    const { mcp } = fakeMcp(() => ({ text: "" }));

    await runAiSdkAgent({
      model,
      mcp,
      mcpTools: [searchTool],
      messages: question,
      system: "Be brief.",
      maxTokens: 321,
    });

    const call = model.doGenerateCalls[0];
    expect(call.maxOutputTokens).toBe(321);
    expect(call.prompt[0]).toMatchObject({ role: "system", content: "Be brief." });
  });
});
