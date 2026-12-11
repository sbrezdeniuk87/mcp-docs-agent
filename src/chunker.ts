/**
 * Where the overlap carried into the next chunk may start:
 * - `char`: exactly the last `overlap` characters (can start mid-word);
 * - `word`: the same tail without the cut word at its start;
 * - `sentence`: from the first sentence start inside the tail, else like `word`.
 * Snapping only ever shortens the tail, so chunks still fit into maxChars.
 */
export type OverlapBoundary = "char" | "word" | "sentence";

export interface ChunkOptions {
  maxChars: number;
  overlap: number;
  /** Default `char` (the original behaviour). */
  overlapBoundary?: OverlapBoundary;
}

/**
 * Smallest piece of text the chunker works with. `separator` is what joined
 * this piece to the previous one in the source text, so chunks can be glued
 * back together without losing structure (paragraph break, space, or nothing
 * for a hard character cut).
 */
interface Unit {
  text: string;
  separator: string;
}

const PARAGRAPH_SEPARATOR = "\n\n";
const SENTENCE_SEPARATOR = " ";

export function chunkText(text: string, options: ChunkOptions): string[] {
  const { maxChars, overlap, overlapBoundary = "char" } = options;
  const unitMax = maxUnitLength(options);

  const units = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .flatMap((paragraph) => splitParagraph(paragraph, unitMax));

  const chunks: string[] = [];
  let current = "";

  for (const unit of units) {
    if (!current) {
      current = unit.text;
      continue;
    }

    const candidate = current + unit.separator + unit.text;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }

    chunks.push(current);
    const tail = overlapTail(current, overlap, overlapBoundary);
    current = tail + (tail ? unit.separator : "") + unit.text;
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

/** The end of `chunk` that is repeated at the start of the next chunk. */
export function overlapTail(chunk: string, overlap: number, boundary: OverlapBoundary): string {
  if (overlap <= 0) return "";
  const tail = chunk.slice(-overlap);
  if (boundary === "char" || tail.length === chunk.length) return tail;

  if (boundary === "sentence") {
    // A sentence starts after ". " / "! " / "? " or a line break.
    const sentenceStart = tail.search(/(?<=[.!?]\s|\n)\S/);
    if (sentenceStart > 0) return tail.slice(sentenceStart);
  }

  // The character before the tail decides whether the tail starts mid-word.
  if (/\s/.test(chunk[chunk.length - tail.length - 1]!)) return tail.trimStart();
  const firstSpace = tail.search(/\s/);
  // One long word and no space: keep nothing rather than a fragment.
  return firstSpace === -1 ? "" : tail.slice(firstSpace).trimStart();
}

/**
 * A new chunk may start with `overlap` chars of the previous one plus a
 * separator, so a single unit must leave room for both to keep every chunk
 * within maxChars.
 */
function maxUnitLength({ maxChars, overlap }: ChunkOptions): number {
  if (!Number.isInteger(maxChars) || maxChars <= 0) {
    throw new RangeError(`maxChars must be a positive integer, got ${maxChars}`);
  }
  if (!Number.isInteger(overlap) || overlap < 0) {
    throw new RangeError(`overlap must be a non-negative integer, got ${overlap}`);
  }

  const reserved = overlap > 0 ? overlap + PARAGRAPH_SEPARATOR.length : 0;
  const unitMax = maxChars - reserved;
  if (unitMax < 1) {
    throw new RangeError(`overlap (${overlap}) is too large for maxChars (${maxChars})`);
  }
  return unitMax;
}

/** Paragraph → sentences → hard character cuts, each piece ≤ unitMax. */
function splitParagraph(paragraph: string, unitMax: number): Unit[] {
  if (paragraph.length <= unitMax) {
    return [{ text: paragraph, separator: PARAGRAPH_SEPARATOR }];
  }

  const sentences = paragraph.split(/(?<=[.!?])\s+/);

  return sentences.flatMap((sentence, i) => {
    const separator = i === 0 ? PARAGRAPH_SEPARATOR : SENTENCE_SEPARATOR;
    return splitByChars(sentence, unitMax).map((text, j) => ({
      text,
      separator: j === 0 ? separator : "",
    }));
  });
}

function splitByChars(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    parts.push(text.slice(i, i + size));
  }
  return parts;
}
