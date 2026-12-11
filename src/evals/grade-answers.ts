// Re-grade a saved answer run without generating the answers again.
//
//   npm run eval:grade -- evals/results/<ts>_answers_baseline.json
//   npm run eval:grade -- <file> --judge-model claude-sonnet-5-5
//   npm run eval:grade -- <file> --no-judge          # code graders only, free
import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";

import { createJudge, DEFAULT_JUDGE_MODEL } from "./judge.js";
import { gradeAndSave, type SavedAnswerRun } from "./grade-run.js";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "judge-model": { type: "string", default: DEFAULT_JUDGE_MODEL },
      "no-judge": { type: "boolean", default: false },
    },
  });
  const file = positionals[0];
  if (!file)
    throw new Error(
      "Usage: npm run eval:grade -- <answers run file> [--judge-model m] [--no-judge]",
    );

  const run = JSON.parse(await readFile(file, "utf8")) as SavedAnswerRun;
  if (run.kind !== "answer-run")
    throw new Error(`${file} is not an answer run (kind=${String(run.kind)})`);
  // Runs saved before the system-prompt option existed had no system prompt.
  run.options.system ??= null;

  const judge = values["no-judge"]
    ? null
    : createJudge({ anthropic: new Anthropic({ maxRetries: 4 }), model: values["judge-model"] });
  await gradeAndSave({ run, sourceRun: basename(file), judge });
}

try {
  await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
