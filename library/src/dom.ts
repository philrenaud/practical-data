/**
 * Shades table elements in the browser. The judgment comes from your own
 * endpoint (see `practical-data/server`) or from one made ahead of time
 * with `judge`. No API key is used here.
 *
 *   import { shade } from "practical-data/dom";
 *   await shade("table.stats", { endpoint: "/api/shade" });
 */
import { DEFAULT_PALETTE, type PaletteId } from "./color/palettes.ts";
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

export type ShadeOptions = JudgmentSource & { readonly palette?: PaletteId };

export interface Shaded {
  readonly judgment: Judgment;
  /** The tables that were shaded. A table with nothing to compare is not in the list. */
  readonly tables: readonly HTMLTableElement[];
  /** Removes the shading and the header legends from these tables. */
  readonly unshade: () => void;
}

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
 * with spans expanded. Layout tables and tables with fewer than two rows or
 * columns are left out. Use it to send tables to your own server.
 */
export const snapshot = (target: Target = "table", root: ParentNode = document): TableSnapshot[] =>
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

/**
 * Shades the comparable columns of the targets and puts a legend on each
 * shaded header. Shading a table again replaces its earlier shading. Rejects
 * when the endpoint fails; the tables are then left as they were.
 */
export const shade = async (target: Target, options: ShadeOptions): Promise<Shaded> => {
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
    paintTable(oriented, judged, options.palette ?? DEFAULT_PALETTE, sizes);
    shaded.push(table.element);
  }
  return { judgment, tables: shaded, unshade: () => shaded.forEach(unpaintTable) };
};

/** Removes the shading and legends from the targets. */
export const unshade = (target: Target = "table"): void => resolve(target, document).forEach(unpaintTable);
