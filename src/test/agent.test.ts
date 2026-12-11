import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type { MCPClient } from "../client.js";
import { deniedMessage, runAgent } from "../agent.js";
import { APPROVAL_META_KEY } from "../tool-policy.js";
import { TRACE_META_KEY } from "../trace-context.js";

// Minimal fakes: only the members runAgent uses.
type FakeResponse = { content: unknown[]; stop_reason: string };

function fakeAnthropic(responses: FakeResponse[]) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client = {
    messages: {
      create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
        // Snapshot: runAgent keeps pushing to the same array after the call.
        requests.push({ ...params, messages: [...params.messages] });
        const next = responses.shift();
        if (!next) throw new Error("no more fake responses");
        return { ...next, usage: { input_tokens: 10, output_tokens: 5 } };
      },
    },
  };
  return { anthropic: client as unknown as Anthropic, requests };
}

function fakeMcp(
  handler: (name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) => unknown,
) {
  return {
    callTool: async (name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) =>
      handler(name, args, meta),
  } as unknown as MCPClient;
}

const text = (t: string) => ({ type: "text", text: t });
const toolUse = (id: string, name: string, input: unknown) => ({
  type: "tool_use",
  id,
  name,
  input,
});
const ok = (t: string) => ({ content: [{ type: "text", text: t }] });

const base = { tools: [], model: "test-model" };
const question: Anthropic.MessageParam[] = [{ role: "user", content: "How many vacation days?" }];

// One turn where the model wants to edit a document, then answers.
const writeTurn = () =>
  fakeAnthropic([
    {
      content: [toolUse("t1", "edit_document", { doc_id: "a.md", oldStr: "x", newStr: "y" })],
      stop_reason: "tool_use",
    },
    { content: [text("Done")], stop_reason: "end_turn" },
  ]);

