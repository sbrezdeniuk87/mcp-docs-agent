import { createHash } from "node:crypto";
import { chunkText, type ChunkOptions } from "./chunker.js";
import { replaceChunks } from "./chunks.js";
import { getIndexState } from "./documents.js";
import type { EmbeddingProvider } from "./embeddings.js";

export interface IndexerDeps {
  provider: EmbeddingProvider;
  chunkOptions: ChunkOptions;
}

export type Indexer = ReturnType<typeof createIndexer>;

/**
 * indexed: chunks rewritten from the current content.
 * unchanged: content and index config match the stored fingerprint, nothing done.
 * superseded: the document changed or was deleted while it was being embedded; nothing
 *   written (the newer re-index owns it).
 */
export type IndexStatus = "indexed" | "unchanged" | "superseded";

export interface IndexResult {
  status: IndexStatus;
  /** Chunks written; 0 unless status is "indexed". */
  chunks: number;
}

export interface IndexConfig {
  modelId: string;
  dimensions: number;
  chunkOptions: ChunkOptions;
}

/**
 * What the chunks of a document depend on: its content and the index config. Hashing the
 * config too means a new embedding model or chunk size re-indexes everything on the next
 * start, while plain restarts skip unchanged documents. Bump `v` when chunking logic itself
 * changes in a way the options don't capture.
 */
export function indexFingerprint(content: string, config: IndexConfig): string {
  const { maxChars, overlap, overlapBoundary = "char" } = config.chunkOptions;
  const key = JSON.stringify({
    v: 1,
    model: config.modelId,
    dimensions: config.dimensions,
    chunk: { maxChars, overlap, overlapBoundary },
  });
  return createHash("sha256").update(key).update("\0").update(content).digest("hex");
}

/**
 * Builds the indexing service. Dependencies are passed in (not imported), so
 * tests can use FakeEmbeddingProvider and small chunk sizes, and only the
 * entry point (index.ts) knows which embedding model is actually used.
 */
export function createIndexer({ provider, chunkOptions }: IndexerDeps) {
  const config: IndexConfig = {
    modelId: provider.modelId,
    dimensions: provider.dimensions,
    chunkOptions,
  };

  return {
    /**
     * Re-chunks and re-embeds one document, replacing its old chunks, unless they were
     * already built from the same content and config (`force` re-indexes anyway).
     * An empty document gets 0 chunks, which also removes any stale ones.
     * Safe to call concurrently for the same document (see replaceChunks).
     */
    async indexDocument(
      documentId: string,
      { force = false }: { force?: boolean } = {},
    ): Promise<IndexResult> {
      const state = await getIndexState(documentId);
      if (state === null) {
        // Callers index right after creating/updating the document, so a
        // missing one means a bug or a concurrent delete: fail loudly.
        throw new Error(`indexDocument: document "${documentId}" does not exist`);
      }

      const fingerprint = indexFingerprint(state.content, config);
      if (!force && state.indexFingerprint === fingerprint) {
        return { status: "unchanged", chunks: 0 };
      }

      const chunks = chunkText(state.content, chunkOptions);
      const embeddings = await provider.embedBatch(chunks);
      const replaced = await replaceChunks({
        documentId,
        sourceContent: state.content,
        fingerprint,
        chunks,
        embeddings,
      });

      return replaced === "replaced"
        ? { status: "indexed", chunks: chunks.length }
        : { status: "superseded", chunks: 0 };
    },
  };
}
