// Interactive REPL on the AI SDK agent: same server, model, system prompt, approval and
// tracing as src/chat.ts, so the two can be compared side by side.
//   npm run chat:ai-sdk
import "dotenv/config";
import { createAnthropic } from "@ai-sdk/anthropic";
import type { ModelMessage } from "ai";
import { randomUUID } from "node:crypto";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { DEFAULT_AGENT_MODEL } from "../../agent.js";
import { MCPClient } from "../../client.js";
import { SYSTEM_PROMPT } from "../../prompts/system.js";
import { createTerminalApprover } from "../../terminal-approver.js";
import { initTracing } from "../../tracing/init.js";
import { withTraceAttributes } from "../../tracing/langfuse-tracer.js";
import { runAiSdkAgent } from "./agent.js";

const MAX_ITERATIONS = 10;

async function main() {
  const model = createAnthropic()(DEFAULT_AGENT_MODEL);
  const { client: mcp, target } = MCPClient.fromEnv();
  const tracing = initTracing();
  const sessionId = `chat-${randomUUID()}`;
  console.log(
    tracing.enabled
      ? `Tracing to Langfuse, session ${sessionId}`
      : "Tracing off (set LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY to enable)",
  );
  console.log(`Agent: Vercel AI SDK. Server: ${target}\n`);
  const rl = readline.createInterface({ input, output });

  try {
    await mcp.connect();
    const mcpTools = await mcp.listTools();
    const approve = createTerminalApprover(rl, mcpTools);
    let history: ModelMessage[] = [];

    while (true) {
      const question = (await rl.question("You: ")).trim();

      if (!question) continue;
      if (question === "exit") break;

      try {
        const result = await withTraceAttributes(
          { name: "chat-turn", sessionId, tags: ["chat", "ai-sdk"] },
          () =>
            runAiSdkAgent({
              model,
              mcp,
              mcpTools,
              system: SYSTEM_PROMPT,
              maxIterations: MAX_ITERATIONS,
              messages: [...history, { role: "user", content: question }],
              onToolCall: (name, args) => console.log(`  → ${name}(${JSON.stringify(args)})`),
              approve,
              functionId: "chat-turn",
              ...(tracing.otelTracer ? { tracer: tracing.otelTracer } : {}),
            }),
        );

        if (result.stopReason === "max_iterations") {
          console.log(
            `\n(agent gave up after ${MAX_ITERATIONS} steps, question not added to history)\n`,
          );
          continue;
        }
        history = result.messages;

        const denied = result.toolCalls.filter((call) => call.approval === "denied").length;
        const errors = result.toolCalls.filter((c) => c.isError).length - denied;
        console.log(`\nClaude: ${result.answer}\n`);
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
