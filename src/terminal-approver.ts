// Human-in-the-loop prompt for the terminal chats (hand-rolled and AI SDK).
import type * as readline from "node:readline/promises";
import type { ApproveToolCall, McpTool } from "./agent.js";
import { needsApproval } from "./tool-policy.js";

/**
 * Asks in the terminal before any tool that isn't declared read-only by the server
 * (MCP annotations). Unknown tools need approval too: fail closed.
 */
export function createTerminalApprover(
  rl: readline.Interface,
  mcpTools: McpTool[],
): ApproveToolCall {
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
