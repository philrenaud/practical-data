/**
 * Reads tables from the DOM into TableSnapshot objects. The extractor expands
 * rowspan and colspan into a rectangular grid, so a column index names the
 * same column on every row. It also keeps a grid of the cell elements for the
 * painter.
 */
import { transposeSnapshot, type Orientation } from "../read/orient.ts";
import { parseNumber } from "../read/parse.ts";
import type { TableSnapshot } from "../types.ts";
import { withoutExcluded } from "./exclude.ts";

export interface ExtractedTable {
  readonly element: HTMLTableElement;
  /** "rows" when the table is transposed. Then each column is one row of the original table. */
  readonly axis: Orientation;
  readonly snapshot: TableSnapshot;
  /**
   * `cells[row][col]`, aligned with `snapshot.rows`. Spanned cells repeat.
   * Null for a cell the author excluded. The painter leaves it alone.
   */
  readonly cells: readonly (readonly (HTMLTableCellElement | null)[])[];
  /** The lowest header cell of each column. The painter attaches legends to these cells. */
  readonly headerCells: readonly (HTMLTableCellElement | null)[];
}

/** The largest span the grid honors. Browsers allow colspan up to 1000 and rowspan up to 65534. */
const MAX_SPAN = 64;

/**
 * Controls inside cells and captions ("show", sort buttons, Wikipedia's
 * "v t e" template links) are not part of the data.
 */
const CONTROLS = "button, [role=button], .mw-collapsible-toggle, .navbar.plainlinks, select, input";

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * True for a superscript that annotates the cell instead of holding data, such
 * as a footnote link (Wikipedia, Statistics Canada) or a quality flag of one
 * or two letters ("74.3ʳ"). Exponents such as km² have no link and are
 * digits, so they are kept.
 */
const isAnnotation = (sup: HTMLElement): boolean =>
  sup.querySelector("a") !== null || /^\s*(?:[A-Za-z]{1,2}|\[[^\]]*\])\s*$/.test(sup.textContent ?? "");

const BREAKS = new Set(["block", "list-item", "table-cell", "table-row", "flex", "grid"]);

/**
 * Returns the visible text of a cell without the elements in `skip`, as it
 * is written in the markup. It walks the nodes because removing an
 * annotation's text by string match also removes that letter elsewhere in the
 * cell ("American" becomes "Americn" when the footnote is "a").
 */
const textSkipping = (cell: HTMLElement, skip: ReadonlySet<Element>): string => {
  let out = "";
  const isVisible = (el: HTMLElement, style = getComputedStyle(el)): boolean =>
    !el.isConnected || style.visibility === "visible";
  // `shown` is false under `visibility: hidden`. A child can turn it back on.
  const walk = (node: Node, shown: boolean) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (shown) out += child.textContent ?? "";
      } else if (child instanceof HTMLElement && skip.has(child)) {
        // Screen-reader text can be the only thing between two numbers, as in
        // a fraction template's "8<span>+</span>1⁄2". Keep them apart.
        if (child.matches(SCREEN_READER_ONLY)) out += " ";
      } else if (child instanceof HTMLElement) {
        if (child.tagName === "BR") {
          out += " ";
          continue;
        }
        if (child.isConnected && !child.checkVisibility()) continue;
        const style = getComputedStyle(child);
        const block = child.isConnected && BREAKS.has(style.display);
        if (block) out += " ";
        walk(child, isVisible(child, style));
        if (block) out += " ";
      }
    }
  };
  walk(cell, isVisible(cell));
  return squash(out);
};

const NOTHING: ReadonlySet<Element> = new Set();

/** True when two texts differ at most in the case of their letters. */
const sameLetters = (a: string, b: string): boolean =>
  a.toUpperCase() === b.toUpperCase() || a.toLowerCase() === b.toLowerCase();

/**
 * Returns the visible text of an element in the case its author wrote.
 * `innerText` says what is visible: it leaves out `display: none` content,
 * such as Wikipedia's sort keys, and breaks lines at <br> and at blocks. It
 * also applies `text-transform`, so an uppercase header would reach the model
 * and the legend in capitals. When the two texts differ, the nodes are walked
 * for the authored text, and that is used if it has the same letters as the
 * visible text. Otherwise `innerText` knows something the walk does not, and
 * its text is kept. Most cells match and are never walked, so no computed
 * style is read for them.
 */
