import { test } from "node:test";
import assert from "node:assert/strict";
import { cellStyles, judge, type TableJudgment } from "../src/index.ts";
import { laptops, NOW, recordedModel } from "./helpers.ts";

const encodingFor = (t: TableJudgment, header: string) => t.encodings.find((e) => e.header === header);

test("judge finds the columns that compare and which end is better", async () => {
  const judgment = await judge(laptops, { model: recordedModel(), now: NOW });
  assert.equal(judgment.tables.length, 1);
  const table = judgment.tables[0]!;
  assert.equal(table.id, "t0");
  assert.equal(encodingFor(table, "Price")?.polarity, "lower_is_better");
  assert.equal(encodingFor(table, "Battery life")?.polarity, "higher_is_better");
  assert.equal(encodingFor(table, "Weight")?.polarity, "lower_is_better");
  assert.equal(encodingFor(table, "SKU"), undefined);
  assert.equal(encodingFor(table, "Model"), undefined);
});

test("judge takes numbers and nulls as cells, and keeps the ids given", async () => {
  const numeric = {
    id: "prices",
    ...laptops,
    rows: laptops.rows.map(([model, sku, price, battery, weight]) => [
      model!,
      sku!,
      price!,
      Number.parseInt(battery!),
      weight === "2.1 kg" ? null : weight!,
    ]),
  };
  const judgment = await judge([numeric], { model: recordedModel(), now: NOW });
  const table = judgment.tables[0]!;
  assert.equal(table.id, "prices");
  const battery = encodingFor(table, "Battery life");
  assert.ok(battery?.kind === "quantitative");
  assert.deepEqual(battery.values, [18, 7, 12, 10, 9]);
  const weight = encodingFor(table, "Weight");
  assert.ok(weight?.kind === "quantitative");
  assert.equal(weight.values[3], null);
});

test("cellStyles gives a background for each shaded cell, aligned with the rows given", async () => {
  const judgment = await judge(laptops, { model: recordedModel(), now: NOW });
  const styles = cellStyles(laptops, judgment.tables[0]!);
  assert.equal(styles.length, laptops.rows.length);
  assert.ok(styles.every((row) => row.length === laptops.headers.length));
  // Model and SKU are not shaded.
  assert.ok(styles.every((row) => row[0] === null && row[1] === null));
  const price = styles.map((row) => row[2]!);
  assert.ok(price.every((s) => /^rgb\(/.test(s.background)));
  // The cheapest and the dearest laptop get different colors, and each differs from the page.
  const [cheapest, dearest] = [price[4]!.background, price[3]!.background];
  assert.notEqual(cheapest, dearest);
  assert.notEqual(cheapest, "rgb(255, 255, 255)");
  // Lower is better for price and higher for battery, so the best of each gets the same end of the palette.
  const battery = styles.map((row) => row[3]!);
  assert.equal(battery[0]!.background, cheapest);
});

test("cellStyles follows the page: a dark background gives darker fills", async () => {
  const judgment = await judge(laptops, { model: recordedModel(), now: NOW });
  const light = cellStyles(laptops, judgment.tables[0]!)[4]![2]!;
  const dark = cellStyles(laptops, judgment.tables[0]!, { background: "#111418", text: "#e8e8e8" })[4]![2]!;
  assert.notEqual(light.background, dark.background);
});

test("cellStyles takes the page colors as hex, rgb() or hsl()", async () => {
  const judgment = await judge(laptops, { model: recordedModel(), now: NOW });
  const table = judgment.tables[0]!;
  const hex = cellStyles(laptops, table, { background: "#336699", text: "#ffffff" });
  assert.deepEqual(cellStyles(laptops, table, { background: "hsl(210 50% 40%)", text: "hsl(0 0% 100%)" }), hex);
  assert.deepEqual(cellStyles(laptops, table, { background: "rgb(20% 40% 60% / 50%)", text: "#ffff" }), hex);
});

test("cellStyles rejects a color name, at compile time when it is written in place", async () => {
  const judgment = await judge(laptops, { model: recordedModel(), now: NOW });
  const table = judgment.tables[0]!;
  const fromConfig: string = "tomato";
  assert.throws(() => cellStyles(laptops, table, { background: fromConfig }), /got "tomato"/);
  assert.throws(() => cellStyles(laptops, table, { text: fromConfig }), /got "tomato"/);
  // @ts-expect-error A color name is not a CssColor.
  assert.throws(() => cellStyles(laptops, table, { background: "tomato" }), TypeError);
  // @ts-expect-error Nor is a function other than rgb() and hsl().
  assert.throws(() => cellStyles(laptops, table, { text: "oklch(60% 0.1 20)" }), TypeError);
});

test("a table too small to judge is left out, not failed", async () => {
  const judgment = await judge({ headers: ["a", "b"], rows: [["x", 1]] }, { model: recordedModel(), now: NOW });
  assert.deepEqual(judgment.tables, []);
  assert.deepEqual(judgment.failed, []);
});
