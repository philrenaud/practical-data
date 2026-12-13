/**
 * Color arithmetic: parsing, mixing in sRGB and CIELAB, and the WCAG contrast
 * ratio. Colors are RGB triples with channels from 0 to 255. The CIELAB
 * conversion uses the D50 white point, and gives the same results as
 * d3-color and d3-interpolate, which the browser extension uses.
 */

/** Red, green and blue, each from 0 to 255. */
export type Rgb = readonly [r: number, g: number, b: number];

/** A function from a position, 0 to 1, to a color. */
export type Ramp = (t: number) => Rgb;

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const FUNCTIONAL = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i;

/**
 * Parses "#rgb", "#rrggbb", "rgb(r, g, b)" or "rgb(r g b)". An alpha value is
 * ignored. Throws a `TypeError` for anything else, such as a color name.
 * In a browser, `resolveCssColor` turns any CSS color into one of these.
 */
export const parseColor = (css: string): Rgb => {
  const text = css.trim();
  const hex = HEX.exec(text)?.[1];
  if (hex !== undefined) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    const n = Number.parseInt(full, 16);
    return [n >> 16, (n >> 8) & 0xff, n & 0xff];
  }
  const parts = FUNCTIONAL.exec(text);
  if (parts === null) throw new TypeError(`practical-data: expected a hex or rgb() color, got "${css}"`);
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])];
};

/** Reads `2n` hex digits per color from one string of `n` colors, as ColorBrewer schemes are written. */
export const parseScheme = (hex: string): Rgb[] => (hex.match(/.{6}/g) ?? []).map((c) => parseColor(`#${c}`));

/** The color a screen shows: each channel a whole number from 0 to 255. */
export const toDisplay = (c: Rgb): Rgb => {
  const channel = (v: number): number => Math.round(Math.min(255, Math.max(0, v)));
  return [channel(c[0]), channel(c[1]), channel(c[2])];
};

/** Formats a color as "rgb(r, g, b)", as a screen shows it. */
export const toCss = (c: Rgb): string => `rgb(${toDisplay(c).join(", ")})`;

/** Mixes two colors channel by channel. `t` is 0 for `a` and 1 for `b`. The channels can hold fractions. */
export const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

// ── CIELAB ──────────────────────────────────────────────────────────────────

type Lab = readonly [l: number, a: number, b: number];

/** The D50 white point. */
const WHITE = [0.96422, 1, 0.82521] as const;
const T0 = 4 / 29;
const T1 = 6 / 29;
const T2 = 3 * T1 * T1;
const T3 = T1 * T1 * T1;

const toLinear = (v: number): number => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number): number => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const labF = (t: number): number => (t > T3 ? Math.cbrt(t) : t / T2 + T0);
const labInverse = (t: number): number => (t > T1 ? t * t * t : T2 * (t - T0));

const toLab = (c: Rgb): Lab => {
  const [r, g, b] = [toLinear(c[0]), toLinear(c[1]), toLinear(c[2])];
  const y = labF((0.2225045 * r + 0.7168786 * g + 0.0606169 * b) / WHITE[1]);
  // A gray has no chroma. Setting x and z to y keeps rounding from giving it some.
  const gray = r === g && g === b;
  const x = gray ? y : labF((0.4360747 * r + 0.3850649 * g + 0.1430804 * b) / WHITE[0]);
  const z = gray ? y : labF((0.0139322 * r + 0.0971045 * g + 0.7141733 * b) / WHITE[2]);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};

const fromLab = ([l, a, b]: Lab): Rgb => {
  const fy = (l + 16) / 116;
  const x = WHITE[0] * labInverse(fy + a / 500);
  const y = WHITE[1] * labInverse(fy);
  const z = WHITE[2] * labInverse(fy - b / 200);
  return [
    fromLinear(3.1338561 * x - 1.6168667 * y - 0.4906146 * z),
    fromLinear(-0.9787684 * x + 1.9161415 * y + 0.033454 * z),
    fromLinear(0.0719453 * x - 0.2289914 * y + 1.4052427 * z),
  ];
};

/**
 * Mixes two colors in CIELAB, where equal steps look equal. A mix in sRGB of
 * red and green passes through a dark brown; this one does not. Returns a
 * display color.
 */
export const mixLab = (a: Rgb, b: Rgb, t: number): Rgb => {
  const [p, q] = [toLab(a), toLab(b)];
  return toDisplay(fromLab([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]));
};

// ── Ramps ───────────────────────────────────────────────────────────────────

/** A ramp through `stops` at equal intervals, mixed in CIELAB between neighbors. Needs two stops or more. */
export const labRamp = (stops: readonly Rgb[]): Ramp => {
  const last = stops.length - 1;
  return (t) => {
    const at = clamp01(t) * last;
    const i = Math.min(Math.floor(at), last - 1);
    return mixLab(stops[i]!, stops[i + 1]!, at - i);
  };
};

/**
 * A smooth ramp near `stops`: a uniform cubic B-spline over each channel. It
 * reaches the first and last stop and passes close to the others. ColorBrewer
 * schemes are drawn this way, as d3-scale-chromatic draws them.
 */
export const splineRamp = (stops: readonly Rgb[]): Ramp => {
  const n = stops.length - 1;
  return (t) => {
    const at = clamp01(t);
    const i = at >= 1 ? n - 1 : Math.floor(at * n);
    const u = (at - i / n) * n;
    const [u2, u3] = [u * u, u * u * u];
    const channel = (k: 0 | 1 | 2): number => {
      const [v1, v2] = [stops[i]![k], stops[i + 1]![k]];
      // Past either end, the spline continues the line through the last two stops.
      const v0 = i > 0 ? stops[i - 1]![k] : 2 * v1 - v2;
      const v3 = i < n - 1 ? stops[i + 2]![k] : 2 * v2 - v1;
      return (
        ((1 - 3 * u + 3 * u2 - u3) * v0 + (4 - 6 * u2 + 3 * u3) * v1 + (1 + 3 * u + 3 * u2 - 3 * u3) * v2 + u3 * v3) / 6
      );
    };
    return toDisplay([channel(0), channel(1), channel(2)]);
  };
};

/** The part of `ramp` from `lo` to `hi`. It keeps a scheme off its near-white and near-black ends. */
export const sliceRamp =
  (ramp: Ramp, lo: number, hi: number): Ramp =>
  (t) =>
    ramp(lo + (hi - lo) * clamp01(t));

// ── Contrast ────────────────────────────────────────────────────────────────

/** The WCAG 2 relative luminance, from 0 to 1. */
export const luminance = (c: Rgb): number => {
  // WCAG 2 states this threshold, 0.03928. The sRGB standard's 0.04045 gives the same result for 8-bit channels.
  const lin = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
};

/** The WCAG 2 contrast ratio of two colors, from 1 to 21. */
export const contrast = (a: Rgb, b: Rgb): number => {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
