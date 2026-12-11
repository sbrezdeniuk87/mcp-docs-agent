import { describe, it, expect } from "vitest";
import { chunkText, overlapTail } from "../chunker.js";

const options = { maxChars: 100, overlap: 0 };

describe("chunkText", () => {
  it("returns an empty array for empty text", () => {
    expect(chunkText("", options)).toEqual([]);
    expect(chunkText("   \n\n  ", options)).toEqual([]);
  });

  it("returns a single chunk when text fits into maxChars", () => {
    const text = "Short paragraph.\n\nAnother short one.";

    expect(chunkText(text, options)).toEqual(["Short paragraph.\n\nAnother short one."]);
  });

  it("splits paragraphs into several chunks within maxChars", () => {
    const paragraph = "a".repeat(60);
    const text = [paragraph, paragraph, paragraph].join("\n\n");

    const chunks = chunkText(text, options);

    expect(chunks).toHaveLength(3);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(options.maxChars);
    }
  });

  describe("long paragraphs", () => {
    it("splits a paragraph without sentence breaks by characters", () => {
      const text = "a".repeat(250);

      const chunks = chunkText(text, options);

      expect(chunks).toHaveLength(3);
      expect(chunks.every((c) => c.length <= options.maxChars)).toBe(true);
      expect(chunks.join("")).toBe(text);
    });

    it("prefers sentence boundaries over hard character cuts", () => {
      const s1 = "First sentence is about forty chars long.";
      const s2 = "Second sentence is also forty chars long.";
      const s3 = "Third sentence closes this long paragraph.";
      const text = [s1, s2, s3].join(" ");

      expect(chunkText(text, options)).toEqual([`${s1} ${s2}`, s3]);
    });

    it("flushes accumulated short paragraphs before a long one", () => {
      const text = ["Intro.", "b".repeat(150)].join("\n\n");

      const chunks = chunkText(text, options);

      expect(chunks[0]).toBe("Intro.");
      expect(chunks.every((c) => c.length <= options.maxChars)).toBe(true);
    });
  });

  describe("overlap", () => {
    const overlapOptions = { maxChars: 100, overlap: 20 };

    it("starts every chunk with the tail of the previous one", () => {
      const text = "abcdefghij".repeat(30);

      const chunks = chunkText(text, overlapOptions);

      expect(chunks.length).toBeGreaterThan(1);
      for (let i = 1; i < chunks.length; i++) {
        const tail = chunks[i - 1].slice(-overlapOptions.overlap);
        expect(chunks[i].startsWith(tail)).toBe(true);
      }
      expect(chunks.every((c) => c.length <= overlapOptions.maxChars)).toBe(true);
    });

    it("loses no text: dropping the overlap restores the original", () => {
      const text = "abcdefghij".repeat(30);

      const chunks = chunkText(text, overlapOptions);
      const restored =
        chunks[0] +
        chunks
          .slice(1)
          .map((c) => c.slice(overlapOptions.overlap))
          .join("");

      expect(restored).toBe(text);
    });

    it("keeps maxChars when overlapping paragraph chunks", () => {
      const paragraph = "p".repeat(60);
      const text = [paragraph, paragraph, paragraph].join("\n\n");

      const chunks = chunkText(text, overlapOptions);

      expect(chunks).toHaveLength(3);
      expect(chunks.every((c) => c.length <= overlapOptions.maxChars)).toBe(true);
    });
  });

  describe("options validation", () => {
    it("throws when overlap is not smaller than maxChars", () => {
      expect(() => chunkText("text", { maxChars: 100, overlap: 100 })).toThrow(RangeError);
    });

    it("throws for non-positive maxChars or negative overlap", () => {
      expect(() => chunkText("text", { maxChars: 0, overlap: 0 })).toThrow(RangeError);
      expect(() => chunkText("text", { maxChars: 100, overlap: -1 })).toThrow(RangeError);
    });
  });
});

describe("overlapTail", () => {
  const chunk = "Reset links expire. The link is valid for 30 minutes.";

  it("char: exactly the last `overlap` characters, even mid-word", () => {
    expect(overlapTail(chunk, 31, "char")).toBe("e link is valid for 30 minutes.");
  });

  it("word: drops the cut word at the start", () => {
    expect(overlapTail(chunk, 31, "word")).toBe("link is valid for 30 minutes.");
  });

  it("word: keeps the tail whole when the cut falls on a space", () => {
    expect(overlapTail(chunk, 33, "word")).toBe("The link is valid for 30 minutes.");
  });

  it("sentence: starts at the first sentence start inside the tail", () => {
    expect(overlapTail(chunk, 40, "sentence")).toBe("The link is valid for 30 minutes.");
  });

  it("sentence: falls back to word when the tail has no sentence start", () => {
    expect(overlapTail(chunk, 30, "sentence")).toBe("link is valid for 30 minutes.");
  });

  it("never returns a fragment of a single long word", () => {
    expect(overlapTail("x supercalifragilistic", 10, "word")).toBe("");
  });

  it("returns nothing for overlap 0 and the whole chunk when it is shorter", () => {
    expect(overlapTail(chunk, 0, "word")).toBe("");
    expect(overlapTail("short", 50, "word")).toBe("short");
  });
});

describe("chunkText with overlapBoundary", () => {
  const sentences = Array.from(
    { length: 12 },
    (_, i) => `Sentence number ${i} talks about topic ${i}.`,
  ).join(" ");

  it.each(["word", "sentence"] as const)(
    "%s: every chunk starts at a word start and stays within maxChars",
    (overlapBoundary) => {
      const chunks = chunkText(sentences, { maxChars: 120, overlap: 30, overlapBoundary });

      expect(chunks.length).toBeGreaterThan(1);
      for (const c of chunks) {
        expect(c.length).toBeLessThanOrEqual(120);
        // Every chunk starts with a whole word from the source text.
        expect(sentences).toMatch(new RegExp(`(^|\\s)${c.split(" ")[0]!.replace(/[.]/g, "\\.")}`));
      }
      expect(chunks.slice(1).every((c) => /^[A-Za-z0-9]/.test(c))).toBe(true);
    },
  );
});
