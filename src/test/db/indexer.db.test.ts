import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../../db.js";
import { createDocument, updateDocument } from "../../documents.js";
import type { Embedding, EmbeddingProvider } from "../../embeddings.js";
import { createIndexer } from "../../indexer.js";
import { FakeEmbeddingProvider } from "../fake-embedding-provider.js";

const chunkOptions = { maxChars: 40, overlap: 0 };
const V1 = "First version, paragraph one.\n\nFirst version, paragraph two.";
const V2 = "Second version, paragraph one.\n\nSecond version, paragraph two.";

async function chunkContents(documentId: string): Promise<string[]> {
  const result = await pool.query<{ content: string }>(
    "SELECT content FROM chunks WHERE document_id = $1 ORDER BY chunk_index",
    [documentId],
  );
  return result.rows.map((r) => r.content);
}

/**
 * Fake provider whose next embedBatch call waits until release() is called: lets a test
 * stop one re-index between "read the content" and "write the chunks", deterministically.
 */
class GatedEmbeddingProvider implements EmbeddingProvider {
  readonly modelId = "fake-gated";
  readonly dimensions = 384;
  private readonly inner = new FakeEmbeddingProvider();
  private gate?: { reached: () => void; opened: Promise<void> };
  private release?: () => void;

  /** Arms the gate; resolves when an embedBatch call is waiting at it. */
  arm(): { waiting: Promise<void>; release: () => void } {
    let reached!: () => void;
    const waiting = new Promise<void>((r) => (reached = r));
    const opened = new Promise<void>((r) => (this.release = r));
    this.gate = { reached, opened };
    return { waiting, release: () => this.release!() };
  }

  embed(text: string): Promise<Embedding> {
    return this.inner.embed(text);
  }

  async embedBatch(texts: readonly string[]): Promise<Embedding[]> {
    const gate = this.gate;
    this.gate = undefined;
    if (gate) {
      gate.reached();
      await gate.opened;
    }
    return this.inner.embedBatch(texts);
  }
}

beforeEach(async () => {
  await pool.query("TRUNCATE documents CASCADE");
});

afterAll(async () => {
  await pool.end();
});

describe("indexer with a real database", () => {
  it("writes chunks that match the document", async () => {
    const indexer = createIndexer({ provider: new FakeEmbeddingProvider(), chunkOptions });
    await createDocument("a.md", V1);

    const result = await indexer.indexDocument("a.md");

    expect(result.status).toBe("indexed");
    expect(await chunkContents("a.md")).toEqual([
      "First version, paragraph one.",
      "First version, paragraph two.",
    ]);
  });

  it("a slow re-index of old content does not overwrite chunks of newer content", async () => {
    const gated = new GatedEmbeddingProvider();
    const indexer = createIndexer({ provider: gated, chunkOptions });
    await createDocument("race.md", V1);

    // Re-index #1 reads V1, then stops before writing (e.g. the model is slow).
    const gate = gated.arm();
    const slow = indexer.indexDocument("race.md");
    await gate.waiting;

    // Meanwhile the document is edited and re-index #2 runs to completion with V2.
    await updateDocument("race.md", "First", "Second");
    await indexer.indexDocument("race.md");
    expect(await chunkContents("race.md")).toEqual(V2.split("\n\n"));

    // #1 finishes last: it must notice its content is outdated and leave V2's chunks alone.
    gate.release();
    expect((await slow).status).toBe("superseded");
    expect(await chunkContents("race.md")).toEqual(V2.split("\n\n"));
  });

  it("concurrent re-indexes of one document don't conflict", async () => {
    const indexer = createIndexer({ provider: new FakeEmbeddingProvider(), chunkOptions });
    await createDocument("busy.md", V1);
    await indexer.indexDocument("busy.md");
    await updateDocument("busy.md", "First", "Second");

    const results = await Promise.all(
      Array.from({ length: 8 }, () => indexer.indexDocument("busy.md")),
    );

    // Without the row lock, two DELETE + INSERT transactions collide on
    // UNIQUE (document_id, chunk_index) and one fails with a duplicate key error.
    expect(results.every((r) => r.status !== "superseded")).toBe(true);
    expect(await chunkContents("busy.md")).toEqual(V2.split("\n\n"));
  });

  it("skips a document whose content and index config didn't change", async () => {
    const indexer = createIndexer({ provider: new FakeEmbeddingProvider(), chunkOptions });
    await createDocument("same.md", V1);

    expect((await indexer.indexDocument("same.md")).status).toBe("indexed");
    expect((await indexer.indexDocument("same.md")).status).toBe("unchanged");

    await updateDocument("same.md", "First", "Second");
    expect((await indexer.indexDocument("same.md")).status).toBe("indexed");
  });

  it("re-indexes when the chunk options change, even if the content didn't", async () => {
    const provider = new FakeEmbeddingProvider();
    await createDocument("opts.md", V1);
    await createIndexer({ provider, chunkOptions }).indexDocument("opts.md");

    const wider = createIndexer({ provider, chunkOptions: { maxChars: 400, overlap: 0 } });

    expect((await wider.indexDocument("opts.md")).status).toBe("indexed");
    expect(await chunkContents("opts.md")).toEqual([V1]);
  });

  it("force re-indexes an unchanged document", async () => {
    const indexer = createIndexer({ provider: new FakeEmbeddingProvider(), chunkOptions });
    await createDocument("force.md", V1);
    await indexer.indexDocument("force.md");

    expect((await indexer.indexDocument("force.md", { force: true })).status).toBe("indexed");
  });

  it("throws for a missing document", async () => {
    const indexer = createIndexer({ provider: new FakeEmbeddingProvider(), chunkOptions });

    await expect(indexer.indexDocument("nope.md")).rejects.toThrow(/does not exist/);
  });

  it("reports superseded when the document is deleted mid-index", async () => {
    const gated = new GatedEmbeddingProvider();
    const indexer = createIndexer({ provider: gated, chunkOptions });
    await createDocument("gone.md", V1);

    const gate = gated.arm();
    const pending = indexer.indexDocument("gone.md");
    await gate.waiting;
    await pool.query("DELETE FROM documents WHERE id = $1", ["gone.md"]);
    gate.release();

    expect((await pending).status).toBe("superseded");
  });
});
