/**
 * The stat line on a shaded column's hover card: the lowest, median and
 * highest cells, and how many cells the column has. It reads the parsed
 * values that the shading uses and leaves out the same totals rows, so it
 * never parses a cell again. Values are the cells' own text, as the page
 * writes them.
 */
import { stripNoise } from "../../library/src/read/parse.ts";
import type { ColumnEncoding } from "./types.ts";

export interface ColumnStats {
  readonly low: string;
  readonly median: string;
  readonly high: string;
  /** Cells counted, totals left out. */
  readonly count: number;
  /** Counted cells with no value: empty, a placeholder such as "—", or text that doesn't parse. */
  readonly blank: number;
  /** What a cell of this column is: a row, or a column when the table is compared by rows. */
  readonly noun: "rows" | "columns";
}

/**
 * The stats of one column. `cells` is the column's text, one entry per data
 * row of the table as judged, and `excluded` holds the totals rows. Returns
 * null when no cell has a value.
 */
export const columnStats = (
  e: ColumnEncoding,
  cells: readonly string[],
  excluded: ReadonlySet<number>,
  noun: "rows" | "columns",
): ColumnStats | null => {
  const rank = (i: number): number | null => {
    if (e.kind === "quantitative") return e.values[i] ?? null;
    const v = e.values[i];
    const place = v == null ? -1 : e.order.indexOf(v);
    return place === -1 ? null : place;
  };
  const counted = cells.flatMap((_, i) => (excluded.has(i) ? [] : [i]));
  const ranked = counted.flatMap((i) => {
    const r = rank(i);
    return r === null ? [] : [{ i, r }];
  });
  if (ranked.length === 0) return null;
  // Ties keep row order, so the same table always names the same cells.
  ranked.sort((a, b) => a.r - b.r || a.i - b.i);
  const text = (at: number) => stripNoise(cells[ranked[at]!.i] ?? "");
  return {
    low: text(0),
    // The same middle that the profile samples: the upper one of an even count.
    median: text(Math.round(0.5 * (ranked.length - 1))),
    high: text(ranked.length - 1),
    count: counted.length,
    blank: counted.length - ranked.length,
    noun,
  };
};

/** The count part of the stat line: "24 rows, 2 blank". */
export const countLabel = (s: ColumnStats): string =>
  `${s.count} ${s.count === 1 ? s.noun.slice(0, -1) : s.noun}${s.blank > 0 ? `, ${s.blank} blank` : ""}`;

/** The labeled values of the stat line, in order. */
export const statPairs = (s: ColumnStats): readonly (readonly [label: string, value: string])[] => [
  ["low", s.low],
  ["median", s.median],
  ["high", s.high],
];

/** The stat line as plain text: "low 319 · median 1.871 · high 4.153 · 24 rows, 2 blank". */
export const statLine = (s: ColumnStats): string =>
  [...statPairs(s).map(([label, value]) => `${label} ${value}`), countLabel(s)].join(" · ");
