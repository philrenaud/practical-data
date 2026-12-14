/**
 * Describes a shaded column in words and colors: a status line, the values
 * at the ends of the scale, and a few facts. The browser entry shows it in
 * the card over a header. Use it to draw a legend of your own, and
 * `paletteStops` to draw a palette picker.
 */
import { formatDate, isDateUnit } from "../read/dates.ts";
import type { ColumnEncoding, Polarity } from "../types.ts";
import { parseColor, toCss } from "./color.ts";
import { divergingStops, isTemperature, legendStops } from "./scale.ts";
import type { PaletteId } from "./palettes.ts";

export interface Legend {
  readonly title: string;
  /** "Lower is better · Log scale", "Ranked categories · 3 levels". */
  readonly status: string;
  /** CSS colors for a gradient, from the low value to the high value. */
  readonly stops: readonly string[];
  /** The low end of the scale as text: "$499", "Feb 6, 2023", "Light". */
  readonly lo: string;
  readonly hi: string;
  /** Short qualifiers: "Found in 3 tables", "Excludes total: World". */
  readonly facts: readonly string[];
}

export interface LegendContext {
  /** True to draw the gradient for a dark background. */
  readonly dark?: boolean;
  /** Tables using this column's scale, including this one. */
  readonly sharedWith?: number;
  /** First-cell labels of rows left out as totals ("World", "Total"). */
  readonly aggregates?: readonly string[];
}

/** The page color that a fading palette's middle shows in a legend. */
const MID = { light: parseColor("#e9e6df"), dark: parseColor("#3a3840") } as const;

/**
 * CSS colors for a swatch of a palette, from its worst end to its best, in
 * the light or the dark ramp. They are the colors of a legend's gradient,
 * so a palette picker drawn from them cannot drift from the shading:
 *
 *   swatch.style.background = `linear-gradient(90deg, ${paletteStops("teal").join(", ")})`;
 */
export const paletteStops = (palette: PaletteId, scheme: "light" | "dark" = "light"): string[] =>
  divergingStops(palette, scheme === "dark", MID[scheme]).map(toCss);

const CURRENCY = /^[$€£¥₹₩₽₺]$|\$$/;

const formatNumber = (v: number): string =>
  Math.abs(v) >= 1e4 || (Math.abs(v) < 0.01 && v !== 0)
    ? new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 }).format(v)
    : new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 }).format(v);

const pad = (n: number): string => String(Math.round(n)).padStart(2, "0");

/** Formats a base-60 duration as a clock time. 179 is "2:59" and 3723 is "1:02:03". */
const clock = (v: number): string =>
  v >= 3600
    ? `${Math.floor(v / 3600)}:${pad(Math.floor((v % 3600) / 60))}:${pad(v % 60)}`
    : `${Math.floor(v / 60)}:${pad(v % 60)}`;

/** Formats a value with its column's unit, for a legend. */
export const withUnit = (v: number, unit: string | null, now: number = Date.now()): string => {
  if (unit === ":") return clock(v);
  if (unit === "streak") return v > 0 ? `W${v}` : v < 0 ? `L${-v}` : "0";
  if (isDateUnit(unit)) return formatDate(v, unit, now);
  const n = formatNumber(v);
  if (unit === null) return n;
  if (CURRENCY.test(unit)) return v < 0 ? `-${unit}${n.slice(1)}` : `${unit}${n}`;
  return unit === "%" || unit === "x" ? `${n}${unit}` : `${n} ${unit}`;
};

const DIRECTION: Readonly<Record<Polarity, string>> = {
  higher_is_better: "Higher is better",
  lower_is_better: "Lower is better",
  neutral: "No better direction",
};

/** The ratio of the ends of a log scale, such as "200× range" or "1.4M× range". */
const spread = (lo: number, hi: number): string =>
  `${new Intl.NumberFormat("en-US", { notation: hi / lo >= 1e4 ? "compact" : "standard", maximumSignificantDigits: 2 }).format(hi / lo)}× range`;

const status = (e: ColumnEncoding): string => {
  if (e.kind === "ordinal") return `Ranked categories · ${e.order.length} levels`;
  if (isDateUnit(e.unit)) return `${e.unit === "weektime" ? "Times" : "Dates"} · Earliest to latest`;
  const log = e.transform === "log" && e.domain[0] > 0;
  return `${isTemperature(e) ? "Cold to warm" : DIRECTION[e.polarity]} · ${log ? "Log scale" : "Linear scale"}`;
};

/** The legend for one shaded column. */
export const describeColumn = (e: ColumnEncoding, palette: PaletteId, context: LegendContext = {}): Legend => {
  const { dark = false, sharedWith = 1, aggregates = [] } = context;
  const facts: string[] = [];
  if (e.kind === "quantitative" && e.transform === "log" && e.domain[0] > 0) facts.push(spread(...e.domain));
  if (sharedWith > 1) facts.push(`Found in ${sharedWith} tables`);
  if (aggregates.length > 0) facts.push(`Excludes total: ${aggregates.join(", ")}`);
  return {
    title: e.header || "Untitled column",
    status: status(e),
    stops: legendStops(e, palette, dark, dark ? MID.dark : MID.light).map(toCss),
    lo: e.kind === "quantitative" ? withUnit(e.domain[0], e.unit) : (e.labels[0] ?? ""),
    hi: e.kind === "quantitative" ? withUnit(e.domain[1], e.unit) : (e.labels.at(-1) ?? ""),
    facts,
  };
};

const sentence = ({ status, lo, hi, facts }: Legend): string =>
  [
    status.replaceAll(" · ", ", ").toLowerCase() + (lo !== "" && hi !== "" ? `, from ${lo} to ${hi}` : ""),
    ...facts,
  ].join(". ") + ".";

/**
 * The legends of one header as a sentence for a screen reader: "Shaded:
 * lower is better, log scale, from $0.01 to $2. 200× range." A header over
 * several shaded columns names each column.
 */
export const legendText = (legends: readonly Legend[]): string =>
  legends.length === 1
    ? `Shaded: ${sentence(legends[0]!)}`
    : legends.map((legend) => `${legend.title} shaded: ${sentence(legend)}`).join(" ");
