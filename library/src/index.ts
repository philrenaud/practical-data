/**
 * Judges tables given as data, and turns a judgment into cell colors. This
 * entry point uses no DOM, so it runs in Node, in a Worker, and at build
 * time. `practical-data/dom` shades table elements, and
 * `practical-data/server` is a request handler that keeps the model's key on
 * the server.
 *
 * The pipeline, one folder for each stage:
 *
 *   read/   cell text → numbers, dates and column profiles, in code
 *   judge/  profiles → questions → a decision model → a `Judgment`
 *   color/  a judgment → a color for each cell, and a legend
 *   dom/    table elements → text, and colors → inline styles
 */
import { toCss, type Rgb } from "./color/color.ts";
import { parseCssColor, type CssColorInput } from "./color/css.ts";
import { DEFAULT_PALETTE, type PaletteId } from "./color/palettes.ts";
import { positions, schemeTint } from "./color/scale.ts";
import { cellFill, isDark } from "./color/tint.ts";
import { judgePage, type JudgeFailure } from "./judge/judge.ts";
import type { DecisionModel } from "./judge/model.ts";
import type { Judgment, TableJudgment, TableSnapshot } from "./types.ts";

export type { CssColor } from "./color/css.ts";
export { describeColumn, paletteStops } from "./color/legend.ts";
export type { Legend, LegendContext } from "./color/legend.ts";
export { DEFAULT_PALETTE, isPaletteId, PALETTES } from "./color/palettes.ts";
export type { PaletteId } from "./color/palettes.ts";
export type { JudgeFailure } from "./judge/judge.ts";
export { clef, DecisionError, jev, modelFromConfig, openrouter, PROVIDERS } from "./judge/model.ts";
export type {
  Answer,
  AnswerCache,
  DecisionModel,
  DecisionRequest,
  DecisionResponse,
  ModelConfig,
  ModelOptions,
  ProviderName,
  Question,
  Sleep,
} from "./judge/model.ts";
export { FAILURES } from "./types.ts";
export type {
  ColumnEncoding,
  Evidence,
  FailureReason,
  Judgment,
  OrdinalEncoding,
  Polarity,
  QuantitativeEncoding,
  SkippedColumn,
  TableJudgment,
  TableSnapshot,
  Transform,
} from "./types.ts";

/** One cell as the page shows it ("$1,299", "18 h"), or a number, or null for an empty cell. */
export type Cell = string | number | null;

/** A table as data. Every row has one cell for each header. */
export interface TableInput {
  /** Names the table in the judgment. Defaults to "t0", "t1", and so on, by position. */
  readonly id?: string;
  /** The caption or heading. It helps the model read ambiguous columns. */
  readonly title?: string | null;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly Cell[])[];
}

export interface JudgeOptions {
  /** The decision model, such as `modelFromConfig({ apiKey })` or `jev(apiKey)`. */
  readonly model: DecisionModel;
  /** The page's language ("de", "pt-BR"). It decides how "1.234,5" is read. */
  readonly lang?: string;
  /** The page's title, as context for the model. */
  readonly title?: string;
  /** The instant that relative dates such as "3 days ago" count back from. Defaults to the current time. */
  readonly now?: number;
  /**
   * Called for each failure that a returned judgment hides: a table listed
   * in `failed`, or the request for shared scales. The judgment leaves out
   * the provider's message, so log it here. Not called when `judge` rejects.
   */
  readonly onFailure?: (failure: JudgeFailure) => void;
}

/** Returns `table` as the text the judge reads. Short rows are padded and long rows are cut to the header count. */
const toSnapshot = (table: TableInput, index: number): TableSnapshot => ({
  id: table.id ?? `t${index}`,
  title: table.title ?? null,
  headers: [...table.headers],
  rows: table.rows.map((row) => table.headers.map((_, c) => (row[c] == null ? "" : String(row[c])))),
});

/**
 * Judges one table or several. Tables judged together can share a scale when
 * they hold the same measure. A table with fewer than 3 rows or 2 columns is
 * left out of the result. A table whose requests fail is listed in `failed`.
 * Rejects with a `DecisionError` only when every table fails.
 */
export const judge = (tables: TableInput | readonly TableInput[], options: JudgeOptions): Promise<Judgment> => {
  const list: readonly TableInput[] = "headers" in tables ? [tables] : tables;
  const page = { title: options.title ?? "", lang: options.lang, tables: list.map(toSnapshot) };
  return judgePage(options.model, page, { now: options.now, onFailure: options.onFailure });
};

/** The CSS colors for one cell. `color` is set only when the page's own text color would be hard to read on `background`. */
export interface CellStyle {
  readonly background: string;
  readonly color?: string;
}

export interface StyleOptions {
  readonly palette?: PaletteId;
  /**
   * The color behind the table, as hex, `rgb()` or `hsl()`. Fills are blended
   * over it, and an alpha value is ignored. Defaults to white.
   */
  readonly background?: string;
  /** The table's text color, in the same forms. Defaults to near black on a light background and near white on a dark one. */
  readonly text?: string;
}

const DEFAULT_TEXT = { light: [17, 17, 17], dark: [232, 232, 232] } as const satisfies Record<string, Rgb>;

/**
 * Returns the color of every cell of `table` under `judgment`, as
 * `styles[row][column]`, aligned with `table.rows` and `table.headers`.
 * Cells that are not shaded are null. Use it to render shading on the
 * server or in a component, with no script on the page. Throws a
 * `TypeError` for a color option that is not hex, `rgb()` or `hsl()`. A
 * color name written in place, such as `background: "white"`, is also a
 * compile-time error; a `string` variable is checked only when it is parsed.
 */
export const cellStyles = <B extends string = string, T extends string = string>(
  table: TableInput,
  judgment: TableJudgment,
  options: StyleOptions & { readonly background?: CssColorInput<B>; readonly text?: CssColorInput<T> } = {},
): (CellStyle | null)[][] => {
  const page = parseCssColor(options.background ?? "#ffffff");
  const dark = isDark(page);
  const pageText = options.text === undefined ? DEFAULT_TEXT[dark ? "dark" : "light"] : parseCssColor(options.text);
  const palette = options.palette ?? DEFAULT_PALETTE;
  const styles: (CellStyle | null)[][] = table.rows.map(() => table.headers.map(() => null));
  const excludedRows = new Set(judgment.aggregateRows);
  for (const encoding of judgment.encodings) {
    positions(encoding, excludedRows).forEach((t, i) => {
      if (t === null) return;
      // A table judged by rows is transposed: its column j + 1 is row j, and its row i is column i + 1.
      const [row, col] = judgment.orientation === "rows" ? [encoding.col - 1, i + 1] : [i, encoding.col];
      const target = styles[row];
      if (target === undefined || col >= target.length) return;
      const { background, text } = cellFill(schemeTint(encoding, palette, t, dark), page, pageText);
      target[col] =
        text === null ? { background: toCss(background) } : { background: toCss(background), color: toCss(text) };
    });
  }
  return styles;
};
