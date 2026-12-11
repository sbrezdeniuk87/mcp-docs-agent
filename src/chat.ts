// Interactive REPL chat. The agent loop itself lives in agent.ts.
import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { MCPClient } from "./client.js";
import {
  DEFAULT_AGENT_MODEL,
  runAgent,
  toAnthropicTools,
  type ApproveToolCall,
  type McpTool,
} from "./agent.js";
import { SYSTEM_PROMPT } from "./prompts/system.js";
import { needsApproval } from "./tool-policy.js";
import { initTracing } from "./tracing/init.js";

const MAX_ITERATIONS = 10;

/**
 * Asks in the terminal before any tool that isn't declared read-only by the server
 * (MCP annotations). Unknown tools need approval too: fail closed.
 */
function createTerminalApprover(rl: readline.Interface, mcpTools: McpTool[]): ApproveToolCall {
  const toolsByName = new Map(mcpTools.map((tool) => [tool.name, tool]));

  return async (call) => {
    if (!needsApproval(toolsByName.get(call.name))) return "not_required";

    console.log(`\n  ⚠ ${call.name} wants to change data:`);
    console.log(
      JSON.stringify(call.input, null, 2)
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n"),
    );
    const answer = (await rl.question("  Approve? (y/n) ")).trim().toLowerCase();
    const approved = answer === "y" || answer === "yes";
    console.log(approved ? "  ✓ approved\n" : "  ✗ denied\n");
    return approved ? "approved" : "denied";
  };
}

async function main() {
  const anthropic = new Anthropic();
  const mcp = new MCPClient("node", ["dist/index.js"], MCPClient.serverEnv());
  const tracing = initTracing();
  // One chat session = one Langfuse session: every question of it is grouped together.
  const sessionId = `chat-${randomUUID()}`;
  console.log(
    tracing.enabled
      ? `Tracing to Langfuse, session ${sessionId}`
      : "Tracing off (set LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY to enable)",
  );
  console.log(`Server logs: ${MCPClient.serverEnv().LOG_FILE}\n`);
  const rl = readline.createInterface({ input, output });

  try {
    await mcp.connect();
    const mcpTools = await mcp.listTools();
    const tools = toAnthropicTools(mcpTools);
    const approve = createTerminalApprover(rl, mcpTools);
    let history: Anthropic.MessageParam[] = [];

    while (true) {
      const question = (await rl.question("You: ")).trim();

      if (!question) continue;
      if (question === "exit") break;

      try {
        const result = await runAgent({
          anthropic,
          mcp,
          tools,
          model: DEFAULT_AGENT_MODEL,
          // Chosen by answer evals: faithfulness and citations up, no-answer refusals stable (evals/README.md).
          system: SYSTEM_PROMPT,
          maxIterations: MAX_ITERATIONS,
          messages: [...history, { role: "user", content: question }],
          onToolCall: (name, args) => console.log(`  → ${name}(${JSON.stringify(args)})`),
          approve,
          tracer: tracing.tracer,
          trace: { name: "chat-turn", sessionId, tags: ["chat"] },
        });

        if (result.stopReason === "max_iterations") {
          // History would end with unanswered tool results; drop this turn instead.
          console.log(
            `\n(agent gave up after ${MAX_ITERATIONS} steps, question not added to history)\n`,
          );
          continue;
        }

        // runAgent doesn't mutate its input: history only changes on success,
        // so a failed turn needs no rollback.
        history = result.messages;

        const truncated = result.stopReason === "max_tokens" ? " [truncated: max_tokens]" : "";
        const errors = result.toolCalls.filter(
          (call) => call.isError && call.approval !== "denied",
        ).length;
        const denied = result.toolCalls.filter((call) => call.approval === "denied").length;
        console.log(`\nClaude: ${result.answer}${truncated}\n`);
        console.log(
          `  (${result.iterations} model calls, ${result.toolCalls.length} tool calls` +
            `${errors ? `, ${errors} failed` : ""}${denied ? `, ${denied} denied` : ""}, ` +
            `${result.usage.inputTokens} in / ${result.usage.outputTokens} out tokens, ` +
            `trace ${result.traceId})\n`,
        );
      } catch (error) {
        console.error("error", error);
      }
    }
  } finally {
    rl.close();
    await mcp.close();
    await tracing.shutdown();
  }
}

main().catch(console.error);
