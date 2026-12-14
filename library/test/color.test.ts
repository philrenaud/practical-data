import { test } from "node:test";
import assert from "node:assert/strict";
import { contrast, labRamp, luminance, mixLab, mixRgb, parseColor, sliceRamp, toCss } from "../src/color/color.ts";
import { parseCssColor } from "../src/color/css.ts";
import { BREWER } from "../src/color/palettes.ts";

test("parses hex and rgb() colors", () => {
  assert.deepEqual(parseColor("#d1495b"), [209, 73, 91]);
  assert.deepEqual(parseColor("#FFF"), [255, 255, 255]);
  assert.deepEqual(parseColor("rgb(15, 17, 21)"), [15, 17, 21]);
  assert.deepEqual(parseColor(" rgb(15 17 21 / 50%) "), [15, 17, 21]);
  assert.deepEqual(parseColor("rgba(15,17,21,0.5)"), [15, 17, 21]);
});

test("rejects colors it cannot parse, instead of shading with black", () => {
  for (const css of ["rebeccapurple", "oklch(60% 0.1 20)", "#12345", ""]) {
    assert.throws(() => parseColor(css), TypeError, css);
  }
});

test("formats a color as the screen shows it", () => {
  assert.equal(toCss([12.4, 255.6, -3]), "rgb(12, 255, 0)");
});

test("mixes in sRGB channel by channel", () => {
  assert.deepEqual(mixRgb([0, 100, 200], [100, 200, 0], 0.25), [25, 125, 150]);
});

// The expected colors in the next three tests are what d3-interpolate and d3-scale-chromatic give.

test("mixes in CIELAB, where red to green does not pass through brown", () => {
  assert.deepEqual(mixLab([209, 73, 91], [42, 157, 111], 0), [209, 73, 91]);
  assert.deepEqual(mixLab([209, 73, 91], [42, 157, 111], 0.5), [150, 126, 100]);
  assert.deepEqual(mixLab([209, 73, 91], [42, 157, 111], 1), [42, 157, 111]);
  assert.deepEqual(mixLab([128, 128, 128], [255, 255, 255], 0.5), [189, 189, 189]);
});

test("a ramp through stops reaches each stop", () => {
  const ramp = labRamp([parseColor("#c0583a"), parseColor("#efe2c2"), parseColor("#5b8a4e")]);
  assert.deepEqual(ramp(0), [192, 88, 58]);
  assert.deepEqual(ramp(0.5), [239, 226, 194]);
  assert.deepEqual(ramp(1), [91, 138, 78]);
  assert.deepEqual(ramp(0.25), [220, 157, 123]);
  assert.deepEqual(ramp(7), [91, 138, 78]);
});

test("ColorBrewer ramps match d3-scale-chromatic", () => {
  assert.deepEqual(BREWER.RdYlGn(0), [165, 0, 38]);
  assert.deepEqual(BREWER.RdYlGn(0.5), [249, 247, 174]);
  assert.deepEqual(BREWER.RdYlGn(1), [0, 104, 55]);
  assert.deepEqual(BREWER.YlGnBu(0.3), [169, 221, 183]);
  assert.deepEqual(BREWER.Purples(0.77), [102, 74, 160]);
  assert.deepEqual(sliceRamp(BREWER.RdYlBu, 0.06, 0.94)(0), BREWER.RdYlBu(0.06));
});

test("luminance and contrast follow WCAG 2", () => {
  assert.equal(luminance([255, 255, 255]), 1);
  assert.equal(luminance([0, 0, 0]), 0);
  assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21);
  assert.equal(contrast([255, 255, 255], [0, 0, 0]), 21);
  // #767676 is the lightest gray that passes AA on white.
  assert.ok(contrast([118, 118, 118], [255, 255, 255]) >= 4.5);
  assert.ok(contrast([119, 119, 119], [255, 255, 255]) < 4.5);
});

// ── Page colors ─────────────────────────────────────────────────────────────

// The expected colors are what CSS Color 4 defines, rounded to whole channels as a browser serializes them.

test("parses hex with 3, 4, 6 or 8 digits, and ignores the alpha digits", () => {
  assert.deepEqual(parseCssColor("#d1495b"), [209, 73, 91]);
  assert.deepEqual(parseCssColor("#FFF"), [255, 255, 255]);
  assert.deepEqual(parseCssColor("#d1495b80"), [209, 73, 91]);
  assert.deepEqual(parseCssColor("#f00c"), [255, 0, 0]);
  assert.deepEqual(parseCssColor(" #0A141E "), [10, 20, 30]);
});

test("parses rgb() with commas or spaces, numbers or percentages", () => {
  assert.deepEqual(parseCssColor("rgb(15, 17, 21)"), [15, 17, 21]);
  assert.deepEqual(parseCssColor("rgb(15,17,21)"), [15, 17, 21]);
  assert.deepEqual(parseCssColor("rgb(15 17 21)"), [15, 17, 21]);
  assert.deepEqual(parseCssColor("RGB( 15  17  21 )"), [15, 17, 21]);
  assert.deepEqual(parseCssColor("rgb(100%, 0%, 50%)"), [255, 0, 128]);
  assert.deepEqual(parseCssColor("rgb(10% 20% 30%)"), [26, 51, 77]);
  assert.deepEqual(parseCssColor("rgb(100% 0 51)"), [255, 0, 51]);
});

