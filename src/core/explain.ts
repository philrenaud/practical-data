/**
 * Plain words for a table's judgment: what each column was judged to be, and
 * why a column was left unshaded. The extension's "Why" panel and the site's
 * example footers both use these, so the two say the same thing.
 */
import { isDateUnit } from "../../library/src/read/dates.ts";
import { isTemperature } from "./scale.ts";
import type { ColumnEncoding, Polarity, SkippedColumn, TableJudgment } from "./types.ts";

/** Plain words for the reasons that the judge and the profiler give for leaving a column unshaded. */
const REASONS: Readonly<Record<string, string>> = {
  "looks like measure": "not clearly an amount",
  "looks like unknown": "not clearly an amount",
  "looks like time": "a point in time (year, season, age)",
  "looks like identifier": "an identifier, not an amount",
  "looks like rank": "a rank, not an amount",
  "looks like record": "a record or score, not an amount",
  "looks like threshold": "a cutoff, not an amount",
  "looks like bins": "brackets that name the rows",
  "labels look like ordered levels": "labels that may not be ordered",
  "labels look like unordered kinds": "labels with no natural order",
  "labels look like names or versions": "names or versions",
  "labels look like workflow states": "stages of a process",
  "labels look like options": "alternative options",
  "labels look like scores or records": "game scores or records",
  "labels look like unknown": "labels with no clear order",
  "order is uncertain": "no order the model was sure of",
  "places follow the rows": "places that follow the row order",
  "every value is unique": "names",
  "too many distinct values": "names or free text",
  "values are long text": "free text",
  "too few filled cells": "too few values to compare",
  "single value": "every value is the same",
  "dates or times": "dates",
  "map coordinates": "map coordinates (latitude and longitude)",
  "days of the week": "days of the week",
  "only two levels": "only two levels",
  constant: "every value is the same",
};

export const POLARITY: Readonly<Record<Polarity, string>> = {
  higher_is_better: "higher is better",
  lower_is_better: "lower is better",
  neutral: "no better direction",
};

/** The judge's reason for skipping a column, in plain words. Unknown reasons pass through. */
export const plainReason = (reason: string | undefined): string => REASONS[reason ?? ""] ?? reason ?? "not comparable";

export interface ColumnSummary {
  /** "Amount", "Dates", "Ordered labels", or "Ignored". */
  readonly kind: string;
  /** How the column reads ("lower is better · linear"), or why it was ignored. */
  readonly detail: string;
  /** True when the column is shaded. */
  readonly on: boolean;
}

/** One column's judged kind, and how it reads. A column with no encoding is ignored. */
export const columnSummary = (e: ColumnEncoding | undefined, s: SkippedColumn | undefined): ColumnSummary => {
  if (e === undefined) return { kind: "Ignored", detail: plainReason(s?.reason), on: false };
  if (e.kind === "ordinal") return { kind: "Ordered labels", detail: e.labels.join(" → "), on: true };
  if (isDateUnit(e.unit))
    return { kind: e.unit === "weektime" ? "Times" : "Dates", detail: "earliest to latest", on: true };
  const parts = [
    isTemperature(e) ? "cold to warm" : POLARITY[e.polarity],
    e.transform === "log" ? "log scale" : "linear",
    ...(e.group === null ? [] : ["shared scale"]),
  ];
  return { kind: "Amount", detail: parts.join(" · "), on: true };
};

export interface ColumnExplanation extends ColumnSummary {
  readonly col: number;
  /** The header as the page writes it, or "Column 3" when it has none. */
  readonly header: string;
}

/**
 * Explains every column of a judged table, in column order. `headers` are the
 * headers of the table as judged, so a table judged by rows passes its row labels.
 */
export const explainTable = (judgment: TableJudgment, headers: readonly string[]): readonly ColumnExplanation[] =>
  headers.map((h, col) => ({
    col,
    header: h.trim() === "" ? `Column ${col + 1}` : h,
    ...columnSummary(
      judgment.encodings.find((e) => e.col === col),
      judgment.skipped.find((s) => s.col === col),
    ),
  }));

/** A note naming the rows left out of the scale as totals, or null when there are none. */
export const totalsNote = (labels: readonly string[]): string | null =>
  labels.length === 0
    ? null
    : `Rows judged to be totals and kept out of the scale: ${labels.map((l) => `“${l}”`).join(", ")}.`;
