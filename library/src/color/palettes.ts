/**
 * Diverging palettes for columns with a better and a worse end. Each palette
 * has a light ramp and a dark ramp. The painter picks one for each cell from
 * the background behind it, so there is no theme setting.
 *
 * Ramps run from bad to good. A `fade` ramp has no middle color. Values near
 * the middle fade to the page background, and only the ends carry color. Dark
 * ramps always fade, because a yellow or sand midpoint blended over a dark
 * page turns a dull olive.
 */
import { labRamp, mixLab, parseColor, splineRamp, type Ramp, type Rgb } from "./color.ts";

export type PaletteId = "brewer" | "calm" | "earth" | "vivid" | "teal" | "colorblind";

/** A color on a scale, and how strongly to apply it: 0 leaves the background and 1 is the full tint. */
export interface Tint {
  readonly color: Rgb;
  readonly weight: number;
}

/** Colors from bad to good. `fade` takes exactly the two end colors, and `through` takes three or more. */
type DivergingRamp =
  { readonly kind: "fade"; readonly bad: Rgb; readonly good: Rgb } | { readonly kind: "through"; readonly ramp: Ramp };

/** A smooth ramp through hex colors. */
const scheme = (...hex: readonly string[]): Ramp => splineRamp(hex.map(parseColor));

/**
 * ColorBrewer schemes, by Cynthia Brewer (colorbrewer2.org), Apache License
 * 2.0. Each scheme lists its colors from low to high.
 */
export const BREWER = {
  RdYlGn: scheme(
    "#a50026",
    "#d73027",
    "#f46d43",
    "#fdae61",
    "#fee08b",
    "#ffffbf",
    "#d9ef8b",
    "#a6d96a",
    "#66bd63",
    "#1a9850",
    "#006837",
  ),
  RdYlBu: scheme(
    "#a50026",
    "#d73027",
    "#f46d43",
    "#fdae61",
    "#fee090",
    "#ffffbf",
    "#e0f3f8",
    "#abd9e9",
    "#74add1",
    "#4575b4",
    "#313695",
  ),
  YlGnBu: scheme("#ffffd9", "#edf8b1", "#c7e9b4", "#7fcdbb", "#41b6c4", "#1d91c0", "#225ea8", "#253494", "#081d58"),
  Purples: scheme("#fcfbfd", "#efedf5", "#dadaeb", "#bcbddc", "#9e9ac8", "#807dba", "#6a51a3", "#54278f", "#3f007d"),
} as const satisfies Record<string, Ramp>;

const fade = (bad: string, good: string): DivergingRamp => ({
  kind: "fade",
  bad: parseColor(bad),
  good: parseColor(good),
});

const through = (...stops: readonly string[]): DivergingRamp => ({
  kind: "through",
  ramp: labRamp(stops.map(parseColor)),
});

/** Nine samples of a ColorBrewer ramp, short of its darkest ends, joined in CIELAB. */
const sampled = (ramp: Ramp, n = 9, lo = 0.04, hi = 0.96): DivergingRamp => ({
  kind: "through",
  ramp: labRamp(Array.from({ length: n }, (_, i) => ramp(lo + ((hi - lo) * i) / (n - 1)))),
});

const RAMPS: Readonly<Record<PaletteId, { readonly light: DivergingRamp; readonly dark: DivergingRamp }>> = {
  brewer: { light: sampled(BREWER.RdYlGn), dark: fade("#e0533f", "#2fae62") },
  calm: { light: fade("#d1495b", "#2a9d6f"), dark: fade("#ea6476", "#3cb882") },
  earth: { light: through("#c0583a", "#efe2c2", "#5b8a4e"), dark: fade("#dc7553", "#86b46f") },
  vivid: { light: through("#ef4444", "#fcd34d", "#22c55e"), dark: fade("#f87171", "#4ade80") },
  teal: { light: fade("#d6603b", "#1a8f9c"), dark: fade("#f07a52", "#2fb6c4") },
  colorblind: { light: sampled(BREWER.RdYlBu), dark: fade("#e0533f", "#6f9bd6") },
};

/** A name and a one-line description of each palette, for a settings control. */
export const PALETTES: Readonly<Record<PaletteId, { readonly label: string; readonly note: string }>> = {
  brewer: { label: "Brewer", note: "ColorBrewer RdYlGn, the classic red–yellow–green" },
  calm: { label: "Calm", note: "Rose and green; middling values stay plain" },
  earth: { label: "Earth", note: "Terracotta, sand and sage" },
  vivid: { label: "Vivid", note: "Bright red, amber and green" },
  teal: { label: "Vermilion–teal", note: "Easier for red–green color blindness; middling values stay plain" },
  colorblind: { label: "Red–blue", note: "ColorBrewer RdYlBu, safe for red–green color blindness" },
};

export const DEFAULT_PALETTE: PaletteId = "calm";

/** Checks against the ramps, not `PALETTES`, so an app that only shades does not bundle the descriptions. */
export const isPaletteId = (v: unknown): v is PaletteId => typeof v === "string" && Object.hasOwn(RAMPS, v);

/**
 * The tint between two end colors at position `t`. The nearer end gives the
 * color, and the distance from the middle gives the weight, so middling
 * values fade into the page.
 */
export const fadeTint = (bad: Rgb, good: Rgb, t: number): Tint => {
  const at = Math.min(1, Math.max(0, t));
  return { color: at < 0.5 ? bad : good, weight: Math.abs(2 * at - 1) ** 0.8 };
};

/** The tint for a position `t`, where 0 is worst and 1 is best. */
export const divergingTint = (palette: PaletteId, t: number, dark: boolean): Tint => {
  const ramp = RAMPS[palette][dark ? "dark" : "light"];
  return ramp.kind === "fade" ? fadeTint(ramp.bad, ramp.good, t) : { color: ramp.ramp(t), weight: 1 };
};

/** A tint as one color over `mid`, for a legend's gradient. */
export const overMid = ({ color, weight }: Tint, mid: Rgb): Rgb => (weight === 1 ? color : mixLab(mid, color, weight));
