// Answer-quality eval: generate answers, then grade them.
// 1. Runs every question of evals/answers.json through the same agent loop as the chat
//    (runAgent + real MCP server + Claude) and saves answers, tool calls and usage.
// 2. Grades the saved run: code-based graders + LLM judge (grade-run.ts). Grading only
//    reads the saved file, so `npm run eval:grade` can re-grade it without new answers.
//
//   npm run eval:answers                          # all questions, no system prompt
//   npm run eval:answers -- --system              # with src/prompts/system.ts
//   npm run eval:answers -- --only q01,q29        # a few questions
//   npm run eval:answers -- --tag no-answer       # questions with this tag
//   npm run eval:answers -- --no-judge            # code graders only (cheap)
//   npm run eval:answers -- --model claude-sonnet-5-5 --label sonnet
//
// Composition root, not the MCP server: console.log is fine here.
import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { basename } from "node:path";
import { parseArgs } from "node:util";

import { MCPClient } from "../client.js";
import { DEFAULT_AGENT_MODEL, runAgent, toAnthropicTools } from "../agent.js";
import { SYSTEM_PROMPT } from "../prompts/system.js";
import { loadAnswerDataset, type AnswerEvalItem } from "./answer-dataset.js";
import type { AnswerRunItem } from "./answer-grading.js";
import { gradeAndSave, type SavedAnswerRun } from "./grade-run.js";
import { createJudge, DEFAULT_JUDGE_MODEL } from "./judge.js";
import { saveResult, toPositiveInt } from "./run-utils.js";
import type { AgentTracer } from "../tracing/agent-tracer.js";
import { initTracing } from "../tracing/init.js";

function parseCli() {
  const { values } = parseArgs({
    options: {
      model: { type: "string", default: DEFAULT_AGENT_MODEL },
      "max-iterations": { type: "string", default: "10" },
      "max-tokens": { type: "string", default: "1000" },
      only: { type: "string" },
      tag: { type: "string" },
      label: { type: "string" },
      system: { type: "boolean", default: false },
      "no-judge": { type: "boolean", default: false },
      "judge-model": { type: "string", default: DEFAULT_JUDGE_MODEL },
    },
  });

  return {
    model: values.model,
    maxIterations: toPositiveInt(values["max-iterations"], "--max-iterations"),
    maxTokens: toPositiveInt(values["max-tokens"], "--max-tokens"),
    only: values.only ? values.only.split(",").map((id) => id.trim()) : null,
    tag: values.tag ?? null,
    label: values.label ?? (values.system ? "system-prompt" : "baseline"),
    // The prompt text itself goes into the result file, so a run documents what it tested.
    system: values.system ? SYSTEM_PROMPT : null,
    noJudge: values["no-judge"],
    judgeModel: values["judge-model"],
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
  deps: { anthropic: Anthropic; mcp: MCPClient; tools: Anthropic.Tool[]; tracer: AgentTracer },
  options: Options,
  sessionId: string,
): Promise<AnswerRunItem> {
  const started = Date.now();
  try {
    // Fresh history per question: no state leaks from one question into the next.
    const result = await runAgent({
      ...deps,
      model: options.model,
      maxTokens: options.maxTokens,
      maxIterations: options.maxIterations,
      ...(options.system ? { system: options.system } : {}),
      messages: [{ role: "user", content: item.question }],
      // The whole eval run is one Langfuse session; each question is one trace, filterable
      // by the run label and the dataset tags. Judge scores are attached to it later.
      trace: {
        name: "answer-eval",
        sessionId,
        tags: ["eval", options.label, ...item.tags],
        metadata: { questionId: item.id, label: options.label, model: options.model },
      },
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
      traceId: result.traceId,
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
  const tools =
    r.toolCalls.map((c) => (c.isError ? `${c.name}!` : c.name)).join(", ") || "no tools";
  const status = r.error ? `ERROR ${r.error}` : r.stopReason;
  const preview = r.answer.replace(/\s+/g, " ").slice(0, 90);
  console.log(
    `[${String(index + 1).padStart(2)}/${total}] ${r.id} ${status} | ${r.iterations} calls | ${tools} | ` +
      `${r.usage.inputTokens}+${r.usage.outputTokens} tok | ${(r.durationMs / 1000).toFixed(1)}s`,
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
  // eval:answers` builds first. MCP_SERVER_URL evaluates a deployed server instead.
  const { client: mcp, target } = MCPClient.fromEnv();
  console.log(`Server: ${target}`);
  const tracing = initTracing();

  const startedAt = new Date().toISOString();
  const sessionId = `eval-${options.label}-${startedAt}`;
  const results: AnswerRunItem[] = [];

  try {
    await mcp.connect();
    const tools = toAnthropicTools(await mcp.listTools());
    console.log(
      `Model ${options.model}, ${items.length} questions, maxIterations ${options.maxIterations}, ` +
        `system prompt ${options.system ? "on" : "off"}, ` +
        `tracing ${tracing.enabled ? `on (session ${sessionId})` : "off"}\n`,
    );

    // Sequential on purpose: predictable rate-limit behaviour and readable progress;
    // 31 questions take a couple of minutes.
    for (const [index, item] of items.entries()) {
      const result = await runItem(
        item,
        { anthropic, mcp, tools, tracer: tracing.tracer },
        options,
        sessionId,
      );
      results.push(result);
      printItem(result, index, items.length);
    }
  } finally {
    await mcp.close();
    await tracing.shutdown();
  }

  const summary = summarize(results);
  console.log("\nSummary", summary);

  const run: SavedAnswerRun = {
    kind: "answer-run",
    startedAt,
    label: options.label,
    options,
    results,
  };
  // Save before grading: if the judge fails, the paid-for answers are already on disk.
  const path = await saveResult(startedAt, `answers_${options.label}`, { ...run, summary });
  console.log(`
Saved ${path}`);

  const judge = options.noJudge ? null : createJudge({ anthropic, model: options.judgeModel });
  await gradeAndSave({ run, sourceRun: basename(path), judge });
}

try {
  await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
