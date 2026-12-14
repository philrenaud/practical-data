/**
 * Describes a shaded column in words and colors: a status line, the values
 * at the ends of the scale, and a few facts. The browser entry shows it in
 * the card over a header. Use it to draw a legend of your own, and
 * `paletteStops` to draw a palette picker.
 */
import { formatDate, isDateUnit } from "../read/dates.ts";
import { stripNoise } from "../read/parse.ts";
import type { ColumnEncoding, Polarity, QuantitativeEncoding } from "../types.ts";
import { parseColor, toCss } from "./color.ts";
import { centersOnZero, divergingStops, isTemperature, legendStops } from "./scale.ts";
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
  /**
   * The text of the column's cells, one for each of the encoding's `values`.
   * The ends of the scale are then written the way the cells write their
   * numbers ("$7.50", "3°C", "7,50 €") instead of as short numbers ("$7.5").
   */
  readonly cells?: readonly string[];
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

const pad = (n: number): string => String(Math.round(n)).padStart(2, "0");

/** Formats a base-60 duration as a clock time. 179 is "2:59" and 3723 is "1:02:03". */
const clock = (v: number): string =>
  v >= 3600
    ? `${Math.floor(v / 3600)}:${pad(Math.floor((v % 3600) / 60))}:${pad(v % 60)}`
    : `${Math.floor(v / 60)}:${pad(v % 60)}`;

/** The first number in a cell, with its separators: "1,299.00", "7,50", "1 234". */
const NUMBER = /\d[\d., ]*\d|\d/;

/**
 * Formats a value with its column's unit, for a legend. `cell` is the text
 * of a cell of the column and `parsed` is that cell's value. The value is
 * then written the way the cell writes its own: the same decimals and
 * separators, the same "K" or "million" after it, and the unit on the same
 * side with the same spacing. A value of 10,000 or more that the cell writes
 * in full is shortened anyway ("12.5K"), because the card is narrow. Without
 * a cell the value is a short number, with a currency before it and any
 * other unit after.
 */
export const withUnit = (
  v: number,
  unit: string | null,
  cell: string = "",
  parsed: number = 0,
  now: number = Date.now(),
): string => {
  if (unit === ":") return clock(v);
  if (unit === "streak") return v > 0 ? `W${v}` : v < 0 ? `L${-v}` : "0";
  if (isDateUnit(unit)) return formatDate(v, unit, now);
  const text = stripNoise(cell);
  const found = NUMBER.exec(text);
  const token = found?.[0] ?? "";
  const before = text.slice(0, found?.index);
  const rest = text.slice(before.length + token.length);

  // How far the parsed value is from the cell's digits, in powers of ten: 0 for "7.50", 3 for "1,234" and "1.2K".
  const places = /[.,](\d+)$/.exec(token)?.[1]?.length ?? 0;
  const shift = Math.round(Math.log10((Math.abs(parsed) * 10 ** places) / Number(token.replace(/\D/g, "")))) || 0;
  // "K", "M", "bn" or "million" after a number that was scaled up. A range ("2 to 3,998") has a second number.
  const word = shift > 0 && !/\d/.test(rest) ? (/^ ?[kmbt][a-z]*/i.exec(rest)?.[0] ?? "") : "";
  const after = rest.slice(word.length);
  const fraction = word !== "" || shift === 0 ? places : 0;
  const separators = token.match(/\D/g) ?? [];
  const decimal = fraction > 0 ? (separators.at(-1) ?? ".") : separators[0] === "." ? "," : ".";
  const group = separators.find((c) => c !== decimal) ?? (/^\d{4}/.test(token) ? "" : decimal === "," ? "." : ",");

  const abs = Math.abs(v) / (word === "" ? 1 : 10 ** shift);
  const n = new Intl.NumberFormat(
    "en-US",
    abs >= 1e4 && word === ""
      ? { notation: "compact", maximumSignificantDigits: 3 }
      : {
          // Four significant digits at most, or three under 0.01, but never fewer decimals than the cell has.
          minimumFractionDigits: fraction,
          maximumFractionDigits: Math.max(fraction, Math.min(20, (abs < 0.01 ? 2 : 3) - Math.floor(Math.log10(abs)))),
        },
  )
    .format(abs)
    .replace(/[.,]/g, (c) => (c === "." ? decimal : group));
  const sign = v < 0 ? (text.includes("−") ? "−" : "-") : "";

  if (unit === null) return sign + n + word;
  const gaps = ["", " "];
  const trailing = gaps.find((gap) => after.startsWith(gap + unit));
  const leading = gaps.find((gap) => before.endsWith(unit + gap)) ?? (CURRENCY.test(unit) ? "" : undefined);
  return trailing === undefined && leading !== undefined
    ? sign + unit + leading + n + word
    : sign + n + word + (trailing ?? (unit === "%" || unit === "x" ? "" : " ")) + unit;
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
  const { dark = false, sharedWith = 1, aggregates = [], cells = [] } = context;
  /** An end of the scale, written like the cell that has that value, or else like the column's first number. */
  const end = (q: QuantitativeEncoding, v: number): string => {
    const at = q.values.indexOf(v);
    const row = at < 0 ? q.values.findIndex((x) => x !== null) : at;
    return withUnit(v, q.unit, cells[row], q.values[row] ?? 0);
  };
  const facts: string[] = [];
  if (e.kind === "quantitative" && e.transform === "log" && e.domain[0] > 0) facts.push(spread(...e.domain));
  if (centersOnZero(e)) facts.push("Centered on zero");
  if (sharedWith > 1) facts.push(`Found in ${sharedWith} tables`);
  if (aggregates.length > 0) facts.push(`Excludes total: ${aggregates.join(", ")}`);
  return {
    title: e.header || "Untitled column",
    status: status(e),
    stops: legendStops(e, palette, dark, dark ? MID.dark : MID.light).map(toCss),
    lo: e.kind === "quantitative" ? end(e, e.domain[0]) : (e.labels[0] ?? ""),
    hi: e.kind === "quantitative" ? end(e, e.domain[1]) : (e.labels.at(-1) ?? ""),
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
