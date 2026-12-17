import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Comparison } from "../../../../../scripts/lib/compare.ts";

/**
 * Reads the committed comparison that scripts/compare-models.ts writes. The
 * build cannot regenerate it, because only Jev's recordings are in the repository.
 */
export const load = async () => {
  // Vite runs from web/, so the repository root is one level up.
  const file = resolve(process.cwd(), "..", "fixtures", "model-comparison.json");
  return { comparison: JSON.parse(await readFile(file, "utf8")) as Comparison };
};