const textOf = (el: HTMLElement): string => {
  const authored = squash(el.textContent ?? "");
  if (!el.isConnected || typeof el.innerText !== "string") return authored;
  const visible = squash(el.innerText);
  if (visible === authored) return visible;
  const walked = textSkipping(el, NOTHING);
  return sameLetters(walked, visible) ? walked : visible;
};

/** Class names that sites use for text meant only for screen readers. */
const SCREEN_READER_ONLY =
  '[class*="sr-only"], [class*="visually-hidden"], [class*="visuallyhidden" i], [class*="screen-reader"], [class*="offscreen" i]';

/**
 * True for text kept for screen readers and clipped out of view, such as
 * "This row is clickable" after a balance. innerText keeps it, because it is
 * rendered. It needs the class name and a box of a pixel or less, which is how
 * such classes hide text.
 */
const isScreenReaderOnly = (el: HTMLElement): boolean => {
  if (!el.isConnected) return false;
  const position = getComputedStyle(el).position;
  if (position !== "absolute" && position !== "fixed") return false;
  const box = el.getBoundingClientRect();
  return box.width <= 1 && box.height <= 1;
};

/**
 * True for a cell the page hides while its row shows, such as a column kept
 * for narrow screens. innerText returns the text of an element that is not
 * rendered, so the hidden column would read as data. A collapsed table hides
 * whole rows, which this leaves alone.
 */
const isHiddenCell = (cell: HTMLElement): boolean =>
  (cell.tagName === "TD" || cell.tagName === "TH") &&
  cell.isConnected &&
  !cell.checkVisibility() &&
  cell.parentElement?.checkVisibility() === true;

/**
 * True for a button whose whole text is a number, such as a price that opens
 * a popover with its terms. The number is the cell's value, not a control.
 */
const holdsValue = (el: HTMLElement): boolean =>
  el.matches("button, [role=button]") && parseNumber(el.textContent ?? "") !== null;

const cellText = (cell: HTMLElement, keepButtons = false): string => {
  if (isHiddenCell(cell)) return "";
  const noise =
    cell.firstElementChild === null
      ? []
      : [
          ...[...cell.querySelectorAll<HTMLElement>(CONTROLS)].filter(
            (el) => !holdsValue(el) && !(keepButtons && el.matches("button, [role=button]")),
          ),
          ...[...cell.querySelectorAll<HTMLElement>("sup")].filter(isAnnotation),
          ...[...cell.querySelectorAll<HTMLElement>(SCREEN_READER_ONLY)].filter(isScreenReaderOnly),
        ];
  return noise.length === 0 ? textOf(cell) : textSkipping(cell, new Set(noise));
};

/**
 * A header cell's label. A sortable header often puts its whole label in the
 * sort button ("<th><button>Speed</button></th>"), and dropping buttons as
 * controls leaves it empty. When nothing else is left, the button's text is
 * the label. Body cells still drop buttons such as Edit.
 */
const headerText = (cell: HTMLElement): string => cellText(cell) || cellText(cell, true);

/** Expands spans so grid[r][c] is the cell covering that slot. */
const buildGrid = (rows: readonly HTMLTableRowElement[]): HTMLTableCellElement[][] => {
  const grid: HTMLTableCellElement[][] = rows.map(() => []);
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of Array.from(row.cells)) {
      while (grid[r]![c] !== undefined) c++;
      const colspan = Math.min(Math.max(cell.colSpan || 1, 1), MAX_SPAN);
      // rowspan="0" spans to the end of the row group. The grid treats it as the rest of the table.
      const rowspan = cell.rowSpan === 0 ? rows.length - r : Math.min(Math.max(cell.rowSpan || 1, 1), MAX_SPAN);
      for (let dr = 0; dr < rowspan && r + dr < rows.length; dr++) {
        for (let dc = 0; dc < colspan; dc++) grid[r + dr]![c + dc] = cell;
      }
      c += colspan;
    }
  });
  return grid;
};

/**
 * True when slots 0 to width - 1 all hold a cell. A row with fewer cells than
 * a rowspan above it reaches has a hole in the middle, not just a short end.
 */
const isFull = (row: readonly (HTMLTableCellElement | undefined)[], width: number): boolean => {
  for (let c = 0; c < width; c++) if (row[c] === undefined) return false;
  return true;
};

