import { test } from "node:test";
import assert from "node:assert/strict";
import { describeColumn, legendText, paletteStops, withUnit, type Legend } from "../src/color/legend.ts";
import { PALETTES, type PaletteId } from "../src/color/palettes.ts";
import { parseNumber, type NumberConvention } from "../src/read/parse.ts";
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

test("a change column that runs from loss to gain says it is centered on zero", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 3,
    header: "Change",
    polarity: "higher_is_better",
    transform: "linear",
    unit: "%",
    domain: [-19.5, 75],
    values: [],
    group: null,
    evidence,
  };
  const { status, lo, hi, facts } = describeColumn(e, "calm", { sharedWith: 1, aggregates: [] });
  assert.deepEqual(
    { status, lo, hi, facts },
    { status: "Higher is better · Linear scale", lo: "-19.5%", hi: "75%", facts: ["Centered on zero"] },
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

/** The ends of a column's legend, for cells read the way the judge reads them. */
const ends = (
  cells: readonly string[],
  over: { readonly convention?: NumberConvention; readonly domain?: readonly [number, number] } = {},
): readonly [string, string] => {
  const parsed = cells.map((c) => parseNumber(c, over.convention));
  const values = parsed.map((p) => p?.value ?? null);
  const nums = values.filter((v) => v !== null);
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 1,
    header: "Column",
    polarity: "neutral",
    transform: "linear",
    unit: parsed.find((p) => p !== null)?.unit ?? null,
    domain: over.domain ?? [Math.min(...nums), Math.max(...nums)],
    values,
    group: null,
    evidence,
  };
  const { lo, hi } = describeColumn(e, "calm", { cells });
  return [lo, hi];
};

test("the ends keep the decimals of their cells", () => {
  assert.deepEqual(ends(["$7.50", "$12.00", "$9.25"]), ["$7.50", "$12.00"]);
  assert.deepEqual(ends(["0.10", "2.00", "1.55"]), ["0.10", "2.00"]);
  assert.deepEqual(ends(["33.3333%", "12.5000%", "20.0000%"]), ["12.5000%", "33.3333%"]);
});

test("each end is written the way its own cell writes it", () => {
  assert.deepEqual(ends(["7.5", "7.50", "9.25", "12.00"]), ["7.5", "12.00"]);
  assert.deepEqual(ends(["512 GB", "1.5 GB", "64 GB"]), ["1.5 GB", "512 GB"]);
});

test("the unit sits where the cells put it", () => {
  assert.deepEqual(ends(["3°C", "11°C", "7°C"]), ["3°C", "11°C"]);
  assert.deepEqual(ends(["3 °C", "11 °C", "7 °C"]), ["3 °C", "11 °C"]);
  assert.deepEqual(ends(["24h", "33h", "30h"]), ["24h", "33h"]);
  assert.deepEqual(ends(["45%", "12%", "20%"]), ["12%", "45%"]);
  assert.deepEqual(ends(["45 %", "12 %", "20 %"]), ["12 %", "45 %"]);
  assert.deepEqual(ends(["$ 5.00", "$ 7.25", "$ 6.00"]), ["$ 5.00", "$ 7.25"]);
  assert.deepEqual(ends(["40 €", "55 €", "70 €"]), ["40 €", "70 €"]);
  assert.deepEqual(ends(["US$5.00", "US$7.25", "US$6.00"]), ["$5.00", "$7.25"]);
});

test("a decimal comma and its thousands separator are kept", () => {
  assert.deepEqual(ends(["7,50 €", "12,00 €", "1.299,00 €"], { convention: "comma-decimal" }), [
    "7,50 €",
    "1.299,00 €",
  ]);
  assert.deepEqual(ends(["1 234,50 €", "2 000,00 €", "7,50 €"], { convention: "comma-decimal" }), [
    "7,50 €",
    "2 000,00 €",
  ]);
  assert.deepEqual(ends(["1.250", "2.000", "9.999"], { convention: "comma-decimal" }), ["1.250", "9.999"]);
});

test("thousands are grouped only when the cells group them", () => {
  assert.deepEqual(ends(["1,250.00", "2,000.00", "9,999.00"]), ["1,250.00", "9,999.00"]);
  assert.deepEqual(ends(["1250.00", "2000.00", "9999.00"]), ["1250.00", "9999.00"]);
});

