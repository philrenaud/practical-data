/**
 * Shades table elements in the browser. The judgment comes from your own
 * endpoint (see `practical-data/server`) or from one made ahead of time
 * with `judge`. No API key is used here.
 *
 *   import { shade } from "practical-data/dom";
 *   await shade({ endpoint: "/api/shade" });
 *
 * The page's markup says what to shade. `data-pd` on a table opts it in, and
 * `data-pd="off"` on a table, a row, a column, a cell, or anything around
 * one keeps it out of the snapshot and out of the shading.
 */
import { DEFAULT_PALETTE, isPaletteId, type PaletteId } from "./color/palettes.ts";
import { extractTable, transposeExtracted, type ExtractedTable } from "./dom/extract.ts";
import { paintTable, unpaintTable } from "./dom/paint.ts";
import type { Judgment, TableSnapshot } from "./types.ts";

export type { PaletteId } from "./color/palettes.ts";
export type { Judgment, TableJudgment, TableSnapshot } from "./types.ts";

/** A selector, one table, or several. */
export type Target = string | HTMLTableElement | Iterable<HTMLTableElement>;

/** Where the judgment comes from: an endpoint that is asked now, or a judgment made earlier. */
export type JudgmentSource =
  | {
      /** The address of a `createHandler` endpoint. The tables' text is posted to it. */
      readonly endpoint: string | URL;
      /** Aborts the request. */
      readonly signal?: AbortSignal;
    }
  | {
      /** A judgment made ahead of time. Its table ids must match `tableId` of each element. */
      readonly judgment: Judgment;
    };

export type ShadeOptions = JudgmentSource & {
  /** The palette of every table that does not name its own with `data-pd-palette`. */
  readonly palette?: PaletteId;
};

export interface Shaded {
  readonly judgment: Judgment;
  /** The tables that were shaded. A table with nothing to compare is not in the list. */
  readonly tables: readonly HTMLTableElement[];
  /** Removes the shading and the header legends from these tables. */
  readonly unshade: () => void;
}

/** The tables that opted in. `shade`, `snapshot` and `unshade` use it when they get no target. */
const OPTED_IN = "table[data-pd]";

const resolve = (target: Target, root: ParentNode): HTMLTableElement[] =>
  typeof target === "string"
    ? Array.from(root.querySelectorAll(target)).filter((el) => el instanceof HTMLTableElement)
    : target instanceof HTMLTableElement
      ? [target]
      : Array.from(target);

/** The id a table has in a judgment: its `id` attribute, or "t" and its position among the targets. */
export const tableId = (table: HTMLTableElement, index: number): string => (table.id !== "" ? table.id : `t${index}`);

const extractAll = (elements: readonly HTMLTableElement[]): ExtractedTable[] => {
  const doc = elements[0]?.ownerDocument;
  const headings = doc === undefined ? [] : Array.from(doc.querySelectorAll("h1, h2, h3, h4"));
  return elements.flatMap((el, i) => extractTable(el, tableId(el, i), headings) ?? []);
};

/**
 * Reads the targets into the text that is judged: headers and data rows,
 * with spans expanded. With no target, it reads the tables that have a
 * `data-pd` attribute. Layout tables and tables with fewer than two rows or
 * columns are left out, and so is everything marked `data-pd="off"`. Use it
 * to send tables to your own server.
 */
export const snapshot = (target: Target = OPTED_IN, root: ParentNode = document): TableSnapshot[] =>
  extractAll(resolve(target, root)).map((t) => t.snapshot);

const NOTHING_JUDGED: Judgment = { model: "", tables: [], failed: [], usage: { inputTokens: 0, requests: 0 } };

const fetchJudgment = async (
  endpoint: string | URL,
  tables: readonly TableSnapshot[],
  signal: AbortSignal | undefined,
): Promise<Judgment> => {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tables, lang: document.documentElement.lang.trim(), title: document.title }),
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`practical-data: ${String(endpoint)} answered ${response.status}`);
  // The endpoint is the site's own, so its answer is trusted to be a judgment.
  return (await response.json()) as Judgment;
};

/** Counts the tables that share each scale. A legend says how many there are. */
const groupSizes = (judgment: Judgment): Map<string, number> => {
  const sizes = new Map<string, number>();
  for (const table of judgment.tables)
    for (const { group } of table.encodings) if (group !== null) sizes.set(group, (sizes.get(group) ?? 0) + 1);
  return sizes;
};

/** The palette a table names in `data-pd-palette`, or `fallback` when it names none or one that does not exist. */
const paletteOf = (table: HTMLTableElement, fallback: PaletteId): PaletteId => {
  const named = table.dataset["pdPalette"];
  return isPaletteId(named) ? named : fallback;
};

/**
 * Shades the comparable columns of the targets and puts a legend on each
 * shaded header. With no target, the targets are the tables that have a
 * `data-pd` attribute. Shading a table again replaces its earlier shading.
 * Rejects when the endpoint fails; the tables are then left as they were.
 */
export const shade = async (
  ...args: [options: ShadeOptions] | [target: Target, options: ShadeOptions]
): Promise<Shaded> => {
  const [target, options] = args.length === 1 ? [OPTED_IN, args[0]] : args;
  const extracted = extractAll(resolve(target, document));
  const judgment =
    "judgment" in options
      ? options.judgment
      : extracted.length === 0
        ? NOTHING_JUDGED
        : await fetchJudgment(
            options.endpoint,
            extracted.map((t) => t.snapshot),
            options.signal,
          );
  const sizes = groupSizes(judgment);
  const shaded: HTMLTableElement[] = [];
  for (const table of extracted) {
    const judged = judgment.tables.find((t) => t.id === table.snapshot.id);
    unpaintTable(table.element);
    if (judged === undefined || judged.encodings.length === 0) continue;
    const oriented = judged.orientation === "rows" ? transposeExtracted(table) : table;
    paintTable(oriented, judged, paletteOf(table.element, options.palette ?? DEFAULT_PALETTE), sizes);
    shaded.push(table.element);
  }
  return { judgment, tables: shaded, unshade: () => shaded.forEach(unpaintTable) };
};

/** Removes the shading and legends from the targets. The author's `data-pd` attributes stay. */
export const unshade = (target: Target = OPTED_IN): void => resolve(target, document).forEach(unpaintTable);