/**
 * True when a row stops early: slots 0 to row.length - 1 all hold a cell, and
 * only trailing slots are missing. An encyclopedia table often leaves out the
 * cells after the last column with data in its earliest rows. The row must
 * still reach three quarters of the width and at least three columns, so a
 * note or a two-cell total under a wide table is still dropped.
 */
const stopsEarly = (row: readonly (HTMLTableCellElement | undefined)[], width: number): boolean => {
  const reach = row.length;
  if (width < 4 || reach >= width || reach < 3 || reach * 4 < width * 3) return false;
  return isFull(row, reach);
};

/** Returns the most common row width, or the widest on a tie, so one malformed row does not set the width. */
const modalWidth = (grid: readonly (readonly unknown[])[]): number => {
  const counts = new Map<number, number>();
  for (const g of grid) counts.set(g.length, (counts.get(g.length) ?? 0) + 1);
  let best = 0;
  let bestCount = 0;
  for (const [w, n] of counts) {
    if (n > bestCount || (n === bestCount && w > best)) {
      best = w;
      bestCount = n;
    }
  }
  return best;
};

const withoutFootnotes = (s: string) => s.replace(/\[[^\]]{1,6}\]/g, "").trim();

/** A body cell repeats its column header if it equals the header or one of its stacked parts. */
const repeatsHeader = (cell: string, header: string): boolean => {
  const c = withoutFootnotes(cell);
  const h = withoutFootnotes(header);
  return c === h || h.split(": ").some((part) => withoutFootnotes(part) === c);
};

/**
 * True when the text of an all-<th> body row repeats the header. Sectioned
 * tables restart the header for each section: the first cell names the section
 * ("North" under "East"), and a group row above it is empty except for a band
 * label ("Projections") over a few columns. So the first cell may differ, and
 * cells may be empty, but at least one cell must repeat its header, and every
 * other non-empty cell must too.
 */
const isRepeatedHeader = (text: readonly string[], headers: readonly string[]): boolean => {
  let repeats = 0;
  for (let c = 0; c < text.length; c++) {
    const t = text[c]!;
    if (repeatsHeader(t, headers[c] ?? "") || repeatsHeader(t.toLowerCase(), (headers[c] ?? "").toLowerCase())) {
      repeats++;
    } else if (t !== "" && c !== 0) return false;
  }
  // A section label in the first cell needs the rest of the row to carry the header.
  const firstDiffers = text[0] !== "" && !repeatsHeader(text[0]!.toLowerCase(), (headers[0] ?? "").toLowerCase());
  return firstDiffers ? repeats >= 2 : repeats >= 1;
};

/**
 * True when every cell of a row repeats its column's header, with at least
 * three headers. A section can restart the column names in <td> cells, which
 * isRepeatedHeader does not read. A data row does not hold every column name.
 */
const repeatsEveryHeader = (text: readonly string[], headers: readonly string[]): boolean =>
  headers.filter((h) => h !== "").length >= 3 &&
  text.every((t, c) => t.toLowerCase() === (headers[c] ?? "").toLowerCase());

/** The shape of a cell's text. Each run of letters becomes "a" and each run of digits becomes "9". */
const shapeOf = (text: string): string =>
  text
    .replace(/\p{L}+/gu, "a")
    .replace(/\d+/g, "9")
    .replace(/\s+/g, " ")
    .trim();

const isBold = (cell: HTMLTableCellElement): boolean => {
  if (!cell.isConnected) return cell.querySelector("b, strong") !== null;
  return Number.parseInt(getComputedStyle(cell).fontWeight, 10) >= 600 || cell.querySelector("b, strong") !== null;
};

/**
 * True when a table without <th> or <thead> starts with a data row. Each cell
 * of such a row has the shape of some cell below it, and no cell is bold.
 * "Atlanta Braves | (94-68)" over "Miami Marlins | (80-82)" is data. "Team |
 * W-L" over the same rows is a header.
 */
const looksLikeData = (grid: readonly (readonly HTMLTableCellElement[])[], width: number): boolean => {
  const first = grid[0];
  const body = grid.slice(1).filter((g) => isFull(g, width));
  if (first === undefined || !isFull(first, width) || body.length === 0) return false;
  for (let c = 0; c < width; c++) {
    const cell = first[c]!;
    if (isBold(cell)) return false;
    const shape = shapeOf(cellText(cell));
    if (!body.some((g) => shapeOf(cellText(g[c]!)) === shape)) return false;
  }
  return true;
};

