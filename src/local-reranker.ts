import {
  AutoModelForSequenceClassification,
  AutoTokenizer,
  env,
  LogLevel,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from "@huggingface/transformers";
import type { Reranker } from "./reranker.js";

// Keep stdout clean for the MCP stdio protocol (same as the embedding provider).
env.logLevel = LogLevel.ERROR;

/** MS MARCO cross-encoder: 22M parameters, trained on Bing query–passage relevance. */
export const DEFAULT_RERANK_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2";

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Cross-encoder re-ranker running locally via transformers.js (ONNX), no API calls. */
export class LocalCrossEncoderReranker implements Reranker {
  private loaded?: Promise<{ tokenizer: PreTrainedTokenizer; model: PreTrainedModel }>;

  constructor(private readonly model: string = DEFAULT_RERANK_MODEL) {}

  async score(query: string, passages: readonly string[]): Promise<number[]> {
    if (passages.length === 0) return [];
    const { tokenizer, model } = await this.load();

    // One batch: every pair is (query, passage); truncation keeps long passages within
    // the model's 512-token window.
    const inputs = tokenizer(
      passages.map(() => query),
      { text_pair: [...passages], padding: true, truncation: true },
    );
    const { logits } = await model(inputs);
    // One logit per pair; sigmoid maps it to 0..1 without changing the order.
    return (logits.tolist() as number[][]).map(([logit]) => sigmoid(logit!));
  }

  /** Lazy, shared, retried on failure: same pattern as LocalEmbeddingProvider. */
  private load() {
    this.loaded ??= Promise.all([
      AutoTokenizer.from_pretrained(this.model),
      AutoModelForSequenceClassification.from_pretrained(this.model),
    ])
      .then(([tokenizer, model]) => ({ tokenizer, model }))
      .catch((err: unknown) => {
        this.loaded = undefined;
        throw err;
      });
    return this.loaded;
  }
}
