// Model-based grader (LLM as judge): faithfulness, correctness, refusal.
import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

import type { ToolCallRecord } from "../agent.js";
import { buildJudgeUserMessage, JUDGE_SYSTEM_PROMPT } from "./prompts/judge-prompt.js";

// Stronger than the agent (Haiku): a judge weaker than the model it grades misses
// the mistakes it would make itself.
export const DEFAULT_JUDGE_MODEL = "claude-opus-5-5";

// Reasoning comes first so the model writes its analysis before committing to scores.
export const judgeVerdictSchema = z.object({
  reasoning: z.string(),
  faithfulness: z.number().int().min(1).max(5),
  correctness: z.number().int().min(1).max(5),
  refused: z.boolean(),
});

export type JudgeVerdict = z.infer<typeof judgeVerdictSchema>;

export type JudgeResult =
  | { verdict: JudgeVerdict; usage: { inputTokens: number; outputTokens: number }; error: null }
  | { verdict: null; usage: { inputTokens: number; outputTokens: number }; error: string };

export type JudgeableRun = {
  question: string;
  expectedFacts: string[];
  answer: string;
  toolCalls: ToolCallRecord[];
};

/** What the agent saw: outputs of successful tool calls. Failed calls carry no evidence. */
export function retrievedText(toolCalls: ToolCallRecord[]): string[] {
  return toolCalls.filter((call) => !call.isError && call.output.trim()).map((call) => call.output);
}

export function createJudge({
  anthropic,
  model = DEFAULT_JUDGE_MODEL,
}: {
  anthropic: Anthropic;
  model?: string;
}) {
  return {
    model,
    async judge(run: JudgeableRun): Promise<JudgeResult> {
      const response = await anthropic.messages.parse({
        model,
        max_tokens: 16000,
        // Medium effort: the rubric is explicit; the task is reading, not open-ended reasoning.
        output_config: { effort: "medium", format: zodOutputFormat(judgeVerdictSchema) },
        system: JUDGE_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: buildJudgeUserMessage({
              question: run.question,
              expectedFacts: run.expectedFacts,
              retrievedText: retrievedText(run.toolCalls),
              answer: run.answer,
            }),
          },
        ],
      });

      const usage = {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      };
      // No server-side model fallback on purpose: a different model silently grading
      // some items would make scores incomparable. A refusal is recorded instead.
      if (response.stop_reason !== "end_turn" || !response.parsed_output) {
        return {
          verdict: null,
          usage,
          error: `judge stopped with ${response.stop_reason}, no parsed verdict`,
        };
      }
      return { verdict: response.parsed_output, usage, error: null };
    },
  };
}

export type Judge = ReturnType<typeof createJudge>;
