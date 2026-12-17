/**
 * Maps each value of an encoding to a position on its scale, and each
 * position to a color. The DOM painter supplies each cell's background and
 * blends the color over it.
 *
 * Schemes:
 *  - Quantitative with a preferred direction: a diverging palette (see
 *    palettes.ts), oriented so the good end is always the "good" color. When
 *    the values run from below zero to above it, as a change or a margin
 *    does, zero takes the palette's middle, so every loss is on one side and
 *    every gain on the other. See `centersOnZero`.
 *  - Quantitative with no preferred direction: sequential yellow, green, and
 *    blue, because red and green would imply a judgment the data does not have.
 *  - Temperatures with no preferred direction: cool to warm, blue for the
 *    coldest value and red for the warmest, as weather maps show them. See
 *    `isTemperature` for what counts.
 *  - Ordinal labels: sequential purple. The order is certain, but which end
 *    is better usually is not.
 *
 * On dark backgrounds the sequential and ordinal scales ramp from the
 * background toward their hue, so the lowest value recedes instead of glowing.
 */
import { isTemperatureColumn } from "../read/temperature.ts";
import type { ColumnEncoding, QuantitativeEncoding } from "../types.ts";
import { parseColor, sliceRamp, type Rgb } from "./color.ts";
import { BREWER, divergingTint, fadeTint, overMid, type PaletteId, type Tint } from "./palettes.ts";

const SEQUENTIAL = sliceRamp(BREWER.YlGnBu, 0.08, 0.72);
const ORDINAL = sliceRamp(BREWER.Purples, 0.18, 0.78);
/** RdYlBu reversed, so 0 (coldest) is blue and 1 (warmest) is red. */
const TEMPERATURE = sliceRamp((t) => BREWER.RdYlBu(1 - t), 0.06, 0.94);
/** On dark pages the ends carry the color and middling values fade, as the diverging dark ramps do. */
const TEMPERATURE_DARK = { cold: parseColor("#6f9bd6"), warm: parseColor("#e0533f") } as const;

/**
 * True when a neutral number column is a temperature, so it gets the cool to
 * warm scheme instead of yellow to blue. See `isTemperatureColumn` for what
 * counts as a temperature. A column with a better end keeps its diverging
 * scale. The polarity question tells the model that weather temperatures have
 * no better end (see `TEMPERATURE_NOTE` in src/judge/questions.ts).
 */
export const isTemperature = (e: ColumnEncoding): boolean =>
  e.kind === "quantitative" && e.polarity === "neutral" && isTemperatureColumn(e.header, e.unit, e.domain);

const temperatureTint = (t: number, dark: boolean): Tint =>
  dark ? fadeTint(TEMPERATURE_DARK.cold, TEMPERATURE_DARK.warm, t) : { color: TEMPERATURE(t), weight: 1 };

/**
 * True when a directional number column's scale runs from below zero to above
 * it. Its diverging palette then turns at zero instead of halfway between the
 * ends: each side of zero spreads over its own half of the palette, so a
 * column of changes from -19% to +75% shows every decline on the bad side and
 * every rise on the good side. A column without a better end keeps its
 * sequential scale, because zero is not a turning point there.
 */
export const centersOnZero = (e: ColumnEncoding): boolean =>
  e.kind === "quantitative" && e.polarity !== "neutral" && e.domain[0] < 0 && e.domain[1] > 0;

/**
 * Maps a value to 0–1 across the encoding's domain, by value or by its
 * logarithm, or in two halves that meet at zero. Values outside the domain
 * map to its ends.
 */
const normalizer = (e: QuantitativeEncoding): ((v: number) => number) => {
  const [lo, hi] = e.domain;
  if (lo === hi) return () => 0.5;
  if (centersOnZero(e)) return (v) => Math.min(1, Math.max(0, v < 0 ? 0.5 - (0.5 * v) / lo : 0.5 + (0.5 * v) / hi));
  const f = e.transform === "log" && lo > 0 ? Math.log : (v: number) => v;
  const [from, span] = [f(lo), f(hi) - f(lo)];
  return (v) => (f(Math.min(hi, Math.max(lo, v))) - from) / span;
};

/**
 * The position of every data row on the column's scale, from 0 to 1, after
 * polarity. 1 is always "better", or "more" when there is no better. Null where
 * the cell is missing or excluded.
 */
export const positions = (e: ColumnEncoding, excludedRows: ReadonlySet<number> = new Set()): (number | null)[] => {
  if (e.kind === "ordinal") {
    const last = Math.max(1, e.order.length - 1);
    const index = new Map(e.order.map((label, i) => [label, i / last]));
    return e.values.map((v, row) => (v === null || excludedRows.has(row) ? null : (index.get(v) ?? null)));
  }
  const norm = normalizer(e);
  return e.values.map((v, row) => {
    if (v === null || excludedRows.has(row)) return null;
    const raw = norm(v);
    return e.polarity === "lower_is_better" ? 1 - raw : raw;
  });
};

/** The tint for position `t` on the encoding's scheme. */
export const schemeTint = (e: ColumnEncoding, palette: PaletteId, t: number, dark: boolean): Tint => {
  if (isTemperature(e)) return temperatureTint(t, dark);
  const single = e.kind === "ordinal" ? ORDINAL : e.polarity === "neutral" ? SEQUENTIAL : null;
  if (single === null) return divergingTint(palette, t, dark);
  return dark ? { color: single(1), weight: 0.2 + 0.8 * t } : { color: single(t), weight: 1 };
};

/** `n` positions from 0 to 1, evenly spaced. */
const steps = (n: number): number[] => Array.from({ length: n }, (_, i) => i / (n - 1));

/**
 * Gradient stops of a diverging palette, from its worst color to its best.
 * A fading palette passes through `mid`, which stands for the page.
 */
export const divergingStops = (palette: PaletteId, dark: boolean, mid: Rgb, n = 9): Rgb[] =>
  steps(n).map((t) => overMid(divergingTint(palette, t, dark), mid));

/**
 * Gradient stops for a legend, from the low value to the high value, before
 * polarity. A fading scheme passes through `mid`, which stands for the page.
 */
export const legendStops = (e: ColumnEncoding, palette: PaletteId, dark: boolean, mid: Rgb, n = 9): Rgb[] => {
  const at = steps(n);
  if (e.kind === "ordinal") return at.map(ORDINAL);
  if (isTemperature(e)) return at.map((t) => overMid(temperatureTint(t, dark), mid));
  if (e.polarity === "neutral") return at.map(SEQUENTIAL);
  if (centersOnZero(e)) {
    // Stops sit evenly between the ends of the domain, so each takes the color of its value.
    const [lo, hi] = e.domain;
    const values = at.map((t) => lo + (hi - lo) * t);
    return positions({ ...e, values } as ColumnEncoding).map((t) => overMid(divergingTint(palette, t!, dark), mid));
  }
  const stops = divergingStops(palette, dark, mid, n);
  return e.polarity === "lower_is_better" ? stops.reverse() : stops;
};
