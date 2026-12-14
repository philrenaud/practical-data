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
import { carries, paintTable, unpaintTable, type Paint } from "./dom/paint.ts";
import { FAILURES, type FailureReason, type Judgment, type TableJudgment, type TableSnapshot } from "./types.ts";

// For a palette picker: the ids with a label and a note for each, and the colors of a swatch.
export { paletteStops } from "./color/legend.ts";
export { DEFAULT_PALETTE, isPaletteId, PALETTES } from "./color/palettes.ts";
export type { PaletteId } from "./color/palettes.ts";
export { FAILURES } from "./types.ts";
export type { FailureReason, Judgment, TableJudgment, TableSnapshot } from "./types.ts";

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
  /**
   * The part of the page that a selector, or the default targets, are
   * looked up in. Defaults to the document. A component passes its own
   * element, so that it shades only the tables inside it.
   */
  readonly root?: ParentNode;
};

export interface RepaintOptions {
  /** Replaces the palette of the `shade` call, for this repaint and the ones after it. */
  readonly palette?: PaletteId;
}

export interface Shaded {
  readonly judgment: Judgment;
  /**
   * The tables this call shaded. A table with nothing to compare is not in
   * the list, and neither is one that a later call took (see `shade`).
   */
  readonly tables: readonly HTMLTableElement[];
  /**
   * Removes the shading and the header legends that this call put on these
   * tables. A table that has been shaded again since keeps its newer shading.
   */
  readonly unshade: () => void;
  /**
   * Paints these tables again from `judgment`, without a request. Call it
   * after the page's colors change, such as a switch to a dark theme: fills
   * are blended over the background that was behind each cell when it was
   * painted. A table's `data-pd-palette` and `data-pd-legend` attributes are
   * read again.
   *
   * The table's text is not. A repaint colors the cells that `shade` read,
   * with the values the judgment has for them. Rows added since stay plain,
   * and `data-pd="off"` marks added since are not honored. Call `shade`
   * again when the table's content changes.
   *
   * Does nothing for a table that no longer carries this call's shading,
   * because it was unshaded or a later call shaded it.
   */
  readonly repaint: (options?: RepaintOptions) => void;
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

/**
 * What `shade` rejects with when the endpoint answers with an error status.
 * The message says what went wrong in words for a developer. It never holds
 * the provider's message, which the endpoint keeps on the server.
 */
export class ShadeError extends Error {
  /** The HTTP status of the endpoint's answer. */
  readonly status: number;
  /** Why the model failed, when the endpoint answered 502 and said so. */
  readonly reason: FailureReason | undefined;
  constructor(message: string, status: number, reason?: FailureReason) {
    super(message);
    this.name = "ShadeError";
    this.status = status;
    this.reason = reason;
  }
}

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
  if (!response.ok) {
    // A `createHandler` endpoint answers in JSON. Anything else, such as a host's own error page, has no reason to read.
    const body: unknown = await response.json().catch(() => null);
    const { error, reason } = (body ?? {}) as { readonly error?: unknown; readonly reason?: unknown };
    const known = typeof reason === "string" && Object.hasOwn(FAILURES, reason) ? (reason as FailureReason) : undefined;
    const said =
      response.status >= 500
        ? `. ${known === undefined ? "" : `${FAILURES[known]} `}The server's log has the details.`
        : typeof error === "string"
          ? `: ${error}.`
          : ".";
    throw new ShadeError(
      `practical-data: ${String(endpoint)} answered ${response.status}${said}`,
      response.status,
      known,
    );
  }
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
 * The latest `shade` call for each table. A call that waited for its
 * endpoint checks it before painting, so an old answer does not replace
 * what a newer call painted.
 */
const latest = new WeakMap<HTMLTableElement, object>();

/**
 * Shades the comparable columns of the targets and puts a legend on each
 * shaded header. With no target, the targets are the tables that have a
 * `data-pd` attribute. Shading a table again replaces its earlier shading.
 * Rejects with a `ShadeError` when the endpoint answers with an error
 * status, and with the error of `fetch` when it cannot be reached. The
 * tables are then left as they were.
 *
 * The latest call for a table owns it. When two calls overlap, the earlier
 * one leaves that table alone once its endpoint answers: it still resolves
 * with the judgment, but the table is not in its `tables`.
 */
export const shade = async (
  ...args: [options: ShadeOptions] | [target: Target, options: ShadeOptions]
): Promise<Shaded> => {
  const [target, options] = args.length === 1 ? [OPTED_IN, args[0]] : args;
  const elements = resolve(target, options.root ?? document);
  // A selector that matches no table is most often a page with no `data-pd` attribute, or a call made before the tables exist.
  if (typeof target === "string" && elements.length === 0)
    console.warn(
      `practical-data: shade() found no tables for "${target}". Add data-pd to a table, pass a selector, or call shade() after the tables are on the page.`,
    );
  const extracted = extractAll(elements);
  const call = {};
  for (const { element } of extracted) latest.set(element, call);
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
  let fallback = options.palette ?? DEFAULT_PALETTE;
  const paint = (table: ExtractedTable, judged: TableJudgment): Paint =>
    paintTable(table, judged, paletteOf(table.element, fallback), sizes);
  /** What was painted on each table, and its current paint. */
  const shaded = new Map<HTMLTableElement, { table: ExtractedTable; judged: TableJudgment; paint: Paint }>();
  for (const table of extracted) {
    if (latest.get(table.element) !== call) continue;
    const judged = judgment.tables.find((t) => t.id === table.snapshot.id);
    unpaintTable(table.element);
    if (judged === undefined || judged.encodings.length === 0) continue;
    const oriented = judged.orientation === "rows" ? transposeExtracted(table) : table;
    shaded.set(table.element, { table: oriented, judged, paint: paint(oriented, judged) });
  }
  return {
    judgment,
    tables: [...shaded.keys()],
    unshade: () => shaded.forEach((entry, element) => unpaintTable(element, entry.paint)),
    repaint: (next = {}) => {
      fallback = next.palette ?? fallback;
      for (const [element, entry] of shaded)
        if (carries(element, entry.paint)) entry.paint = paint(entry.table, entry.judged);
    },
  };
};

/**
 * Removes the shading and legends from the targets, whichever `shade` call
 * put them there. The author's `data-pd` attributes stay. A selector, or the
 * default targets, are looked up in `root`.
 */
export const unshade = (target: Target = OPTED_IN, root: ParentNode = document): void =>
  resolve(target, root).forEach((table) => unpaintTable(table));