/**
 * True when one cell spans the row, or all of it but a leading empty cell.
 * Each slot must hold a cell, and the spanning cell must have text.
 */
const isSpanningLabel = (row: readonly (HTMLTableCellElement | undefined)[], width: number): boolean => {
  const cells = [...new Set(row.slice(0, width))];
  if (cells.length === 1) return true;
  const [first, label] = cells;
  return (
    cells.length === 2 &&
    first !== undefined &&
    label !== undefined &&
    row[0] === first &&
    first.colSpan <= 1 &&
    cellText(first) === "" &&
    cellText(label) !== ""
  );
};

const isHeaderRow = (row: HTMLTableRowElement): boolean =>
  row.parentElement?.tagName === "THEAD" ||
  (row.cells.length > 0 && Array.from(row.cells).every((c) => c.tagName === "TH"));

/** Nearest heading before the table in document order. */
const precedingHeading = (table: Element, headings: readonly Element[]): string | null => {
  let best: Element | null = null;
  for (const h of headings) {
    if (h.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING) best = h;
    else break;
  }
  return best === null ? null : cellText(best as HTMLElement) || null;
};

/** Elements that make a row something to act on: select, star, open. */
const ROW_CONTROLS = "input[type=checkbox], [role=checkbox], button, [role=button], [role=switch]";

/**
 * True for an app's list of items built as a table, such as a mail inbox. It
 * is marked as a grid, every row has a control, and no row is a header. All
 * three must hold. Many data tables have no header row, and some data grids
 * have a checkbox in every row, but those have headers.
 */
const isAppList = (table: HTMLTableElement, rows: readonly HTMLTableRowElement[]): boolean => {
  const role = table.getAttribute("role");
  if (role !== "grid" && role !== "treegrid") return false;
  if (rows.some(isHeaderRow)) return false;
  return rows.every((r) => r.querySelector(ROW_CONTROLS) !== null);
};

/**
 * True for a row the page hides from assistive technology, or that sits in a
 * hidden <thead>, <tbody>, or <tfoot>. Such a row repeats content shown
 * elsewhere, as a score table that repeats each row's label in a row of its
 * own above the scores for narrow screens. Read as data, it is a blank row,
 * and the first one joins the header.
 */
const isAriaHidden = (row: HTMLTableRowElement): boolean =>
  row.getAttribute("aria-hidden") === "true" ||
  (row.parentElement !== row.closest("table") && row.parentElement?.getAttribute("aria-hidden") === "true");

/** The rows of `table` itself, without those of nested tables, rows with no cells, or rows hidden from assistive technology. */
const ownRows = (table: HTMLTableElement): HTMLTableRowElement[] =>
  // Rows with no cells (StatCan puts one between header and body) carry nothing.
  Array.from(table.rows).filter((r) => r.closest("table") === table && r.cells.length > 0 && !isAriaHidden(r));

/** The most rows, and cells in a row, that a table inside a cell can have and still be that cell's content. */
const CELL_TABLE_MAX = 3;

/**
 * True for a small table that lays out the content of one body cell, such as
 * a photo beside a player's name and position. It sits in a <td>, has no
 * <th> and no table inside it, and has at most three rows of at most three
 * cells.
 */
const isCellContentTable = (t: HTMLTableElement): boolean => {
  if (t.parentElement?.closest("td, th")?.tagName !== "TD") return false;
  if (t.querySelector("table, th") !== null) return false;
  const rows = Array.from(t.rows);
  return rows.length <= CELL_TABLE_MAX && rows.every((r) => r.cells.length <= CELL_TABLE_MAX);
};

/**
 * True when every table inside `table` only lays out a cell's content, so
 * `table` is data and not layout. All of these must hold: `table` has a
 * header row of its own, each nested table is a cell content table (see
 * isCellContentTable) in a body row of `table`, and the nested tables all
 * sit in one column. A layout table nests large tables, or tables in several
 * columns, and seldom has a header row.
 */
const holdsOnlyCellTables = (table: HTMLTableElement, rows: readonly HTMLTableRowElement[]): boolean => {
  if (!rows.some(isHeaderRow)) return false;
  const columns = new Set<number>();
  for (const t of table.querySelectorAll("table")) {
    if (!isCellContentTable(t)) return false;
    const cell = t.parentElement!.closest("td")!;
    const row = cell.parentElement;
    if (cell.closest("table") !== table || !(row instanceof HTMLTableRowElement) || isHeaderRow(row)) return false;
    columns.add(cell.cellIndex);
  }
  return columns.size === 1;
};

