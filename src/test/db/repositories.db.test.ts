import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { checkDb, pool } from "../../db.js";
import { getChunkStats, replaceChunks, searchChunks, searchChunksFullText } from "../../chunks.js";
import { createDocument, getDocument, updateDocument, deleteDocument } from "../../documents.js";
import { toOrTsQuery } from "../../ranking.js";
import { FakeEmbeddingProvider } from "../fake-embedding-provider.js";

const provider = new FakeEmbeddingProvider();

async function storeChunks(documentId: string, chunks: string[]) {
  const content = chunks.join("\n\n");
  await createDocument(documentId, content);
  return replaceChunks({
    documentId,
    sourceContent: content,
    fingerprint: "test",
    chunks,
    embeddings: await provider.embedBatch(chunks),
  });
}

beforeEach(async () => {
  await pool.query("TRUNCATE documents CASCADE");
});

afterAll(async () => {
  await pool.end();
});

describe("checkDb", () => {
  it("accepts the migrated schema", async () => {
    await expect(checkDb()).resolves.toBeUndefined();
  });
});

describe("replaceChunks", () => {
  it("stores chunks in order with their fingerprint", async () => {
    expect(await storeChunks("a.md", ["alpha", "beta", "gamma"])).toBe("replaced");

    const rows = await pool.query<{ chunk_index: number; content: string }>(
      "SELECT chunk_index, content FROM chunks WHERE document_id = 'a.md' ORDER BY chunk_index",
    );
    expect(rows.rows).toEqual([
      { chunk_index: 0, content: "alpha" },
      { chunk_index: 1, content: "beta" },
      { chunk_index: 2, content: "gamma" },
    ]);
    const doc = await pool.query("SELECT index_fingerprint FROM documents WHERE id = 'a.md'");
    expect(doc.rows[0].index_fingerprint).toBe("test");
  });

  it("replaces old chunks, and zero chunks removes them all", async () => {
    await storeChunks("a.md", ["alpha", "beta", "gamma"]);

    const content = (await getDocument("a.md"))!;
    await replaceChunks({
      documentId: "a.md",
      sourceContent: content,
      fingerprint: "empty",
      chunks: [],
      embeddings: [],
    });

    expect((await getChunkStats()).chunks).toBe(0);
  });

  it("writes nothing when the content no longer matches", async () => {
    await storeChunks("a.md", ["alpha"]);

    const result = await replaceChunks({
      documentId: "a.md",
      sourceContent: "an older version",
      fingerprint: "stale",
      chunks: ["older"],
      embeddings: await provider.embedBatch(["older"]),
    });

    expect(result).toBe("superseded");
    const rows = await pool.query("SELECT content FROM chunks WHERE document_id = 'a.md'");
    expect(rows.rows).toEqual([{ content: "alpha" }]);
  });

  it("rejects a chunk / embedding count mismatch", async () => {
    await createDocument("a.md", "x");
    await expect(
      replaceChunks({
        documentId: "a.md",
        sourceContent: "x",
        fingerprint: "f",
        chunks: ["x"],
        embeddings: [],
      }),
    ).rejects.toThrow(/1 chunks but 0 embeddings/);
  });

  it("deleting a document deletes its chunks (ON DELETE CASCADE)", async () => {
    await storeChunks("a.md", ["alpha", "beta"]);
    expect(await deleteDocument("a.md")).toBe(true);
    expect((await getChunkStats()).chunks).toBe(0);
  });
});

describe("searchChunks", () => {
  it("ranks the chunk with the identical vector first, score ~1", async () => {
    await storeChunks("a.md", ["alpha", "beta"]);
    await storeChunks("b.md", ["gamma"]);

    const matches = await searchChunks(await provider.embed("gamma"), 3);

    expect(matches).toHaveLength(3);
    expect(matches[0]).toMatchObject({ documentId: "b.md", chunkIndex: 0, content: "gamma" });
    expect(matches[0].score).toBeCloseTo(1, 5);
    expect(matches[1].score).toBeLessThan(matches[0].score);
  });

  it("returns at most k matches, and none on an empty index", async () => {
    expect(await searchChunks(await provider.embed("x"), 5)).toEqual([]);
    await storeChunks("a.md", ["alpha", "beta", "gamma"]);
    expect(await searchChunks(await provider.embed("x"), 2)).toHaveLength(2);
  });
});

describe("searchChunksFullText", () => {
  it("finds chunks by stemmed words, best rank first", async () => {
    await storeChunks("a.md", ["Passwords must be rotated every 90 days.", "Lunch is at noon."]);
    await storeChunks("b.md", ["Rotate the password; password rotation is mandatory."]);

    const matches = await searchChunksFullText(toOrTsQuery("password rotation"), 5);

    expect(matches.map((m) => m.documentId)).toEqual(["b.md", "a.md"]);
    expect(matches.every((m) => !m.content.startsWith("Lunch"))).toBe(true);
  });

  it("treats tsquery syntax in the question as plain words", async () => {
    await storeChunks("a.md", ["alpha & beta"]);
    await expect(searchChunksFullText(toOrTsQuery("alpha & !beta :* ("), 5)).resolves.toHaveLength(
      1,
    );
  });
});

describe("documents repository", () => {
  it("createDocument doesn't overwrite an existing id", async () => {
    expect(await createDocument("a.md", "one")).toBe(true);
    expect(await createDocument("a.md", "two")).toBe(false);
    expect(await getDocument("a.md")).toBe("one");
  });

  it("updateDocument matches literally, not as a LIKE pattern", async () => {
    await createDocument("a.md", "discount 50% off");

    expect(await updateDocument("a.md", "5_%", "x")).toBe("text_not_found");
    expect(await updateDocument("a.md", "50%", "60%")).toBe("updated");
    expect(await getDocument("a.md")).toBe("discount 60% off");
    expect(await updateDocument("nope.md", "a", "b")).toBe("document_not_found");
  });
});
