import { test } from "node:test";
import assert from "node:assert/strict";
import { contrast, labRamp, luminance, mixLab, mixRgb, parseColor, sliceRamp, toCss } from "../src/color/color.ts";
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
