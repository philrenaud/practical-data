import { test } from "node:test";
import assert from "node:assert/strict";
import { columnSummary, explainTable, plainReason, totalsNote } from "../src/core/explain.ts";
import type { ColumnEncoding, TableJudgment } from "../src/core/types.ts";

const evidence = {
  comparable: 0.95,
  polarity: { higher_is_better: 0.9, lower_is_better: 0.05, neutral: 0.05 },
  log: 0.2,
  orderConfidence: null,
};

const amount = (over: Partial<Extract<ColumnEncoding, { kind: "quantitative" }>> = {}): ColumnEncoding => ({
  kind: "quantitative",
  col: 1,
  header: "Price",
  polarity: "lower_is_better",
  transform: "linear",
  unit: "$",
  domain: [10, 90],
  values: [10, 50, 90],
  group: null,
  evidence,
  ...over,
});

test("a number column reads as an amount with its direction and scale", () => {
  assert.deepEqual(columnSummary(amount(), undefined), {
    kind: "Amount",
    detail: "lower is better · linear",
    on: true,
  });
  assert.deepEqual(columnSummary(amount({ transform: "log", group: "g1", polarity: "higher_is_better" }), undefined), {
    kind: "Amount",
    detail: "higher is better · log scale · shared scale",
    on: true,
  });
});

test("a temperature column reads cold to warm, as its legend does", () => {
  const e = amount({ header: "High °F", unit: "°F", polarity: "neutral", domain: [20, 95], values: [20, 60, 95] });
  assert.deepEqual(columnSummary(e, undefined), { kind: "Amount", detail: "cold to warm · linear", on: true });
});

test("date and weekday-time columns read earliest to latest", () => {
  assert.deepEqual(columnSummary(amount({ unit: "date" }), undefined), {
    kind: "Dates",
    detail: "earliest to latest",
    on: true,
  });
  assert.deepEqual(columnSummary(amount({ unit: "weektime" }), undefined), {
    kind: "Times",
    detail: "earliest to latest",
    on: true,
  });
});

test("ordered labels list their order as the page writes them", () => {
  const e: ColumnEncoding = {
    kind: "ordinal",
    col: 2,
    header: "Tier",
    polarity: "higher_is_better",
    order: ["bronze", "silver", "gold"],
    labels: ["Bronze", "Silver", "Gold"],
    values: ["gold", "bronze", "silver"],
    group: null,
    evidence: { ...evidence, orderConfidence: 0.9 },
  };
  assert.deepEqual(columnSummary(e, undefined), {
    kind: "Ordered labels",
    detail: "Bronze → Silver → Gold",
    on: true,
  });
});

test("a skipped column gives the judge's reason in plain words", () => {
  const skip = (reason: string) => ({ col: 0, header: "ID", reason, comparable: 0.1 });
  assert.deepEqual(columnSummary(undefined, skip("looks like identifier")), {
    kind: "Ignored",
    detail: "an identifier, not an amount",
    on: false,
  });
  assert.equal(columnSummary(undefined, skip("order is uncertain")).detail, "no order the model was sure of");
  assert.equal(columnSummary(undefined, skip("places follow the rows")).detail, "places that follow the row order");
  assert.equal(columnSummary(undefined, undefined).detail, "not comparable");
});

test("every reason the judge and profiler give has plain words", () => {
  const reasons = [
    ...["measure", "identifier", "time", "rank", "bins", "record", "threshold", "unknown"].map(
      (r) => `looks like ${r}`,
    ),
    ...["unordered kinds", "workflow states", "options", "scores or records", "names or versions", "unknown"].map(
      (r) => `labels look like ${r}`,
    ),
    "order is uncertain",
    "places follow the rows",
    "too few filled cells",
    "single value",
    "too many distinct values",
    "values are long text",
    "every value is unique",
    "dates or times",
    "map coordinates",
    "constant",
  ];
  for (const r of reasons) assert.notEqual(plainReason(r), r, `no plain words for "${r}"`);
  // These are plain already.
  assert.equal(plainReason("only two levels"), "only two levels");
  assert.equal(plainReason("days of the week"), "days of the week");
});

test("a table explains every column in order, naming unnamed ones by position", () => {
  const judgment: TableJudgment = {
    id: "t0",
    orientation: "columns",
    rowsScore: null,
    encodings: [amount()],
    skipped: [{ col: 0, header: "", reason: "every value is unique", comparable: null }],
    aggregateRows: [],
  };
  assert.deepEqual(explainTable(judgment, ["", "Price", "Notes"]), [
    { col: 0, header: "Column 1", kind: "Ignored", detail: "names", on: false },
    { col: 1, header: "Price", kind: "Amount", detail: "lower is better · linear", on: true },
    { col: 2, header: "Notes", kind: "Ignored", detail: "not comparable", on: false },
  ]);
});

test("totals rows are named, and no note is given without them", () => {
  assert.equal(totalsNote([]), null);
  assert.equal(totalsNote(["World"]), "Rows judged to be totals and kept out of the scale: “World”.");
  assert.equal(
    totalsNote(["Total", "Average"]),
    "Rows judged to be totals and kept out of the scale: “Total”, “Average”.",
  );
});
