export interface ChunkOptions {
  maxChars: number;
  overlap: number;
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
  const { maxChars, overlap } = options;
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
    const tail = overlap > 0 ? current.slice(-overlap) : "";
    current = tail + (tail ? unit.separator : "") + unit.text;
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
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
    throw new RangeError(
      `overlap (${overlap}) is too large for maxChars (${maxChars})`,
    );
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