test("an end written with K, M or B stays compact", () => {
  assert.deepEqual(ends(["950", "1.2K", "3.4M"]), ["950", "3.4M"]);
  assert.deepEqual(ends(["$1.20B", "$0.85B", "$12.00B"]), ["$0.85B", "$12.00B"]);
  assert.deepEqual(ends(["$1.5 million", "$2 million", "$1.1 million"]), ["$1.1 million", "$2 million"]);
  assert.deepEqual(ends(["1.2k", "3.4k", "9.9k"], { domain: [950, 25000] }), ["0.95k", "25.0k"]);
  assert.deepEqual(ends(["12K", "45K", "200K"]), ["12K", "200K"]);
});

test("small ends keep their zeros", () => {
  assert.deepEqual(ends(["$0.0025", "$0.0100", "$0.0050"]), ["$0.0025", "$0.0100"]);
  assert.deepEqual(ends(["0.5", "2", "1"], { domain: [0.00000012345, 2] }), ["0.000000123", "2"]);
});

test("a value of 10,000 or more is shortened to fit the card", () => {
  assert.deepEqual(ends(["12,500", "48,000", "1,400,000,000"]), ["12.5K", "1.4B"]);
  assert.deepEqual(ends(["$12,500.00", "$48,000.00", "$20,000.00"]), ["$12.5K", "$48K"]);
});

test("negative ends keep the sign before the unit", () => {
  assert.deepEqual(ends(["-$5.50", "$3.00", "$12.25"]), ["-$5.50", "$12.25"]);
  assert.deepEqual(ends(["-3.5°C", "0.0°C", "11.0°C"]), ["-3.5°C", "11.0°C"]);
  assert.deepEqual(ends(["−3 °C", "4 °C", "11 °C"]), ["−3 °C", "11 °C"]);
  assert.deepEqual(ends(["-1.25%", "+0.50%", "+3.00%"]), ["-1.25%", "3.00%"]);
});

test("an end from another table of a shared scale takes the column's format", () => {
  assert.deepEqual(ends(["$1.25", "$3.00", "$10.00"], { domain: [0.1, 15] }), ["$0.10", "$15.00"]);
  assert.deepEqual(ends(["3°C", "7°C", "11°C"], { domain: [-2.5, 30] }), ["-2.5°C", "30°C"]);
  assert.deepEqual(ends(["7,50 €", "9,00 €", "12,00 €"], { convention: "comma-decimal", domain: [0.5, 1299] }), [
    "0,50 €",
    "1.299,00 €",
  ]);
});

test("a note, a change or a range in a cell stays out of the end", () => {
  assert.deepEqual(ends(["49.1% high effort", "61.0% with tools", "55.5%"]), ["49.1%", "61.0%"]);
  assert.deepEqual(ends(["740 (-16)", "812 (+4)", "655 (-2)"]), ["655", "812"]);
  assert.deepEqual(ends(["20–25", "26–30", "31–40"]), ["22.5", "35.5"]);
  assert.deepEqual(ends(["$0.10 / MTok", "$2.00 / MTok", "$1.25 / MTok"]), ["$0.10", "$2.00"]);
});

test("without the cells, the ends are short numbers", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 1,
    header: "Price",
    polarity: "lower_is_better",
    transform: "linear",
    unit: "$",
    domain: [7.5, 12],
    values: [7.5, 12, 9.25],
    group: null,
    evidence,
  };
  const { lo, hi } = describeColumn(e, "calm");
  assert.deepEqual([lo, hi], ["$7.5", "$12"]);
  assert.equal(withUnit(3, "°C"), "3 °C");
  assert.equal(withUnit(-5.5, "$"), "-$5.5");
  assert.equal(withUnit(45, "%"), "45%");
  assert.equal(withUnit(0, null), "0");
  assert.equal(withUnit(123.456, null), "123.5");
  assert.equal(withUnit(1234.5, "g"), "1,235 g");
  assert.equal(withUnit(0.0012345, null), "0.00123");
  assert.equal(withUnit(0.00000012345, "$"), "$0.000000123");
  assert.equal(withUnit(1.4e9, null), "1.4B");
  assert.equal(withUnit(-12500, "$"), "-$12.5K");
});

test("the sentence for a screen reader reads the ends as the cells write them", () => {
  const e: ColumnEncoding = {
    kind: "quantitative",
    col: 1,
    header: "Price",
    polarity: "lower_is_better",
    transform: "linear",
    unit: "$",
    domain: [7.5, 12],
    values: [7.5, 12, 9.25],
    group: null,
    evidence,
  };
  assert.equal(
    legendText([describeColumn(e, "calm", { cells: ["$7.50", "$12.00", "$9.25"] })]),
    "Shaded: lower is better, linear scale, from $7.50 to $12.00.",
  );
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
