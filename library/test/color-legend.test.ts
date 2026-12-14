import { test } from "node:test";
import assert from "node:assert/strict";
import { describeColumn, legendText, paletteStops, withUnit, type Legend } from "../src/color/legend.ts";
import { PALETTES, type PaletteId } from "../src/color/palettes.ts";
import type { ColumnEncoding } from "../src/types.ts";

const evidence = {
  comparable: 0.98,
  polarity: { higher_is_better: 0, lower_is_better: 0.98, neutral: 0 },
  log: 1,
  orderConfidence: 0.98,
};

test("a shared, log-scaled price column", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 2,
    header: "Cached input",
    polarity: "lower_is_better",
    transform: "log",
    unit: "$",
    domain: [0.01, 2],
    values: [],
    group: "shared:1",
    evidence,
  };
  const { status, lo, hi, facts } = describeColumn(e, "calm", { sharedWith: 3, aggregates: [] });
  assert.deepEqual(
    { status, lo, hi, facts },
    {
      status: "Lower is better · Log scale",
      lo: "$0.01",
      hi: "$2",
      facts: ["200× range", "Found in 3 tables"],
    },
  );
});

test("a linear column that excludes a totals row", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 1,
    header: "Population",
    polarity: "neutral",
    transform: "linear",
    unit: null,
    domain: [35, 1.4e9],
    values: [],
    group: null,
    evidence,
  };
  const { status, facts } = describeColumn(e, "calm", { sharedWith: 1, aggregates: ["World"] });
  assert.deepEqual(
    { status, facts },
    { status: "No better direction · Linear scale", facts: ["Excludes total: World"] },
  );
});

test("ranked categories show their first and last level as extents", () => {
  const e: ColumnEncoding = {
    kind: "ordinal",
    col: 1,
    header: "Category",
    polarity: "neutral",
    order: ["lightweight", "versatile", "powerful"],
    labels: ["Lightweight", "Versatile", "Powerful"],
    values: [],
    group: null,
    evidence,
  };
  const { status, lo, hi, facts } = describeColumn(e, "calm", { sharedWith: 1, aggregates: [] });
  assert.deepEqual(
    { status, lo, hi, facts },
    { status: "Ranked categories · 3 levels", lo: "Lightweight", hi: "Powerful", facts: [] },
  );
});

test("duration extents read back as clock values", () => {
  assert.equal(withUnit(179, ":"), "2:59");
  assert.equal(withUnit(185, ":"), "3:05");
  assert.equal(withUnit(3723, ":"), "1:02:03");
  assert.equal(withUnit(6, "streak"), "W6");
  assert.equal(withUnit(-5, "streak"), "L5");
});

test("a date column reads as dates, earliest to latest", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 0,
    header: "Released",
    polarity: "neutral",
    transform: "linear",
    unit: "month",
    domain: [Date.UTC(1993, 11, 1), Date.UTC(2001, 5, 1)],
    values: [],
    group: null,
    evidence: {
      comparable: 1,
      polarity: { higher_is_better: 0, lower_is_better: 0, neutral: 1 },
      log: null,
      orderConfidence: null,
    },
  };
  const { status, lo, hi } = describeColumn(e, "calm", { sharedWith: 1, aggregates: [] });
  assert.deepEqual({ status, lo, hi }, { status: "Dates · Earliest to latest", lo: "Dec 1993", hi: "Jun 2001" });
});

test("a column of times without dates reads as times", () => {
  const MONDAY = 4 * 86_400_000;
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 0,
    header: "Kickoff",
    polarity: "neutral",
    transform: "linear",
    unit: "weektime",
    domain: [MONDAY + 3 * 86_400_000 + 20.25 * 3_600_000, MONDAY + 7 * 86_400_000 + 20.25 * 3_600_000],
    values: [],
    group: null,
    evidence: {
      comparable: 1,
      polarity: { higher_is_better: 0, lower_is_better: 0, neutral: 1 },
      log: null,
      orderConfidence: null,
    },
  };
  const { status, lo, hi } = describeColumn(e, "calm", { sharedWith: 1, aggregates: [] });
  assert.deepEqual({ status, lo, hi }, { status: "Times · Earliest to latest", lo: "Thu 8:15 PM", hi: "Mon 8:15 PM" });
});

test("a neutral temperature column reads cold to warm", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 2,
    header: "Temp.",
    polarity: "neutral",
    transform: "linear",
    unit: "°",
    domain: [2, 5],
    values: [],
    group: null,
    evidence,
  };
  const { status, lo, hi } = describeColumn(e, "calm", { sharedWith: 1, aggregates: [] });
  assert.deepEqual({ status, lo, hi }, { status: "Cold to warm · Linear scale", lo: "2 °", hi: "5 °" });
});

const legend = (over: Partial<Legend>): Legend => ({
  title: "Price",
  status: "Lower is better · Log scale",
  stops: [],
  lo: "$0.01",
  hi: "$2",
  facts: [],
  ...over,
});

test("a legend reads as one sentence, with its facts after it", () => {
  assert.equal(legendText([legend({})]), "Shaded: lower is better, log scale, from $0.01 to $2.");
  assert.equal(
    legendText([legend({ facts: ["200× range", "Found in 3 tables"] })]),
    "Shaded: lower is better, log scale, from $0.01 to $2. 200× range. Found in 3 tables.",
  );
});

test("the units and labels of the ends keep their case", () => {
  assert.equal(
    legendText([legend({ status: "Ranked categories · 3 levels", lo: "Lightweight", hi: "Powerful" })]),
    "Shaded: ranked categories, 3 levels, from Lightweight to Powerful.",
  );
});

test("a legend without ends leaves the range out", () => {
  assert.equal(
    legendText([legend({ status: "Ranked categories · 0 levels", lo: "", hi: "" })]),
    "Shaded: ranked categories, 0 levels.",
  );
});

test("a header over several shaded columns names each one", () => {
  assert.equal(
    legendText([
      legend({}),
      legend({ title: "Battery", status: "Higher is better · Linear scale", lo: "24 h", hi: "33 h" }),
    ]),
    "Price shaded: lower is better, log scale, from $0.01 to $2. Battery shaded: higher is better, linear scale, from 24 h to 33 h.",
  );
});

test("a palette's swatch runs from its worst color to its best", () => {
  // Calm has two end colors, and its middle fades to a stand-in for the page.
  const calm = paletteStops("calm");
  assert.equal(calm.length, 9);
  assert.deepEqual([calm[0], calm[4], calm[8]], ["rgb(209, 73, 91)", "rgb(233, 230, 223)", "rgb(42, 157, 111)"]);
  const dark = paletteStops("calm", "dark");
  assert.deepEqual([dark[0], dark[4], dark[8]], ["rgb(234, 100, 118)", "rgb(58, 56, 64)", "rgb(60, 184, 130)"]);
  // Vivid passes through a color of its own.
  const vivid = paletteStops("vivid");
  assert.deepEqual([vivid[0], vivid[4], vivid[8]], ["rgb(239, 68, 68)", "rgb(252, 211, 77)", "rgb(34, 197, 94)"]);
});

test("a swatch has the colors of the legend of a column where higher is better", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 1,
    header: "Battery",
    polarity: "higher_is_better",
    transform: "linear",
    unit: "h",
    domain: [24, 33],
    values: [],
    group: null,
    evidence,
  };
  for (const id of Object.keys(PALETTES) as PaletteId[])
    for (const scheme of ["light", "dark"] as const)
      assert.deepEqual(paletteStops(id, scheme), describeColumn(e, id, { dark: scheme === "dark" }).stops, id);
});
