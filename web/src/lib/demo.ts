/**
 * The home page examples. Each one is a real table and the judgment that the
 * extension made for it. scripts/demo-data.ts writes them to demo/data.json.
 * The site never calls a model.
 */
import { isDateUnit } from "../../../library/src/read/dates.ts";
import { isTemperature } from "../../../src/core/scale.ts";
import type { ColumnEncoding, PageJudgment, PageSnapshot, SkippedColumn } from "../../../src/core/types.ts";
import data from "../../../demo/data.json";

export interface DemoSection {
  readonly section: {
    readonly id: string;
    readonly heading: string;
    readonly source: string;
    readonly caption: string;
    /** The tests-site page that checks this capability. */
    readonly checks: string;
  };
  readonly page: PageSnapshot;
  readonly judgment: PageJudgment;
}

export const sections = data as unknown as readonly DemoSection[];

/** Returns the number of columns in each shared-scale group of a page. */
export const groupSizes = (judgment: PageJudgment): ReadonlyMap<string, number> => {
  const sizes = new Map<string, number>();
  for (const t of judgment.tables)
    for (const e of t.encodings) if (e.group !== null) sizes.set(e.group, (sizes.get(e.group) ?? 0) + 1);
  return sizes;
};

/** Plain words for the reasons that the judge leaves a column unshaded. */
const REASONS: Readonly<Record<string, string>> = {
  "looks like time": "a point in time (year, season, age)",
  "looks like identifier": "an identifier, not an amount",
  "looks like rank": "a rank, not an amount",
  "looks like threshold": "a cutoff, not an amount",
  "looks like bins": "brackets that name the rows",
  "labels look like unordered kinds": "labels with no natural order",
  "labels look like names or versions": "names or versions",
  "labels look like workflow states": "stages of a process",
  "labels look like options": "alternative options",
  "every value is unique": "names",
  "too many distinct values": "names or free text",
  "values are long text": "free text",
  "dates or times": "dates",
  "map coordinates": "map coordinates (latitude and longitude)",
  "days of the week": "days of the week",
  "only two levels": "only two levels",
  constant: "every value is the same",
};

export const POLARITY: Readonly<Record<ColumnEncoding["polarity"], string>> = {
  higher_is_better: "higher is better",
  lower_is_better: "lower is better",
  neutral: "no better direction",
};

const pct = (p: number) => `${Math.round(p * 100)}%`;

export const plainReason = (reason: string | undefined): string => REASONS[reason ?? ""] ?? reason ?? "not comparable";

export const describeEncoding = (e: ColumnEncoding): string =>
  e.kind === "quantitative" && isDateUnit(e.unit)
    ? "dates · earliest to latest"
    : e.kind === "quantitative"
      ? `${isTemperature(e) ? "cold to warm" : POLARITY[e.polarity]} · ${e.transform} scale${e.group === null ? "" : " · shared"}`
      : `ordered: ${e.order.join(" → ")}`;

/** One column of a table's footer strip: the judged kind, and how it reads. */
export const columnSummary = (
  e: ColumnEncoding | undefined,
  s: SkippedColumn | undefined,
): { kind: string; detail: string; on: boolean } =>
  e === undefined
    ? { kind: "Ignored", detail: plainReason(s?.reason), on: false }
    : e.kind === "quantitative" && isDateUnit(e.unit)
      ? { kind: "Dates", detail: "earliest to latest", on: true }
      : e.kind === "quantitative"
        ? {
            kind: "Amount",
            detail: `${POLARITY[e.polarity]} · ${e.transform === "log" ? "log scale" : "linear"}${e.group === null ? "" : " · shared scale"}`,
            on: true,
          }
        : { kind: "Ordered labels", detail: e.order.join(" → "), on: true };

export const confidenceOf = (e: ColumnEncoding): string =>
  e.kind === "quantitative" && isDateUnit(e.unit)
    ? "decided by code"
    : e.kind === "quantitative"
      ? `measure ${pct(e.evidence.comparable)} · direction ${pct(Math.max(...Object.values(e.evidence.polarity)))}`
      : `ordered ${pct(e.evidence.comparable)} · order ${pct(e.evidence.orderConfidence ?? 0)}`;
