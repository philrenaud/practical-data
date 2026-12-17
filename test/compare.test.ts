import { test } from "node:test";
import assert from "node:assert/strict";
import type { ColumnEncoding, PageJudgment, Polarity } from "../src/core/types.ts";
import {
  byFewestMisses,
  directionsTable,
  missCount,
  missesTable,
  scoreRun,
  type ModelRow,
} from "../scripts/lib/compare.ts";
import type { PageExpect } from "../scripts/lib/score.ts";

const column = (header: string, polarity: Polarity): ColumnEncoding => ({
  kind: "quantitative",
  col: 0,
  header,
  polarity,
  transform: "linear",
  unit: null,
  domain: [0, 1],
  values: [0, 1],
  group: null,
  evidence: {
    comparable: 1,
    polarity: { higher_is_better: 0, lower_is_better: 0, neutral: 0 },
    log: null,
    orderConfidence: null,
  },
});

const page = (encodings: ColumnEncoding[], usage = { inputTokens: 100, requests: 2 }): PageJudgment => ({
  url: "https://gadgets.example/list",
  model: "invented-model",
  tables: [{ id: "t0", orientation: "columns", rowsScore: null, encodings, skipped: [], aggregateRows: [] }],
  failed: [],
  usage,
});

const expectations: Record<string, PageExpect> = {
  gadgets: {
    t0: {
      Price: { kind: "quantitative", polarity: ["lower_is_better"] },
      Rating: { kind: "quantitative", polarity: ["higher_is_better"] },
      Height: { kind: "quantitative", polarity: ["neutral"] },
      Mass: { kind: "quantitative", polarity: ["lower_is_better", "neutral"] },
      Serial: "none",
    },
  },
};

test("a run that matches every label passes every check, and kinds with no labels count zero", () => {
  const run = {
    gadgets: page([
      column("Price", "lower_is_better"),
      column("Rating", "higher_is_better"),
      column("Height", "neutral"),
      column("Mass", "neutral"),
    ]),
  };
  assert.deepEqual(scoreRun(run, expectations, ["gadgets"]), {
    kinds: {
      detect: { ok: 5, total: 5 },
      polarity: { ok: 4, total: 4 },
      transform: { ok: 0, total: 0 },
      order: { ok: 0, total: 0 },
      aggregates: { ok: 0, total: 0 },
      shared: { ok: 0, total: 0 },
      orientation: { ok: 0, total: 0 },
    },
    polarityMisses: { neutral: 0, opposite: 0, unexpected: 0 },
    requests: 2,
    inputTokens: 100,
    failedTables: 0,
  });
});

test("a polarity miss is neutral, opposite, or an unexpected direction", () => {
  const run = {
    gadgets: page([
      column("Price", "neutral"),
      column("Rating", "lower_is_better"),
      column("Height", "higher_is_better"),
      column("Mass", "higher_is_better"),
    ]),
  };
  const score = scoreRun(run, expectations, ["gadgets"]);
  assert.deepEqual(score?.kinds.polarity, { ok: 0, total: 4 });
  assert.deepEqual(score?.polarityMisses, { neutral: 1, opposite: 2, unexpected: 1 });
});

test("a column that the model leaves plain gets no polarity check, so the total is smaller", () => {
  const run = { gadgets: page([column("Price", "lower_is_better"), column("Serial", "neutral")]) };
  const score = scoreRun(run, expectations, ["gadgets"]);
  assert.deepEqual(score?.kinds.detect, { ok: 1, total: 5 });
  assert.deepEqual(score?.kinds.polarity, { ok: 1, total: 1 });
});

test("usage and failed tables add up across pages", () => {
  const second: PageJudgment = {
    ...page([], { inputTokens: 40, requests: 1 }),
    failed: [{ id: "t3", reason: "decode" }],
  };
  const score = scoreRun({ gadgets: page([]), widgets: second }, { ...expectations, widgets: {} }, [
    "gadgets",
    "widgets",
  ]);
  assert.equal(score?.requests, 3);
  assert.equal(score?.inputTokens, 140);
  assert.equal(score?.failedTables, 1);
});

