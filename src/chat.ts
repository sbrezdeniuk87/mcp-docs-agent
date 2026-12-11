// Interactive REPL chat. The agent loop itself lives in agent.ts.
import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { MCPClient } from "./client.js";
import { DEFAULT_AGENT_MODEL, runAgent, toAnthropicTools } from "./agent.js";
import { SYSTEM_PROMPT } from "./prompts/system.js";

const MAX_ITERATIONS = 10;

async function main() {
  const anthropic = new Anthropic();
  const mcp = new MCPClient("node", ["dist/index.js"]);
  const rl = readline.createInterface({ input, output });

  try {
    await mcp.connect();
    const tools = toAnthropicTools(await mcp.listTools());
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
        const errors = result.toolCalls.filter((call) => call.isError).length;
        console.log(`\nClaude: ${result.answer}${truncated}\n`);
        console.log(
          `  (${result.iterations} model calls, ${result.toolCalls.length} tool calls` +
            `${errors ? `, ${errors} failed` : ""}, ` +
            `${result.usage.inputTokens} in / ${result.usage.outputTokens} out tokens)\n`,
        );
      } catch (error) {
        console.error("error", error);
      }
    }
  } finally {
    rl.close();
    await mcp.close();
  }
}

main().catch(console.error);
