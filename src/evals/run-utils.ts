// Helpers shared by the eval runners (CLI parsing, saving results).
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const RESULTS_URL = new URL("../../evals/results/", import.meta.url);

export function toPositiveInt(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0)
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  return n;
}

export function toNonNegativeInt(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0)
    throw new Error(`${name} must be a non-negative integer, got "${value}"`);
  return n;
}

/** Writes `evals/results/<startedAt>_<label>.json` and returns its path. */
export async function saveResult(startedAt: string, label: string, data: unknown): Promise<string> {
  await mkdir(RESULTS_URL, { recursive: true });
  // Windows forbids ":" in file names.
  const fileUrl = new URL(`${startedAt.replace(/[:.]/g, "-")}_${label}.json`, RESULTS_URL);
  await writeFile(fileUrl, JSON.stringify(data, null, 2) + "\n");
  return fileURLToPath(fileUrl);
}