describe("runAgent", () => {
  it("returns the answer directly when no tool is needed", async () => {
    const { anthropic } = fakeAnthropic([{ content: [text("Hi")], stop_reason: "end_turn" }]);

    const result = await runAgent({
      ...base,
      anthropic,
      mcp: fakeMcp(() => ok("")),
      messages: question,
    });

    expect(result.answer).toBe("Hi");
    expect(result.stopReason).toBe("end_turn");
    expect(result.iterations).toBe(1);
    expect(result.toolCalls).toEqual([]);
    expect(result.messages).toHaveLength(2);
  });

  it("runs tools, feeds results back and sums usage over all model calls", async () => {
    const { anthropic, requests } = fakeAnthropic([
      { content: [toolUse("t1", "search_docs", { query: "vacation" })], stop_reason: "tool_use" },
      { content: [text("25 days")], stop_reason: "end_turn" },
    ]);

    const result = await runAgent({
      ...base,
      anthropic,
      mcp: fakeMcp(() => ok("vacation-policy.md: 25 days")),
      messages: question,
    });

    expect(result.answer).toBe("25 days");
    expect(result.toolCalls).toEqual([
      {
        name: "search_docs",
        input: { query: "vacation" },
        isError: false,
        output: "vacation-policy.md: 25 days",
        approval: "auto",
      },
    ]);
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect(result.iterations).toBe(2);
    expect(requests[1]!.messages.at(-1)).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: "vacation-policy.md: 25 days",
          is_error: false,
        },
      ],
    });
  });

  it("passes isError from the tool result to the model", async () => {
    const { anthropic, requests } = fakeAnthropic([
      {
        content: [toolUse("t1", "read_doc_contents", { doc_id: "nope.md" })],
        stop_reason: "tool_use",
      },
      { content: [text("No such document")], stop_reason: "end_turn" },
    ]);
    const mcp = fakeMcp(() => ({
      content: [{ type: "text", text: "Document not found" }],
      isError: true,
    }));

    const result = await runAgent({ ...base, anthropic, mcp, messages: question });

    expect(result.toolCalls[0]!.isError).toBe(true);
    expect(requests[1]!.messages.at(-1)!.content).toEqual([
      expect.objectContaining({ is_error: true, content: "Document not found" }),
    ]);
  });

  it("turns a throwing tool call into an error result instead of failing the turn", async () => {
    const { anthropic, requests } = fakeAnthropic([
      { content: [toolUse("t1", "made_up_tool", {})], stop_reason: "tool_use" },
      { content: [text("Sorry")], stop_reason: "end_turn" },
    ]);
    const mcp = fakeMcp(() => {
      throw new Error("Tool made_up_tool not found");
    });

    const result = await runAgent({ ...base, anthropic, mcp, messages: question });

    expect(result.answer).toBe("Sorry");
    expect(result.toolCalls[0]!.isError).toBe(true);
    expect(requests[1]!.messages.at(-1)!.content).toEqual([
      expect.objectContaining({
        is_error: true,
        content: "Tool call failed: Tool made_up_tool not found",
      }),
    ]);
  });

  it("stops at maxIterations and reports it instead of throwing", async () => {
    const loop = {
      content: [toolUse("t", "search_docs", { query: "x" })],
      stop_reason: "tool_use",
    };
    const { anthropic } = fakeAnthropic([loop, loop, loop]);

    const result = await runAgent({
      ...base,
      anthropic,
      mcp: fakeMcp(() => ok("...")),
      messages: question,
      maxIterations: 2,
    });

    expect(result.stopReason).toBe("max_iterations");
    expect(result.iterations).toBe(2);
    expect(result.answer).toBe("");
    expect(result.toolCalls).toHaveLength(2);
  });

  it("reports max_tokens so a truncated answer is visible", async () => {
    const { anthropic } = fakeAnthropic([
      { content: [text("The policy says")], stop_reason: "max_tokens" },
    ]);

    const result = await runAgent({
      ...base,
      anthropic,
      mcp: fakeMcp(() => ok("")),
      messages: question,
    });

    expect(result.stopReason).toBe("max_tokens");
  });

  it("does not mutate the caller's messages", async () => {
    const { anthropic } = fakeAnthropic([
      { content: [toolUse("t1", "search_docs", {})], stop_reason: "tool_use" },
      { content: [text("Done")], stop_reason: "end_turn" },
    ]);
    const history = [...question];

    const result = await runAgent({
      ...base,
      anthropic,
      mcp: fakeMcp(() => ok("")),
      messages: history,
    });

    expect(history).toEqual(question);
    expect(result.messages).toHaveLength(4);
  });

  describe("human-in-the-loop", () => {
    it("does not call a denied tool and tells the model it was denied", async () => {
      const { anthropic, requests } = writeTurn();
      const calls: string[] = [];
      const mcp = fakeMcp((name) => {
        calls.push(name);
        return ok("Updated a.md");
      });

      const result = await runAgent({
        ...base,
        anthropic,
        mcp,
        messages: question,
        approve: async () => "denied",
      });

      expect(calls).toEqual([]);
      expect(result.toolCalls[0]).toMatchObject({ isError: true, approval: "denied" });
      expect(requests[1]!.messages.at(-1)!.content).toEqual([
        expect.objectContaining({ is_error: true, content: deniedMessage("edit_document") }),
      ]);
    });

    it("runs an approved tool and reports the approval to the server in _meta", async () => {
      const { anthropic } = writeTurn();
      const seenMeta: unknown[] = [];
      const approvals: unknown[] = [];
      const mcp = fakeMcp((_name, _args, meta) => {
        seenMeta.push(meta);
        return ok("Updated a.md");
      });

      const result = await runAgent({
        ...base,
        anthropic,
        mcp,
        messages: question,
        approve: async (call) => {
          approvals.push(call);
          return "approved";
        },
      });

      expect(approvals).toEqual([
        { name: "edit_document", input: { doc_id: "a.md", oldStr: "x", newStr: "y" } },
      ]);
      expect(seenMeta).toEqual([
        {
          [APPROVAL_META_KEY]: "approved",
          [TRACE_META_KEY]: { traceId: result.traceId, toolCallId: "t1" },
        },
      ]);
      expect(result.toolCalls[0]).toMatchObject({ isError: false, approval: "approved" });
    });

    it("runs every call as auto without an approver (evals)", async () => {
      const { anthropic } = writeTurn();
      const seenMeta: unknown[] = [];
      const mcp = fakeMcp((_name, _args, meta) => {
        seenMeta.push(meta);
        return ok("Updated a.md");
      });

      const result = await runAgent({ ...base, anthropic, mcp, messages: question });

      expect(seenMeta).toEqual([
        {
          [APPROVAL_META_KEY]: "auto",
          [TRACE_META_KEY]: { traceId: result.traceId, toolCallId: "t1" },
        },
      ]);
      expect(result.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(result.toolCalls[0]!.approval).toBe("auto");
    });
  });
});
