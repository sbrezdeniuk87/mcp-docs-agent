// Tool-use agent loop, shared by the chat REPL and the answer evals.
// No I/O here (no console.log, no readline): callers decide what to print.
import type Anthropic from "@anthropic-ai/sdk";
import type { MCPClient } from "./client.js";
import { APPROVAL_META_KEY, type ApprovalStatus } from "./tool-policy.js";

export const DEFAULT_AGENT_MODEL = "claude-haiku-5-5";

export type ToolCallRecord = {
  name: string;
  input: unknown;
  isError: boolean;
  /** Text the tool returned (what the model saw); the judge checks faithfulness against it. */
  output: string;
  /** How the call was authorized. Optional: results saved before HITL don't have it. */
  approval?: ApprovalStatus;
};

/** A tool call the model asked for, before it runs. */
export type ToolCallRequest = { name: string; input: unknown };

/**
 * Decides whether a tool call may run, e.g. by asking a human. Returns how it was
 * authorized; "denied" means the call is not executed.
 */
export type ApproveToolCall = (call: ToolCallRequest) => Promise<ApprovalStatus>;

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
  /** Human-in-the-loop hook. Without it every call runs ("auto"), as in evals. */
  approve?: ApproveToolCall;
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
  approve,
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
      const approval = approve ? await approve({ name: block.name, input: block.input }) : "auto";
      // A denied call never reaches the server. It goes back to the model as an error
      // result, so the model can explain or ask instead of silently retrying.
      const { text, isError } =
        approval === "denied"
          ? { text: deniedMessage(block.name), isError: true }
          : await callToolSafely(mcp, block.name, block.input, approval);
      toolCalls.push({ name: block.name, input: block.input, isError, output: text, approval });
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

export function deniedMessage(name: string): string {
  return (
    `The user denied the ${name} call, it was not executed. ` +
    "Do not retry it: tell the user the action was not performed, or ask what to do instead."
  );
}

async function callToolSafely(
  mcp: MCPClient,
  name: string,
  input: unknown,
  approval: ApprovalStatus,
): Promise<{ text: string; isError: boolean }> {
  try {
    // The server records the approval status in its audit log.
    const result = await mcp.callTool(name, input as Record<string, unknown>, {
      [APPROVAL_META_KEY]: approval,
    });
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
