// Answer-quality eval runner, step 1 of 2: GENERATE answers.
// Runs every question of evals/answers.json through the same agent loop as the chat
// (runAgent + real MCP server + Claude) and saves answers, tool calls and usage.
// Grading (code-based graders, LLM judge) reads the saved file, so answers can be
// re-graded without paying for generation again.
//
//   npm run eval:answers                          # all questions
//   npm run eval:answers -- --only q01,q29        # a few questions
//   npm run eval:answers -- --tag no-answer       # questions with this tag
//   npm run eval:answers -- --model claude-sonnet-5-5 --label sonnet
//
// Composition root, not the MCP server: console.log is fine here.
import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { parseArgs } from "node:util";

import { MCPClient } from "../client.js";
import { DEFAULT_AGENT_MODEL, runAgent, toAnthropicTools, type ToolCallRecord } from "../agent.js";
import { loadAnswerDataset, type AnswerEvalItem } from "./answer-dataset.js";
import { saveResult, toPositiveInt } from "./run-utils.js";

export type AnswerRunItem = AnswerEvalItem & {
  answer: string;
  stopReason: string;
  iterations: number;
  toolCalls: ToolCallRecord[];
  usage: { inputTokens: number; outputTokens: number };
  durationMs: number;
  /** Set when the run itself failed (API error etc.): a broken run, not a bad answer. */
  error: string | null;
};

function parseCli() {
  const { values } = parseArgs({
    options: {
      model: { type: "string", default: DEFAULT_AGENT_MODEL },
      "max-iterations": { type: "string", default: "10" },
      "max-tokens": { type: "string", default: "1000" },
      only: { type: "string" },
      tag: { type: "string" },
      label: { type: "string" },
    },
  });

  return {
    model: values.model,
    maxIterations: toPositiveInt(values["max-iterations"], "--max-iterations"),
    maxTokens: toPositiveInt(values["max-tokens"], "--max-tokens"),
    only: values.only ? values.only.split(",").map((id) => id.trim()) : null,
    tag: values.tag ?? null,
    label: values.label ?? "baseline",
  };
}

type Options = ReturnType<typeof parseCli>;

function selectItems(dataset: AnswerEvalItem[], options: Options): AnswerEvalItem[] {
  let items = dataset;
  if (options.only) {
    const unknown = options.only.filter((id) => !dataset.some((item) => item.id === id));
    if (unknown.length > 0) throw new Error(`Unknown question ids: ${unknown.join(", ")}`);
    items = items.filter((item) => options.only!.includes(item.id));
  }
  if (options.tag) {
    items = items.filter((item) => item.tags.includes(options.tag!));
  }
  if (items.length === 0) throw new Error("No questions selected");
  return items;
}

async function runItem(
  item: AnswerEvalItem,
  deps: { anthropic: Anthropic; mcp: MCPClient; tools: Anthropic.Tool[] },
  options: Options
): Promise<AnswerRunItem> {
  const started = Date.now();
  try {
    // Fresh history per question: no state leaks from one question into the next.
    const result = await runAgent({
      ...deps,
      model: options.model,
      maxTokens: options.maxTokens,
      maxIterations: options.maxIterations,
      messages: [{ role: "user", content: item.question }],
    });
    return {
      ...item,
      answer: result.answer,
      stopReason: result.stopReason,
      iterations: result.iterations,
      toolCalls: result.toolCalls,
      usage: result.usage,
      durationMs: Date.now() - started,
      error: null,
    };
  } catch (err) {
    // One failed question must not throw away the answers already paid for.
    return {
      ...item,
      answer: "",
      stopReason: "error",
      iterations: 0,
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function printItem(r: AnswerRunItem, index: number, total: number): void {
  const tools = r.toolCalls.map((c) => (c.isError ? `${c.name}!` : c.name)).join(", ") || "no tools";
  const status = r.error ? `ERROR ${r.error}` : r.stopReason;
  const preview = r.answer.replace(/\s+/g, " ").slice(0, 90);
  console.log(
    `[${String(index + 1).padStart(2)}/${total}] ${r.id} ${status} | ${r.iterations} calls | ${tools} | ` +
      `${r.usage.inputTokens}+${r.usage.outputTokens} tok | ${(r.durationMs / 1000).toFixed(1)}s`
  );
  console.log(`         ${preview}${r.answer.length > 90 ? "…" : ""}`);
}

function summarize(results: AnswerRunItem[]) {
  const stopReasons: Record<string, number> = {};
  for (const r of results) stopReasons[r.stopReason] = (stopReasons[r.stopReason] ?? 0) + 1;

  return {
    questions: results.length,
    errors: results.filter((r) => r.error).length,
    stopReasons,
    toolCalls: results.reduce((n, r) => n + r.toolCalls.length, 0),
    toolErrors: results.reduce((n, r) => n + r.toolCalls.filter((c) => c.isError).length, 0),
    inputTokens: results.reduce((n, r) => n + r.usage.inputTokens, 0),
    outputTokens: results.reduce((n, r) => n + r.usage.outputTokens, 0),
    totalSeconds: Number((results.reduce((n, r) => n + r.durationMs, 0) / 1000).toFixed(1)),
  };
}

async function main() {
  const options = parseCli();
  const items = selectItems(await loadAnswerDataset(), options);

  // The SDK retries 429/5xx with backoff; a few more retries than the default help a
  // sequential run survive short rate-limit bursts.
  const anthropic = new Anthropic({ maxRetries: 4 });
  // Same server binary as the chat: the eval measures what users get. `npm run
  // eval:answers` builds first. The server re-indexes all documents on start.
  const mcp = new MCPClient("node", ["dist/index.js"]);

  const startedAt = new Date().toISOString();
  const results: AnswerRunItem[] = [];

  try {
    await mcp.connect();
    const tools = toAnthropicTools(await mcp.listTools());
    console.log(`Model ${options.model}, ${items.length} questions, maxIterations ${options.maxIterations}\n`);

    // Sequential on purpose: predictable rate-limit behaviour and readable progress;
    // 31 questions take a couple of minutes.
    for (const [index, item] of items.entries()) {
      const result = await runItem(item, { anthropic, mcp, tools }, options);
      results.push(result);
      printItem(result, index, items.length);
    }
  } finally {
    await mcp.close();
  }

  const summary = summarize(results);
  console.log("\nSummary", summary);

  const path = await saveResult(startedAt, `answers_${options.label}`, {
    kind: "answer-run",
    startedAt,
    label: options.label,
    options,
    summary,
    results,
  });
  console.log(`\nSaved ${path}`);
}

try {
  await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
