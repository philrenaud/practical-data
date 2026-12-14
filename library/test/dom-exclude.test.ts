import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutExcluded, type Exclusions, type Grid } from "../src/dom/exclude.ts";

/** A table whose cells stand in for elements: each is the text it holds. */
const grid: Grid<string> = {
  headers: ["Plan", "Price", "Internal cost", "Seats"],
  rows: [
    ["Solo", "$9", "$2.10", "1"],
    ["Team", "$29", "$6.40", "10"],
    ["Org", "$99", "$19.00", "100"],
    ["Total", "$137", "$27.50", "111"],
  ],
  cells: [
    ["Solo", "$9", "$2.10", "1"],
    ["Team", "$29", "$6.40", "10"],
    ["Org", "$99", "$19.00", "100"],
    ["Total", "$137", "$27.50", "111"],
  ],
  headerCells: ["Plan", "Price", "Internal cost", null],
};

const NOTHING: Exclusions<string> = { columns: new Set(), rows: new Set(), cell: () => false };

test("with nothing excluded the table is unchanged", () => {
  assert.deepEqual(withoutExcluded(grid, NOTHING), grid);
});

test("an excluded column's header and values are not in the result", () => {
  const out = withoutExcluded(grid, { ...NOTHING, columns: new Set([2]) });
  assert.deepEqual(out.headers, ["Plan", "Price", "Seats"]);
  assert.deepEqual(out.rows, [
    ["Solo", "$9", "1"],
    ["Team", "$29", "10"],
    ["Org", "$99", "100"],
    ["Total", "$137", "111"],
  ]);
  assert.doesNotMatch(JSON.stringify(out), /Internal cost|\$2\.10|\$6\.40|\$19\.00|\$27\.50/);
});

test("the columns that remain keep their own cells, so a judged index paints the right column", () => {
  const out = withoutExcluded(grid, { ...NOTHING, columns: new Set([1]) });
  // Column 2 of the result is "Seats", which is column 3 of the page.
  assert.equal(out.headers[2], "Seats");
  assert.deepEqual(
    out.cells.map((row) => row[2]),
    ["1", "10", "100", "111"],
  );
  assert.deepEqual(out.headerCells, ["Plan", "Internal cost", null]);
});

test("an excluded row is not in the result, and the rows after it stay aligned with their cells", () => {
  const out = withoutExcluded(grid, { ...NOTHING, rows: new Set([1, 3]) });
  assert.deepEqual(out.rows, [
    ["Solo", "$9", "$2.10", "1"],
    ["Org", "$99", "$19.00", "100"],
  ]);
  assert.deepEqual(out.cells, out.rows);
  assert.doesNotMatch(JSON.stringify(out), /Team|Total|\$137/);
});

test("an excluded cell reads as blank and has no element to paint", () => {
  const out = withoutExcluded(grid, { ...NOTHING, cell: (cell) => cell === "$99" });
  assert.deepEqual(out.rows[2], ["Org", "", "$19.00", "100"]);
  assert.deepEqual(out.cells[2], ["Org", null, "$19.00", "100"]);
  assert.equal(out.rows.length, 4);
  assert.doesNotMatch(JSON.stringify(out.rows), /\$99/);
});

test("column, row and cell exclusions combine", () => {
  const out = withoutExcluded(grid, { columns: new Set([0, 2]), rows: new Set([3]), cell: (cell) => cell === "10" });
  assert.deepEqual(out, {
    headers: ["Price", "Seats"],
    rows: [
      ["$9", "1"],
      ["$29", ""],
      ["$99", "100"],
    ],
    cells: [
      ["$9", "1"],
      ["$29", null],
      ["$99", "100"],
    ],
    headerCells: ["Price", null],
  });
});
