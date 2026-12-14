import { test } from "node:test";
import assert from "node:assert/strict";
import { contrast, type Rgb } from "../src/color/color.ts";
import { divergingTint, PALETTES, type PaletteId } from "../src/color/palettes.ts";
import { cellFill, isDark } from "../src/color/tint.ts";

/** A page background and its text color. */
const pages: readonly (readonly [Rgb, Rgb])[] = [
  [
    [255, 255, 255],
    [34, 34, 34],
  ],
  // Link-blue text on cream.
  [
    [246, 243, 238],
    [0, 0, 238],
  ],
  [
    [15, 17, 21],
    [230, 230, 230],
  ],
  // Muted text on dark.
  [
    [15, 17, 21],
    [154, 163, 178],
  ],
  // Wikipedia's category purple.
  [
    [161, 136, 252],
    [32, 33, 34],
  ],
];

test("text keeps 5:1 contrast on every palette, step, and page, or the cell is left plain", () => {
  for (const [page, text] of pages) {
    for (const id of Object.keys(PALETTES) as PaletteId[]) {
      for (let i = 0; i <= 20; i++) {
        const out = cellFill(divergingTint(id, i / 20, isDark(page)), page, text);
        assert.ok(
          contrast(out.background, out.text ?? text) >= 5 || out.background === page,
          `${id} on ${page} at t=${i / 20}: ${out.background} with ${out.text ?? text}`,
        );
      }
    }
  }
});

test("a full tint on white is the color mixed 62% over the page", () => {
  assert.deepEqual(cellFill({ color: [0, 100, 200], weight: 1 }, [255, 255, 255], [17, 17, 17]), {
    background: [97, 159, 221],
    text: null,
  });
});

test("a tint with no weight leaves the page color", () => {
  const page: Rgb = [255, 255, 255];
  assert.equal(cellFill({ color: [200, 0, 0], weight: 0 }, page, [17, 17, 17]).background, page);
});
