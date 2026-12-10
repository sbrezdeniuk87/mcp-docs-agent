// Approximate API prices, USD per million tokens (Anthropic first-party, December 2026).
// Only for "what did this eval run cost" estimates; check the pricing page before relying on it.
// Thinking tokens are billed as output tokens and are already included in usage.output_tokens.
const PRICES: Record<string, { input: number; output: number }> = {
  // Haiku 5.5: prompts up to 100K tokens (our requests are far below that).
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export type Usage = { inputTokens: number; outputTokens: number };

/** Cost in USD, or null for a model without a known price. */
export function costUsd(model: string, usage: Usage): number | null {
  const price = PRICES[model];
  if (!price) return null;
  return (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
}
