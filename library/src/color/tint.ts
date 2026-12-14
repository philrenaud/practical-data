/**
 * Turns a scale color into a cell background that keeps the cell's text
 * readable. Callers supply the page's background and text colors.
 */
import { contrast, luminance, mixRgb, toDisplay, type Rgb } from "./color.ts";
import type { Tint } from "./palettes.ts";

/** True for a background dark enough to take a palette's dark ramp. */
export const isDark = (background: Rgb): boolean => luminance(background) < 0.2;

/** How far to move from the page background toward the scheme color, at full weight. */
const tintStrength = (background: Rgb): number => (isDark(background) ? 0.6 : 0.62);

/** WCAG AA is 4.5:1. The extra margin keeps text on the deepest reds legible. */
const MIN_CONTRAST = 5;

const NEAR_BLACK: Rgb = [17, 17, 17];
const WHITE: Rgb = [255, 255, 255];

/** A cell's background, and a text color when the page's own would be hard to read on it. */
export interface Fill {
  readonly background: Rgb;
  readonly text: Rgb | null;
}

/**
 * The background for one cell. The fill is the tint's color blended over
 * `page` by the tint's weight times the default strength. If text would fall
 * under `MIN_CONTRAST`, the fill moves back toward the page in steps. Each
 * step tries the page's own text color first, then near-black or white.
 * `text` is null when the page's text color passes.
 */
export const cellFill = (tint: Tint, page: Rgb, pageText: Rgb): Fill => {
  for (let strength = tintStrength(page) * tint.weight; strength > 0; strength -= 0.04) {
    // The page shows whole channel values, so contrast is measured on them.
    const background = toDisplay(mixRgb(page, tint.color, strength));
    if (contrast(background, pageText) >= MIN_CONTRAST) return { background, text: null };
    const alt = contrast(background, NEAR_BLACK) >= contrast(background, WHITE) ? NEAR_BLACK : WHITE;
    if (contrast(background, alt) >= MIN_CONTRAST) return { background, text: alt };
  }
  return { background: page, text: null };
};
