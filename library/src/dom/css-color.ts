/**
 * Resolves any CSS color to sRGB with the browser's own parser.
 */
import type { Rgb } from "../color/color.ts";

/** An sRGB color and its opacity, from 0 to 1. */
export interface Resolved {
  readonly rgb: Rgb;
  readonly alpha: number;
}

const TRANSPARENT: Resolved = { rgb: [0, 0, 0], alpha: 0 };
const MEMO_SIZE = 500;
const memo = new Map<string, Resolved>();
let ctx: CanvasRenderingContext2D | null = null;

/**
 * Returns the sRGB color and the alpha of any CSS color the browser can
 * parse, such as oklch(), color-mix(), or a named color. The color is drawn
 * to a one-pixel canvas and read back, so the browser does the conversion.
 * Text the browser cannot parse resolves to transparent.
 */
export const resolveCssColor = (css: string): Resolved => {
  const hit = memo.get(css);
  if (hit !== undefined) return hit;
  ctx ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  let out = TRANSPARENT;
  if (ctx !== null) {
    ctx.clearRect(0, 0, 1, 1);
    // An invalid color leaves fillStyle as it was, so reset it to transparent first.
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
    out = { rgb: [r, g, b], alpha: a / 255 };
  }
  if (memo.size >= MEMO_SIZE) memo.clear();
  memo.set(css, out);
  return out;
};
