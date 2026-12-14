import { env, LogLevel, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { DEFAULT_EMBEDDING_MODEL, type Embedding, type EmbeddingProvider } from "./embeddings.js";

// The library prints info/debug messages with console.log (stdout), which
// would corrupt the MCP stdio protocol. Keep only errors (console.error).
env.logLevel = LogLevel.ERROR;

export { DEFAULT_EMBEDDING_MODEL };

/** Runs a sentence-transformers model locally via transformers.js (ONNX). */
export class LocalEmbeddingProvider implements EmbeddingProvider {
  private extractorPromise?: Promise<FeatureExtractionPipeline>;

  constructor(
    readonly modelId: string = DEFAULT_EMBEDDING_MODEL,
    readonly dimensions: number = 384,
  ) {}

  async embed(text: string): Promise<Embedding> {
    const [vector] = await this.embedBatch([text]);
    return vector;
  }

  async embedBatch(texts: readonly string[]): Promise<Embedding[]> {
    if (texts.length === 0) {
      return [];
    }

    const extractor = await this.getExtractor();
    // Copy: the library types its input as a mutable string[].
    const output = await extractor([...texts], { pooling: "mean", normalize: true });
    const vectors = output.tolist() as Embedding[];

    const actual = vectors[0].length;
    if (actual !== this.dimensions) {
      throw new Error(
        `Model "${this.modelId}" returned ${actual}-dim vectors, expected ${this.dimensions}`,
      );
    }
    return vectors;
  }

  /**
   * Lazily loads the model once. The Promise (not the result) is cached so
   * concurrent callers share one load; on failure the cache is cleared so the
   * next call retries instead of failing forever.
   */
  private getExtractor(): Promise<FeatureExtractionPipeline> {
    this.extractorPromise ??= (
      pipeline("feature-extraction", this.modelId) as Promise<FeatureExtractionPipeline>
    ).catch((err: unknown) => {
      this.extractorPromise = undefined;
      throw err;
    });
    return this.extractorPromise;
  }
}
