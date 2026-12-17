import { test } from "node:test";
import assert from "node:assert/strict";
import { columnStats, statLine } from "../src/core/stats.ts";
import type { ColumnEncoding } from "../src/core/types.ts";

const evidence = {
  comparable: 0.95,
  polarity: { higher_is_better: 0.9, lower_is_better: 0.05, neutral: 0.05 },
  log: null,
  orderConfidence: null,
};

const amount = (values: readonly (number | null)[]): ColumnEncoding => ({
  kind: "quantitative",
  col: 1,
  header: "Preis",
  polarity: "lower_is_better",
  transform: "linear",
  unit: "€",
  domain: [319, 4153],
  values,
  group: null,
  evidence,
});

test("the stat line writes the low, median and high cells as the page does", () => {
  const cells = ["1.871,00 €", "319,00 €", "4.153,00 €", "", "2.004,50 €", "—"];
  const stats = columnStats(amount([1871, 319, 4153, null, 2004.5, null]), cells, new Set(), "rows");
  assert.equal(statLine(stats!), "low 319,00 € · median 2.004,50 € · high 4.153,00 € · 6 rows, 2 blank");
});

test("the median of an even count is the upper middle cell, as the profile samples it", () => {
  const stats = columnStats(amount([4, 1, 3, 2]), ["4", "1", "3", "2"], new Set(), "rows");
  assert.equal(statLine(stats!), "low 1 · median 3 · high 4 · 4 rows");
});

test("totals rows stay out of the stats, as they stay out of the scale", () => {
  const cells = ["10", "20", "30", "60"];
  const stats = columnStats(amount([10, 20, 30, 60]), cells, new Set([3]), "rows");
  assert.equal(statLine(stats!), "low 10 · median 20 · high 30 · 3 rows");
});

test("footnote markers are dropped from the written values", () => {
  const stats = columnStats(amount([5, 7, 9]), ["5[a]", "7", "9†"], new Set(), "rows");
  assert.equal(statLine(stats!), "low 5 · median 7 · high 9 · 3 rows");
});

test("ordered labels rank by their judged order", () => {
  const e: ColumnEncoding = {
    kind: "ordinal",
    col: 2,
    header: "Body",
    polarity: "neutral",
    order: ["light", "medium", "full"],
    labels: ["Light", "Medium", "Full"],
    values: ["full", "light", "medium", null, "medium"],
    group: null,
    evidence,
  };
  const stats = columnStats(e, ["Full", "Light", "Medium", "", "Medium"], new Set(), "rows");
  assert.equal(statLine(stats!), "low Light · median Medium · high Full · 5 rows, 1 blank");
});

test("a table judged by rows counts columns", () => {
  const stats = columnStats(amount([1, 2, 3]), ["1", "2", "3"], new Set(), "columns");
  assert.equal(statLine(stats!), "low 1 · median 2 · high 3 · 3 columns");
});

test("a column with no values has no stats", () => {
  assert.equal(columnStats(amount([null, null]), ["", ""], new Set(), "rows"), null);
});
