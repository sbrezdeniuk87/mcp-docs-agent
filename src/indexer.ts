import { chunkText, type ChunkOptions } from "./chunker.js";
import { replaceChunks } from "./chunks.js";
import { getDocument } from "./documents.js";
import type { EmbeddingProvider } from "./embeddings.js";

export interface IndexerDeps {
  provider: EmbeddingProvider;
  chunkOptions: ChunkOptions;
}

export type Indexer = ReturnType<typeof createIndexer>;

/**
 * Builds the indexing service. Dependencies are passed in (not imported), so
 * tests can use FakeEmbeddingProvider and small chunk sizes, and only the
 * entry point (index.ts) knows which embedding model is actually used.
 */
export function createIndexer({ provider, chunkOptions }: IndexerDeps) {
  return {
    /**
     * Re-chunks and re-embeds one document, replacing its old chunks.
     * Returns the number of chunks written. An empty document gets 0 chunks,
     * which also removes any stale ones.
     */
    async indexDocument(documentId: string): Promise<number> {
      const content = await getDocument(documentId);
      if (content === null) {
        // Callers index right after creating/updating the document, so a
        // missing one means a bug or a concurrent delete: fail loudly.
        throw new Error(`indexDocument: document "${documentId}" does not exist`);
      }

      const chunks = chunkText(content, chunkOptions);
      const embeddings = await provider.embedBatch(chunks);
      await replaceChunks(documentId, chunks, embeddings);

      return chunks.length;
    },
  };
}
