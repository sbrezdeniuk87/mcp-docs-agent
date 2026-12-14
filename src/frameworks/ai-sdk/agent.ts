// The same agent as src/agent.ts, on the Vercel AI SDK: generateText runs the tool loop,
// toolApproval is the human-in-the-loop hook, @ai-sdk/otel records the trace.
// Same contract as runAgent (AgentResult), so the answer evals and graders compare the
// two implementations on equal terms. No I/O here.
import { SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import { OpenTelemetry } from "@ai-sdk/otel";
import {
  dynamicTool,
  generateText,
  jsonSchema,
  stepCountIs,
  type LanguageModel,
  type ModelMessage,
  type StepResult,
  type ToolSet,
} from "ai";
import {
  deniedMessage,
  type AgentResult,
  type ApproveToolCall,
  type McpTool,
} from "../../agent.js";
import type { MCPClient } from "../../client.js";
import { APPROVAL_META_KEY, type ApprovalStatus } from "../../tool-policy.js";
import { TRACE_META_KEY } from "../../trace-context.js";

export type AiSdkAgentResult = Omit<AgentResult, "messages"> & {
  /** Full history after this turn, in the AI SDK's message format. */
  messages: ModelMessage[];
};

export type RunAiSdkAgentOptions = {
  model: LanguageModel;
  mcp: MCPClient;
  mcpTools: McpTool[];
  messages: ModelMessage[];
  system?: string;
  maxTokens?: number;
  maxIterations?: number;
  onToolCall?: (name: string, input: unknown) => void;
  /** Human-in-the-loop hook. Without it every call runs ("auto"), as in evals. */
  approve?: ApproveToolCall;
  /** OpenTelemetry tracer (Langfuse's provider in chat/evals). Without it: no spans. */
  tracer?: Tracer;
  /** Groups spans by function in the trace backend. */
  functionId?: string;
  /** Retries of 429/5xx per model call (the AI SDK's default is 2). */
  maxRetries?: number;
};

type ToolRun = { traceId: string; approvals: Map<string, ApprovalStatus> };

/**
 * MCP tools as AI SDK tools. Not @ai-sdk/mcp's `mcpClient.tools()`: its tools/call can't
 * carry `_meta`, and the server's audit log and log correlation depend on it (approval
 * status, trace and tool-call ids). So execution goes through our MCPClient.
 */
function toAiSdkTools(mcpTools: McpTool[], mcp: MCPClient, run: ToolRun): ToolSet {
  return Object.fromEntries(
    mcpTools.map((tool) => [
      tool.name,
      dynamicTool({
        description: tool.description ?? "",
        inputSchema: jsonSchema(tool.inputSchema as Parameters<typeof jsonSchema>[0]),
        execute: async (input, { toolCallId }) => {
          // Same trace as the run (see runAiSdkAgent): the server log and audit row point at
          // the trace in Langfuse.
          const traceId = trace.getActiveSpan()?.spanContext().traceId ?? run.traceId;
          const result = await mcp.callTool(tool.name, input as Record<string, unknown>, {
            [APPROVAL_META_KEY]: run.approvals.get(toolCallId) ?? "auto",
            [TRACE_META_KEY]: { traceId, toolCallId },
          });
          const text = result.content
            .filter((item) => item.type === "text")
            .map((item) => item.text)
            .join("\n");
          // A thrown error becomes an `is_error` tool_result: the model sees the failure.
          if (result.isError === true) throw new Error(text);
          return text;
        },
      }),
    ]),
  );
}

/** Our stop reasons, so graders treat both implementations alike. */
function stopReasonOf(last: StepResult<ToolSet> | undefined, hitLimit: boolean): string {
  if (hitLimit) return "max_iterations";
  return last?.rawFinishReason ?? last?.finishReason ?? "unknown";
}

/**
 * With a tracer, the run is wrapped in one root span of our own: its trace id is known
 * before the first model call, so the id returned to the caller (saved by evals), the one
 * sent to the server and the one in Langfuse are the same, tool calls or not. The AI SDK's
 * spans (invoke_agent → step → chat / execute_tool) nest under it.
 */
export async function runAiSdkAgent(options: RunAiSdkAgentOptions): Promise<AiSdkAgentResult> {
  const { tracer, functionId = "agent-run" } = options;
  if (!tracer) return agentRun(options, randomTraceId());

  return tracer.startActiveSpan(functionId, async (span) => {
    try {
      return await agentRun(options, span.spanContext().traceId);
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

async function agentRun(
  {
    model,
    mcp,
    mcpTools,
    messages,
    system,
    maxTokens = 1000,
    maxIterations = 10,
    onToolCall,
    approve,
    tracer,
    functionId = "agent-run",
    maxRetries,
  }: RunAiSdkAgentOptions,
  traceId: string,
): Promise<AiSdkAgentResult> {
  const run: ToolRun = { traceId, approvals: new Map() };
  const denied = new Set<string>();

  const result = await generateText({
    model,
    system,
    messages,
    tools: toAiSdkTools(mcpTools, mcp, run),
    maxOutputTokens: maxTokens,
    ...(maxRetries === undefined ? {} : { maxRetries }),
    // One step = one model call; the loop stops when the model stops calling tools.
    stopWhen: stepCountIs(maxIterations),
    // Called for every tool call before it runs. "approved" / "denied" are decided here,
    // inline (a terminal prompt); "user-approval" would pause the run for a UI instead.
    toolApproval: async ({ toolCall }) => {
      onToolCall?.(toolCall.toolName, toolCall.input);
      const status = approve
        ? await approve({ name: toolCall.toolName, input: toolCall.input })
        : "auto";
      run.approvals.set(toolCall.toolCallId, status);
      if (status === "denied") {
        denied.add(toolCall.toolCallId);
        return { type: "denied", reason: deniedMessage(toolCall.toolName) };
      }
      return status === "approved" ? "approved" : "not-applicable";
    },
    ...(tracer
      ? {
          telemetry: {
            isEnabled: true,
            functionId,
            integrations: new OpenTelemetry({ tracer }),
          },
        }
      : {}),
  });

  const toolCalls = result.steps.flatMap((step) =>
    step.toolCalls.map((call) => {
      const output = step.toolResults.find((r) => r.toolCallId === call.toolCallId);
      const error = step.content.find(
        (part) => part.type === "tool-error" && part.toolCallId === call.toolCallId,
      );
      const isDenied = denied.has(call.toolCallId);
      return {
        name: call.toolName,
        input: call.input,
        isError: isDenied || error !== undefined,
        output: isDenied
          ? deniedMessage(call.toolName)
          : error && "error" in error
            ? errorText(error.error)
            : String(output?.output ?? ""),
        approval: run.approvals.get(call.toolCallId) ?? "auto",
      };
    }),
  );

  const last = result.steps.at(-1);
  const hitLimit = result.steps.length >= maxIterations && last?.finishReason === "tool-calls";

  return {
    answer: hitLimit ? "" : result.text,
    // responseMessages covers every step; result.response.messages is only the last one.
    messages: [...messages, ...result.responseMessages],
    toolCalls,
    usage: {
      inputTokens: result.totalUsage.inputTokens ?? 0,
      outputTokens: result.totalUsage.outputTokens ?? 0,
    },
    iterations: result.steps.length,
    stopReason: stopReasonOf(last, hitLimit),
    traceId: run.traceId,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function randomTraceId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}