/** True for a cell content table whose enclosing table is data. It is read as part of that table's cell. */
const isPartOfCell = (table: HTMLTableElement): boolean => {
  const outer = table.parentElement?.closest("table");
  return outer != null && isCellContentTable(table) && holdsOnlyCellTables(outer, ownRows(outer));
};

/**
 * True for tables that the extractor skips. Presentation tables and tables
 * that contain tables are layout, unless the nested tables only lay out a
 * cell's content (see holdsOnlyCellTables). Those nested tables are skipped
 * as part of their cell. Tables in an editable region are skipped because an
 * editor saves the painted inline styles with the document. App lists (see
 * isAppList) are not data to compare.
 */
const isLayoutTable = (table: HTMLTableElement, rows: readonly HTMLTableRowElement[]): boolean =>
  table.getAttribute("role") === "presentation" ||
  (table.querySelector("table") !== null && !holdsOnlyCellTables(table, rows)) ||
  isPartOfCell(table) ||
  table.isContentEditable ||
  isAppList(table, rows);

/** The author's mark for "leave this out": on a table, a row, a column or a cell, or on anything around one. */
const OFF = '[data-pd="off"]';

/** True when `el` or an element around it is marked off. */
const isOff = (el: Element): boolean => el.closest(OFF) !== null;

/**
 * The columns the author excluded: those under a marked header cell, and
 * those of a marked <col> or <colgroup>. A mark on a spanning header or a
 * <col span> covers every column it spans.
 */
const excludedColumns = (
  table: HTMLTableElement,
  headerGrid: readonly (readonly HTMLTableCellElement[])[],
): Set<number> => {
  const off = new Set<number>();
  for (const row of headerGrid) row.forEach((cell, c) => cell.matches(OFF) && off.add(c));
  let c = 0;
  for (const col of table.querySelectorAll<HTMLTableColElement>("colgroup, col")) {
    // A <colgroup> with <col> children takes its columns from them.
    if (col.closest("table") !== table || col.querySelector("col") !== null) continue;
    const span = Math.min(Math.max(col.span || 1, 1), MAX_SPAN);
    for (let i = 0; i < span; i++, c++) if (isOff(col)) off.add(c);
  }
  return off;
};

/**
 * Reads one table. Returns null for a table the author excluded, a layout
 * table, or a table with fewer than two rows or columns or no data rows.
 * What the author excluded inside the table is not in the result (see
 * exclude.ts).
 */
