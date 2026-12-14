/**
 * Paints a judgment onto a live table: a background on each shaded cell, a
 * gradient bar on each shaded header, and a legend card over that header.
 * `unpaintTable` undoes all of it.
 */
import { toCss, type Rgb } from "../color/color.ts";
import { describeColumn, legendText, type Legend } from "../color/legend.ts";
import type { PaletteId } from "../color/palettes.ts";
import { positions, schemeTint } from "../color/scale.ts";
import { cellFill, isDark } from "../color/tint.ts";
import type { ColumnEncoding, TableJudgment } from "../types.ts";
import { describe } from "./a11y.ts";
import { attachCard, gradient } from "./card.ts";
import { resolveCssColor } from "./css-color.ts";
import type { ExtractedTable } from "./extract.ts";
import { restoreStyles, setStyle } from "./styles.ts";

/** What one paint of one table changed, so that it can be undone. It also names that paint to `unpaintTable`. */
export interface Paint {
  readonly styled: Set<HTMLElement>;
  readonly detach: (() => void)[];
}

/** The paint each table carries now. */
const painted = new WeakMap<HTMLTableElement, Paint>();

const WHITE: Rgb = [255, 255, 255];

/** The first background at `start` or above it that is more than half opaque, or white. */
const backgroundOf = (start: Element | null): Rgb => {
  for (let node = start; node !== null; node = node.parentElement) {
    const color = resolveCssColor(getComputedStyle(node).backgroundColor);
    if (color.alpha > 0.5) return color.rgb;
  }
  return WHITE;
};

/**
 * The background behind a cell. The search starts at the row, because the
 * shading replaces the cell's own background. `rows` caches the answer for
 * each row during one paint.
 */
const backgroundBehind = (cell: Element, rows: Map<Element, Rgb>): Rgb => {
  const row = cell.parentElement;
  if (row === null) return WHITE;
  let background = rows.get(row);
  if (background === undefined) {
    background = backgroundOf(row);
    rows.set(row, background);
  }
  return background;
};

const textColor = (el: Element): Rgb => resolveCssColor(getComputedStyle(el).color).rgb;

const sameColor = (a: Rgb, b: Rgb): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** One paint's writes. Every element it styles is recorded for `unpaintTable`. */
type Style = (el: HTMLElement, property: string, value: string) => void;

/**
 * Puts back text colors that changed because of the painter's own styles.
 * Some pages color text by the style attribute itself: a dark mode can give
 * any element whose style mentions "background" dark text, to keep inline
 * light backgrounds readable. The fill was chosen for the text color read
 * before painting, so that color is pinned. All reads happen after all
 * writes, so the page recalculates styles once.
 */
const keepTextColor = (style: Style, items: readonly { readonly el: HTMLElement; readonly color: Rgb }[]): void => {
  const changed = items.filter(({ el, color }) => !sameColor(textColor(el), color));
  for (const { el, color } of changed) style(el, "color", toCss(color));
};

const paintColumn = (
  table: ExtractedTable,
  encoding: ColumnEncoding,
  palette: PaletteId,
  excludedRows: ReadonlySet<number>,
  rows: Map<Element, Rgb>,
  style: Style,
): void => {
  const at = positions(encoding, excludedRows);
  // A cell with a rowspan repeats in the grid. Paint each element once, at the position of its first row.
  const seen = new Set<HTMLTableCellElement>();
  const cells = table.cells.flatMap((row, r) => {
    const cell = row[encoding.col];
    if (cell == null || seen.has(cell)) return [];
    seen.add(cell);
    const t = at[r] ?? null;
    return t === null ? [] : [{ cell, t }];
  });
  // Read every computed style before the first write. A read after a write
  // forces a style recalculation, so interleaving them makes painting
  // quadratic in the row count.
  const fills = cells.map(({ cell, t }) => {
    const page = backgroundBehind(cell, rows);
    const pageText = textColor(cell);
    return { cell, pageText, ...cellFill(schemeTint(encoding, palette, t, isDark(page)), page, pageText) };
  });
  for (const { cell, background, text } of fills) {
    style(cell, "background-color", toCss(background));
    if (text !== null) style(cell, "color", toCss(text));
  }
  keepTextColor(
    style,
    fills.flatMap(({ cell, text, pageText }) => (text === null ? [{ el: cell, color: pageText }] : [])),
  );
};

const BAR_PX = 3;

/**
 * Marks a shaded column with its gradient along the bottom of the header
 * cell, or along the right edge of a row's label when the table is judged by
 * rows. The gradient is a background layer in front of the header's own
 * layers, so a background image such as a sort arrow stays. No element is
 * added, so the column width and the label alignment do not change.
 */
