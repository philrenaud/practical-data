/**
 * Parses the CSS colors a site owner writes for the page background and text.
 * Only server-side code needs it: in a browser a canvas resolves every CSS
 * color, so this file stays out of the script-tag build.
 */
import { toDisplay, type Rgb } from "./color.ts";

/**
 * The colors `parseCssColor` reads, as far as a type can tell: hex, `rgb()`
 * and `hsl()`. It rules out color names and other functions, not every
 * malformed value.
 */
export type CssColor = `#${string}` | `${"rgb" | "hsl"}${"" | "a"}(${string})`;

/**
 * `S` when it could be a `CssColor`, and `CssColor` when it could not, so a
 * color name written in place is a compile-time error. A plain `string`, such
 * as a value read from configuration, passes and is checked when it is parsed.
 */
export type CssColorInput<S extends string> = string extends S ? S : Lowercase<S> extends CssColor ? S : CssColor;

const HEX = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const FUNCTION = /^(rgb|hsl)a?\((.*)\)$/i;
const TOKEN = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(%|deg|grad|rad|turn|)$/i;

/** Degrees in one of each hue unit. A hue with no unit is in degrees. */
const DEGREES: Readonly<Record<string, number>> = { "": 1, deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

type Token = readonly [value: number, unit: string];

const token = (text: string): Token | null => {
  const [, number, unit] = TOKEN.exec(text) ?? [];
  const value = Number(number);
  return unit !== undefined && Number.isFinite(value) ? [value, unit.toLowerCase()] : null;
};

/** A number, or a percentage of `whole`. */
const amount = ([value, unit]: Token, whole: number): number => (unit === "%" ? (value * whole) / 100 : value);

/** The CSS Color 4 conversion. `h` is in degrees; `s` and `l` are from 0 to 1. */
const hslToRgb = (h: number, s: number, l: number): Rgb => {
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number): number => {
    const k = (((n + h / 30) % 12) + 12) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [channel(0), channel(8), channel(4)];
};

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const functional = (name: string, body: string): Rgb | null => {
  const legacy = body.includes(",");
  const [channels = "", ...alpha] = legacy ? [] : body.split("/");
  const spaced = channels.trim().split(/\s+/);
  if (!legacy && (spaced.length !== 3 || alpha.length > 1)) return null;
  const tokens = (legacy ? body.split(",") : [...spaced, ...alpha]).map((t) => token(t.trim()));
  const [x, y, z, a] = tokens;
  if (tokens.length > 4 || !x || !y || !z || a === null) return null;
  if (a !== undefined && a[1] !== "" && a[1] !== "%") return null;
  const units = [x[1], y[1], z[1]];
  const plain = (unit: string): boolean => unit === "" || unit === "%";
  if (name === "rgb") {
    // The comma syntax takes three numbers or three percentages. The space syntax takes any mix.
    if (!units.every(plain) || (legacy && new Set(units).size > 1)) return null;
    return toDisplay([amount(x, 255), amount(y, 255), amount(z, 255)]);
  }
  // The comma syntax takes saturation and lightness as percentages only.
  if (x[1] === "%" || !plain(y[1]) || !plain(z[1]) || (legacy && (y[1] === "" || z[1] === ""))) return null;
  return toDisplay(hslToRgb(x[0] * DEGREES[x[1]]!, clamp01(amount(y, 100) / 100), clamp01(amount(z, 100) / 100)));
};

/**
 * Parses a hex, `rgb()` or `hsl()` color, in any syntax CSS Color 4 gives
 * them, into whole channels. An alpha value is ignored. Throws a `TypeError`
 * for anything else, such as a color name or `oklch()`.
 */
export const parseCssColor = (css: string): Rgb => {
  const text = css.trim();
  const hex = HEX.exec(text)?.[1];
  if (hex !== undefined) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join("") : hex;
    const n = Number.parseInt(full.slice(0, 6), 16);
    return [n >> 16, (n >> 8) & 0xff, n & 0xff];
  }
  const parts = FUNCTION.exec(text);
  const rgb = parts === null ? null : functional(parts[1]!.toLowerCase(), parts[2]!);
  if (rgb !== null) return rgb;
  throw new TypeError(
    `practical-data: expected a hex, rgb() or hsl() color, got "${css}". Color names and other functions such as oklch() are not supported.`,
  );
};