export const extractTable = (
  table: HTMLTableElement,
  id: string,
  headings: readonly Element[],
): ExtractedTable | null => {
  if (isOff(table)) return null;
  const rows = ownRows(table);
  if (isLayoutTable(table, rows)) return null;
  if (rows.length < 2) return null;
  const grid = buildGrid(rows);
  const width = modalWidth(grid);
  if (width < 2) return null;

  // The header is the leading rows that are in <thead> or have only <th> cells.
  // Without those, it is the first row, unless that row looks like data (a
  // standings table with no header).
  let headerCount = 0;
  while (headerCount < rows.length - 1 && isHeaderRow(rows[headerCount]!)) headerCount++;
  if (headerCount === 0 && !looksLikeData(grid, width)) headerCount = 1;
  // Units rows written as <td> ("Percent", "Index") sit under the real header.
  // They have no numbers and sit above a row that has numbers. Section labels
  // that span the row ("Monastic orders") can come between them, so the row
  // checked for numbers is the next one that is not a label. A title row that
  // spans the table, over column names written as <td>, then section labels,
  // otherwise leaves the column names as the first data row.
  const hasNumber = (r: number) => (grid[r] ?? []).some((cell) => parseNumber(cellText(cell)) !== null);
  // Under a header row with no text, the column names can be the first body
  // row. A name can start with a digit ("3PT" in a box score), so there the
  // row counts as names when most of its cells are not numbers.
  const blankHeader =
    headerCount > 0 && grid.slice(0, headerCount).every((row) => row.every((c) => headerText(c) === ""));
  const isNumberRow = (r: number) => {
    if (!blankHeader) return hasNumber(r);
    const texts = [...new Set(grid[r] ?? [])].map((cell) => cellText(cell)).filter((t) => t !== "");
    return texts.length < 3 || texts.filter((t) => parseNumber(t) !== null).length * 2 >= texts.length;
  };
  const nextNonLabel = (r: number) => {
    let next = r;
    while (width > 2 && next < rows.length - 1 && isSpanningLabel(grid[next] ?? [], width)) next++;
    return next;
  };
  for (let extra = 0; extra < 2 && headerCount > 0 && headerCount < rows.length - 2; extra++) {
    const r = headerCount;
    const row = grid[r] ?? [];
    const texts = row.map((cell) => cellText(cell));
    // A section label ("Pre-cycle sets") is one cell that spans the row. A units row has short, distinct cells.
    const distinctCells = new Set(row).size;
    if (distinctCells < 2 || texts.some((t) => t.length > 30)) break;
    if (isNumberRow(r) || texts.every((t) => t === "") || !hasNumber(nextNonLabel(r + 1))) break;
    headerCount++;
  }

  // An excluded header row adds nothing to the column names and carries no legend.
  const headerRows = grid.slice(0, headerCount).filter((_, r) => !isOff(rows[r]!));
  const headers = Array.from({ length: width }, (_, c) => {
    const parts: string[] = [];
    for (const row of headerRows) {
      const cell = row[c];
      const t = cell === undefined ? "" : headerText(cell);
      if (t !== "" && parts.at(-1) !== t) parts.push(t);
    }
    return parts.join(": ");
  });
  const headerCells = Array.from({ length: width }, (_, c) => headerRows.at(-1)?.[c] ?? null);

  const dataRows: HTMLTableCellElement[][] = [];
  const texts: string[][] = [];
  const excludedRows = new Set<number>();
  for (let r = headerCount; r < rows.length; r++) {
    const row = rows[r]!;
    const g = grid[r]!;
    if (row.parentElement?.tagName === "TFOOT") continue;
    // Skip section labels, which are one cell that spans the row. Wikipedia's
    // election boxes end with a note ("Party hold") that spans all but an
    // empty color swatch.
    if (width > 2 && isSpanningLabel(g, width)) continue;
    const padded = !isFull(g, width) && stopsEarly(g, width);
    if (!isFull(g, width) && !padded) continue;
    // The missing trailing slots get empty cells that are not in the page, so they read as blanks.
    const cellsInRow = padded
      ? Array.from({ length: width }, (_, c) => g[c] ?? table.ownerDocument.createElement("td"))
      : g.slice(0, width);
    const text = cellsInRow.map((cell) => cellText(cell));
    // Repeated header rows inside tbody (baseball-reference every 20 rows, Wikipedia at the foot).
    if (isHeaderRow(row) && isRepeatedHeader(text, headers)) continue;
    // A section that repeats every column name in <td> cells (a box score's bench).
    if (repeatsEveryHeader(text, headers)) continue;
    if (row.classList.contains("thead")) continue;
    if (isOff(row)) excludedRows.add(dataRows.length);
    dataRows.push(cellsInRow);
    texts.push(text);
  }
  const kept = withoutExcluded(
    { headers, rows: texts, cells: dataRows, headerCells },
    {
      columns: excludedColumns(table, grid.slice(0, headerCount)),
      rows: excludedRows,
      cell: (cell) => cell.matches(OFF),
    },
  );
  if (kept.rows.length === 0 || kept.headers.length < 2) return null;

  const caption = table.caption === null ? "" : cellText(table.caption);
  return {
    element: table,
    axis: "columns",
    snapshot: {
      id,
      title: caption !== "" ? caption : precedingHeading(table, headings),
      headers: kept.headers,
      rows: kept.rows,
    },
    cells: kept.cells,
    headerCells: kept.headerCells,
  };
};

/**
 * Returns the table transposed. Row j of the original becomes column j + 1,
 * and the row-label cells become the header cells that carry legends.
 */
export const transposeExtracted = (t: ExtractedTable): ExtractedTable => {
  const width = t.snapshot.headers.length;
  return {
    element: t.element,
    axis: "rows",
    snapshot: transposeSnapshot(t.snapshot),
    cells: Array.from({ length: width - 1 }, (_, i) => [
      t.headerCells[i + 1] ?? t.cells[0]![i + 1] ?? null,
      ...t.cells.map((row) => row[i + 1] ?? null),
    ]),
    headerCells: [t.headerCells[0] ?? null, ...t.cells.map((row) => row[0] ?? null)],
  };
};