const markHeader = (
  header: HTMLElement,
  stops: readonly string[],
  axis: ExtractedTable["axis"],
  style: Style,
): void => {
  const computed = getComputedStyle(header);
  const own = resolveCssColor(computed.backgroundColor);
  const behind = own.alpha > 0.5 ? own.rgb : backgroundOf(header.parentElement);
  // A hairline beside the gradient keeps its pale end visible on a matching background.
  const edge = isDark(behind) ? "rgb(255 255 255 / 0.4)" : "rgb(0 0 0 / 0.3)";
  const hairline = `linear-gradient(${edge}, ${edge})`;
  const layers =
    axis === "columns"
      ? [
          { image: hairline, size: "100% 1px", position: `0 calc(100% - ${BAR_PX}px)` },
          { image: gradient(stops), size: `100% ${BAR_PX}px`, position: "0 100%" },
        ]
      : [
          { image: hairline, size: "1px 100%", position: `calc(100% - ${BAR_PX}px) 0` },
          { image: gradient(stops, "180deg"), size: `${BAR_PX}px 100%`, position: "100% 0" },
        ];
  const keep = computed.backgroundImage !== "none";
  const layer = (property: string, ours: readonly string[], theirs: string): void =>
    style(header, property, keep ? `${ours.join(", ")}, ${theirs}` : ours.join(", "));
  layer(
    "background-image",
    layers.map((l) => l.image),
    computed.backgroundImage,
  );
  layer(
    "background-size",
    layers.map((l) => l.size),
    computed.backgroundSize,
  );
  layer(
    "background-position",
    layers.map((l) => l.position),
    computed.backgroundPosition,
  );
  layer(
    "background-repeat",
    layers.map(() => "no-repeat"),
    computed.backgroundRepeat,
  );
};

/** True when `table` still carries `paint`: nothing has painted it again or unpainted it since. */
export const carries = (table: HTMLTableElement, paint: Paint): boolean => painted.get(table) === paint;

/**
 * Removes the shading, header marks and legend cards that `paintTable` put
 * on `table`. With `only`, it does nothing unless the table still carries
 * that paint, so the owner of an earlier paint cannot remove a later one.
 */
export const unpaintTable = (table: HTMLTableElement, only?: Paint): void => {
  const state = painted.get(table);
  if (state === undefined || (only !== undefined && !carries(table, only))) return;
  painted.delete(table);
  state.detach.forEach((detach) => detach());
  state.styled.forEach(restoreStyles);
  delete table.dataset["pdShaded"];
};

/**
 * Shades the encoded columns of one table and attaches a legend card to each
 * shaded header. A header under `data-pd-legend="off"` gets only the
 * legend's text as its description. `groupSizes` counts the tables that
 * share each scale. Sets `data-pd-shaded` on the table element, as a hook
 * for CSS and tests. Returns the paint, which replaces any earlier one.
 */
export const paintTable = (
  table: ExtractedTable,
  judgment: TableJudgment,
  palette: PaletteId,
  groupSizes: ReadonlyMap<string, number>,
): Paint => {
  unpaintTable(table.element);
  const state: Paint = { styled: new Set(), detach: [] };
  painted.set(table.element, state);
  const style: Style = (el, property, value) => {
    state.styled.add(el);
    setStyle(el, property, value);
  };
  const excludedRows = new Set(judgment.aggregateRows);
  const aggregates = judgment.aggregateRows.map((r) => table.snapshot.rows[r]?.[0] ?? "").filter((x) => x !== "");
  const rows = new Map<Element, Rgb>();
  // A spanning header can be over several shaded columns. It gets one card with a legend for each.
  const legends = new Map<HTMLTableCellElement, Legend[]>();
  for (const encoding of judgment.encodings) {
    paintColumn(table, encoding, palette, excludedRows, rows, style);
    const header = table.headerCells[encoding.col];
    if (header == null) continue;
    const legend = describeColumn(encoding, palette, {
      dark: isDark(backgroundBehind(header, rows)),
      sharedWith: encoding.group === null ? 1 : (groupSizes.get(encoding.group) ?? 1),
      aggregates,
      cells: table.snapshot.rows.map((row) => row[encoding.col] ?? ""),
    });
    legends.set(header, [...(legends.get(header) ?? []), legend]);
  }
  const headerText = [...legends.keys()].map((el) => ({ el, color: textColor(el) }));
  for (const [header, list] of legends) {
    markHeader(header, list[0]!.stops, table.axis, style);
    // The author can turn the card off for one header or for the table. The header then takes
    // no focus, but it keeps the gradient bar and the description a screen reader announces.
    state.detach.push(
      header.closest('[data-pd-legend="off"]') === null ? attachCard(header, list) : describe(header, legendText(list)),
    );
  }
  keepTextColor(style, headerText);
  table.element.dataset["pdShaded"] = judgment.orientation;
  return state;
};
