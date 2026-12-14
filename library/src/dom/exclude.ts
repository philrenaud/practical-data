/**
 * Removes what the page author marked `data-pd="off"` from a table that was
 * read from the page. An excluded column or row is dropped, not blanked, so
 * its text is in nothing that leaves the page. The cell grid loses the same
 * columns and rows, so a column index in a judgment of the result still
 * names the right cells.
 *
 * Nothing here touches the DOM. The extractor finds the marks.
 */

/** A table's text with the cell that holds each value. */
export interface Grid<Cell> {
  readonly headers: readonly string[];
  /** `rows[row][col]`. Every row has `headers.length` values. */
  readonly rows: readonly (readonly string[])[];
  /** `cells[row][col]`, aligned with `rows`. */
  readonly cells: readonly (readonly Cell[])[];
  /** The header cell of each column. */
  readonly headerCells: readonly (Cell | null)[];
}

/** What the author excluded, as indexes into a `Grid`. */
export interface Exclusions<Cell> {
  readonly columns: ReadonlySet<number>;
  readonly rows: ReadonlySet<number>;
  /** True for a cell that is excluded on its own. */
  readonly cell: (cell: Cell) => boolean;
}

/**
 * Returns `grid` without the excluded columns and rows. An excluded cell
 * keeps its place, with empty text and null for its element, so it reads as
 * a missing value and is never painted.
 */
export const withoutExcluded = <Cell>(grid: Grid<Cell>, off: Exclusions<Cell>): Grid<Cell | null> => {
  const columns = <T>(row: readonly T[]): T[] => row.filter((_, c) => !off.columns.has(c));
  const rows = <T>(all: readonly T[]): T[] => all.filter((_, r) => !off.rows.has(r));
  const cells = rows(grid.cells).map((row) => columns(row).map((cell) => (off.cell(cell) ? null : cell)));
  return {
    headers: columns(grid.headers),
    rows: rows(grid.rows).map((row, r) => columns(row).map((text, c) => (cells[r]![c] === null ? "" : text))),
    cells,
    headerCells: columns(grid.headerCells),
  };
};
