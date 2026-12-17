import { test } from "node:test";
import assert from "node:assert/strict";
import { corpusColumns, fromCases, ORIGINAL_CONTEXT, sample } from "../scripts/probes/columns.ts";
import { auc } from "../scripts/probes/report.ts";

test("corpus columns carry the hand order in display labels", async () => {
  const columns = await corpusColumns();
  const priority = columns.find((c) => c.id === 'edge-cases t3 "Priority"');
  assert.deepEqual(priority?.labels, ["Critical", "Medium", "Low", "High"]);
  assert.deepEqual(priority?.order, ["Low", "Medium", "High", "Critical"]);
  assert.equal(columns.find((c) => c.id === 'github-copilot-pricing t0 "Tier"')?.ordinal, false);
});

test("a hand order keeps only the levels the table has", async () => {
  const mmi = (await corpusColumns()).find((c) => c.id === 'wiki-earthquakes-2023 t0 "MMI"');
  assert.deepEqual(mmi?.order, [
    "V (Moderate)",
    "VII (Very strong)",
    "VIII (Severe)",
    "IX (Violent)",
    "XI (Extreme)",
    "XII (Extreme)",
  ]);
});

test("columns that code orders, such as places, are left out", async () => {
  const ids = (await corpusColumns()).map((c) => c.id);
  assert.equal(ids.includes('season-places t0 "Regular season: League"'), false);
});

test("the sample keeps every ordinal column and caps the rest", async () => {
  const columns = await corpusColumns();
  const picked = sample(columns, 5);
  assert.equal(picked.filter((c) => !c.ordinal).length, 5);
  assert.equal(picked.filter((c) => c.ordinal).length, columns.filter((c) => c.ordinal).length);
  assert.deepEqual(
    sample(columns, 5).map((c) => c.id),
    picked.map((c) => c.id),
  );
});

test("the October 2026 context columns still load from their snapshots", async () => {
  const columns = await fromCases(ORIGINAL_CONTEXT);
  assert.deepEqual(
    columns.map((c) => c.ordinal),
    [true, true, true, false, false, false, false, true],
  );
  assert.deepEqual(columns[4]?.labels, ["Investigating", "Open", "Resolved"]);
});

test("AUC counts ties as half and is NaN for an empty group", () => {
  assert.equal(auc([0.9, 0.5], [0.5, 0.1]), 0.875);
  assert.ok(Number.isNaN(auc([], [0.1])));
});
