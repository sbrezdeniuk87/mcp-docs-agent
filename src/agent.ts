// Tool-use agent loop, shared by the chat REPL and the answer evals.
// No I/O here (no console.log, no readline): callers decide what to print.
import type Anthropic from "@anthropic-ai/sdk";
import type { MCPClient } from "./client.js";

export const DEFAULT_AGENT_MODEL = "claude-haiku-5-5";

export type ToolCallRecord = {
  name: string;
  input: unknown;
  isError: boolean;
  /** Text the tool returned (what the model saw); the judge checks faithfulness against it. */
  output: string;
};

export type AgentResult = {
  answer: string;
  /** Full history after this turn: the input messages + everything the agent added. */
  messages: Anthropic.MessageParam[];
  toolCalls: ToolCallRecord[];
  usage: { inputTokens: number; outputTokens: number };
  /** Number of model calls. */
  iterations: number;
  /** The model's last stop_reason, or "max_iterations" if the loop was cut off. */
  stopReason: string;
};

export type RunAgentOptions = {
  anthropic: Anthropic;
  mcp: MCPClient;
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
  model: string;
  system?: string;
  maxTokens?: number;
  maxIterations?: number;
  /** Called before each tool call, e.g. to print progress in the chat. */
  onToolCall?: (name: string, input: unknown) => void;
};

export type McpTool = Awaited<ReturnType<MCPClient["listTools"]>>[number];

export function toAnthropicTools(tools: McpTool[]): Anthropic.Tool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
}

export async function runAgent({
  anthropic,
  mcp,
  tools,
  messages: inputMessages,
  model,
  system,
  maxTokens = 1000,
  maxIterations = 10,
  onToolCall,
}: RunAgentOptions): Promise<AgentResult> {
  // Work on a copy: the caller's history only changes if the turn succeeds.
  const messages = [...inputMessages];
  const toolCalls: ToolCallRecord[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };

  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    const response = await anthropic.messages.create({
      model,
      max_tokens: maxTokens,
      tools,
      messages,
      ...(system ? { system } : {}),
    });

    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    messages.push({ role: "assistant", content: response.content });

    if (response.stop_reason !== "tool_use") {
      return {
        answer: textOf(response.content),
        messages,
        toolCalls,
        usage,
        iterations: iteration,
        stopReason: response.stop_reason ?? "unknown",
      };
    }

    const toolResults: Anthropic.ToolResultBlockParam[] = [];

    for (const block of response.content) {
      if (block.type !== "tool_use") continue;

      onToolCall?.(block.name, block.input);
      const { text, isError } = await callToolSafely(mcp, block.name, block.input);
      toolCalls.push({ name: block.name, input: block.input, isError, output: text });
      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: text,
        is_error: isError,
      });
    }

    messages.push({ role: "user", content: toolResults });
  }

  // The last message is a user turn with tool results: valid history, the model just
  // didn't get to answer. Evals record this as a failure instead of crashing the run.
  return {
    answer: "",
    messages,
    toolCalls,
    usage,
    iterations: maxIterations,
    stopReason: "max_iterations",
  };
}

async function callToolSafely(
  mcp: MCPClient,
  name: string,
  input: unknown,
): Promise<{ text: string; isError: boolean }> {
  try {
    const result = await mcp.callTool(name, input as Record<string, unknown>);
    const text = result.content
      .filter((item) => item.type === "text")
      .map((item) => item.text)
      .join("\n");

    return { text, isError: result.isError === true };
  } catch (error) {
    // Unknown tool, invalid arguments, transport error: tell the model instead of
    // aborting the whole turn, so it can retry or explain.
    const message = error instanceof Error ? error.message : String(error);
    return { text: `Tool call failed: ${message}`, isError: true };
  }
}

function textOf(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}