test("a run that lacks a page of the corpus has no score", () => {
  assert.equal(scoreRun({ gadgets: page([]) }, expectations, ["gadgets", "widgets"]), null);
});

test("models sort by fewest misses, then by fewest opposite directions", () => {
  const score = (detectOk: number, opposite: number) => ({
    kinds: {
      detect: { ok: detectOk, total: 10 },
      polarity: { ok: 8, total: 10 },
      transform: { ok: 0, total: 0 },
      order: { ok: 0, total: 0 },
      aggregates: { ok: 0, total: 0 },
      shared: { ok: 0, total: 0 },
      orientation: { ok: 0, total: 0 },
    },
    polarityMisses: { neutral: 2 - opposite, opposite, unexpected: 0 },
    requests: 0,
    inputTokens: 0,
    failedTables: 0,
  });
  assert.equal(missCount(score(7, 0)), 5);
  const models = [
    { id: "backwards", ...score(9, 2) },
    { id: "worst", ...score(7, 0) },
    { id: "careful", ...score(9, 0) },
  ];
  assert.deepEqual(
    models.sort(byFewestMisses).map((m) => m.id),
    ["careful", "backwards", "worst"],
  );
});

const row = (
  name: string,
  pricePerMTok: number | null,
  inputTokens: number,
  detectOk: number,
  polarityMisses: { neutral: number; opposite: number; unexpected: number },
): ModelRow => ({
  id: name.toLowerCase(),
  name,
  vendor: "Invented",
  via: "openrouter",
  pricePerMTok,
  isDefault: false,
  kinds: {
    detect: { ok: detectOk, total: 10 },
    polarity: {
      ok: 10 - polarityMisses.neutral - polarityMisses.opposite - polarityMisses.unexpected,
      total: 10,
    },
    transform: { ok: 3, total: 3 },
    order: { ok: 2, total: 2 },
    aggregates: { ok: 1, total: 1 },
    shared: { ok: 0, total: 1 },
    orientation: { ok: 4, total: 4 },
  },
  polarityMisses,
  requests: 5,
  inputTokens,
  failedTables: 0,
});
const rows = [
  row("Sprocket", 0.042, 1_100_000, 10, { neutral: 0, opposite: 0, unexpected: 0 }),
  row("Flywheel", 0.09, 3_000_000, 8, { neutral: 2, opposite: 1, unexpected: 0 }),
  row("Gratis", 0, 900_000, 9, { neutral: 0, opposite: 0, unexpected: 1 }),
  row("Unpriced", null, 900_000, 9, { neutral: 0, opposite: 0, unexpected: 0 }),
];

test("the misses table has one row of display text per model: misses by kind, their sum, the price, and the run's cost", () => {
  assert.deepEqual(missesTable(rows), {
    id: "misses",
    title: "Checks missed by each decision model",
    headers: [
      "Model",
      "Shade",
      "Direction",
      "Log",
      "Labels",
      "Totals",
      "Shared",
      "Rows",
      "Missed",
      "Price",
      "This run",
    ],
    rows: [
      ["Sprocket", "0", "0", "0", "0", "0", "1", "0", "1", "$0.042", "$0.05"],
      ["Flywheel", "2", "3", "0", "0", "0", "1", "0", "6", "$0.09", "$0.27"],
      ["Gratis", "1", "1", "0", "0", "0", "1", "0", "3", "$0", "$0.00"],
      ["Unpriced", "1", "0", "0", "0", "0", "1", "0", "2", "", ""],
    ],
  });
});

test("the directions table has a row for every model", () => {
  assert.deepEqual(directionsTable(rows), {
    id: "directions",
    title: "Direction checks missed by each decision model",
    headers: ["Model", "Said neutral", "Got it backwards", "Picked a direction for a neutral column"],
    rows: [
      ["Sprocket", "0", "0", "0"],
      ["Flywheel", "2", "1", "0"],
      ["Gratis", "0", "0", "1"],
      ["Unpriced", "0", "0", "0"],
    ],
  });
});