test("ignores an alpha value in rgb() and rgba()", () => {
  assert.deepEqual(parseCssColor("rgba(15,17,21,0.5)"), [15, 17, 21]);
  assert.deepEqual(parseCssColor("rgba(15, 17, 21, 50%)"), [15, 17, 21]);
  assert.deepEqual(parseCssColor(" rgb(15 17 21 / 50%) "), [15, 17, 21]);
  assert.deepEqual(parseCssColor("rgb(15 17 21/.5)"), [15, 17, 21]);
  assert.deepEqual(parseCssColor("rgba(15 17 21 / 1)"), [15, 17, 21]);
});

test("clamps and rounds rgb() channels", () => {
  assert.deepEqual(parseCssColor("rgb(300 -20 0)"), [255, 0, 0]);
  assert.deepEqual(parseCssColor("rgb(120% -5% 0%)"), [255, 0, 0]);
  assert.deepEqual(parseCssColor("rgb(12.6 .4 1e2)"), [13, 0, 100]);
  assert.deepEqual(parseCssColor("rgb(12.5 127.5 254.5)"), [13, 128, 255]);
});

test("parses hsl() with commas or spaces", () => {
  assert.deepEqual(parseCssColor("hsl(0 100% 50%)"), [255, 0, 0]);
  assert.deepEqual(parseCssColor("hsl(120 100% 25%)"), [0, 128, 0]);
  assert.deepEqual(parseCssColor("hsl(120, 100%, 25%)"), [0, 128, 0]);
  assert.deepEqual(parseCssColor("hsl(240,100%,50%)"), [0, 0, 255]);
  assert.deepEqual(parseCssColor("HSL(210 50% 40%)"), [51, 102, 153]);
  assert.deepEqual(parseCssColor("hsl(270 50% 40%)"), [102, 51, 153]);
  assert.deepEqual(parseCssColor("hsl(38.824 100% 50%)"), [255, 165, 0]);
  assert.deepEqual(parseCssColor("hsl(0 0% 100%)"), [255, 255, 255]);
  assert.deepEqual(parseCssColor("hsl(0 0% 0%)"), [0, 0, 0]);
  assert.deepEqual(parseCssColor("hsl(30 100 50)"), [255, 128, 0]);
});

test("ignores an alpha value in hsl() and hsla()", () => {
  assert.deepEqual(parseCssColor("hsla(0, 0%, 50%, 0.3)"), [128, 128, 128]);
  assert.deepEqual(parseCssColor("hsl(120 100% 25% / 50%)"), [0, 128, 0]);
  assert.deepEqual(parseCssColor("hsla(120 100% 25% / .5)"), [0, 128, 0]);
});

test("reads a hue in degrees, turns, radians or gradians, and wraps it", () => {
  assert.deepEqual(parseCssColor("hsl(180deg 100% 50%)"), [0, 255, 255]);
  assert.deepEqual(parseCssColor("hsl(0.5turn 100% 50%)"), [0, 255, 255]);
  assert.deepEqual(parseCssColor("hsl(3.14159265rad 100% 50%)"), [0, 255, 255]);
  assert.deepEqual(parseCssColor("hsl(200grad 100% 50%)"), [0, 255, 255]);
  assert.deepEqual(parseCssColor("hsl(0.25TURN, 100%, 50%)"), [128, 255, 0]);
  assert.deepEqual(parseCssColor("hsl(-120 100% 50%)"), [0, 0, 255]);
  assert.deepEqual(parseCssColor("hsl(480 100% 50%)"), [0, 255, 0]);
});

test("clamps hsl() saturation and lightness", () => {
  assert.deepEqual(parseCssColor("hsl(0 150% 50%)"), [255, 0, 0]);
  assert.deepEqual(parseCssColor("hsl(0 -20% 50%)"), [128, 128, 128]);
  assert.deepEqual(parseCssColor("hsl(0 100% 120%)"), [255, 255, 255]);
});

const MALFORMED = [
  "",
  "rebeccapurple",
  "transparent",
  "oklch(60% 0.1 20)",
  "lab(50% 0 0)",
  "color(srgb 1 0 0)",
  "#12345",
  "#1234567",
  "#ggg",
  "d1495b",
  "rgb()",
  "rgb(1, 2)",
  "rgb(1 2 3 4)",
  "rgb(1, 2 3)",
  "rgb(1 2 3, 0.5)",
  "rgb(1,2,3,4,5)",
  "rgb(1,,3)",
  "rgb(10%, 20, 30)",
  "rgb(1deg 2 3)",
  "rgb(a b c)",
  "rgb(none 0 0)",
  "rgb(1 2 3 / )",
  "rgb(1 2 3 / 50deg)",
  "rgb(1 2 3 / 0.5 / 0.5)",
  "rgb(1 2 3",
  "rgb 1 2 3",
  "hsl(120, 100, 25)",
  "hsl(120% 100% 25%)",
  "hsl(120 100deg 25%)",
  "hsl(120px 100% 25%)",
  "hsl(1e999 100% 50%)",
  "hsl(120 100%)",
  "hwb(120 0% 50%)",
];

test("rejects page colors it cannot parse", () => {
  for (const css of MALFORMED) assert.throws(() => parseCssColor(css), TypeError, css);
});

test("the error names the accepted forms and the input", () => {
  assert.throws(() => parseCssColor("tomato"), {
    name: "TypeError",
    message:
      'practical-data: expected a hex, rgb() or hsl() color, got "tomato". Color names and other functions such as oklch() are not supported.',
  });
});
