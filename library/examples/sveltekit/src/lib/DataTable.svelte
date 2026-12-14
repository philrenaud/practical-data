<!--
  One table, written as ordinary markup. With `shade`, the table carries a
  `data-pd` attribute and the page's shading picks it up. `off`, `summary`
  and `palette` set the library's other attributes. With `styles`, the cells
  carry colors that the server worked out, and no script is involved.
-->
<script lang="ts">
  import type { CellStyle, PaletteId } from "practical-data";
  import type { SiteTable } from "./data/tables.ts";

  type Styles = readonly (readonly (CellStyle | null)[])[];

  interface Props {
    table: SiteTable;
    /** The label above the title, such as "Table 1". */
    label: string;
    /** A line of small print under the table. */
    note?: string;
    /** Opts the table in with `data-pd`. */
    shade?: boolean;
    /** The headers of the columns to leave out. Each gets `data-pd="off"`, so its column is not sent or shaded. */
    off?: readonly string[];
    /** A totals or averages row, shown last. Its row gets `data-pd="off"`. */
    summary?: SiteTable["rows"][number];
    /** The table's own palette, as `data-pd-palette`. The library reads it ahead of the reader's choice. */
    palette?: PaletteId;
    /** Colors from `cellStyles`, once for each color scheme. */
    styles?: { light: Styles; dark: Styles } | undefined;
  }

  const { table, label, note, shade = false, off = [], summary, palette, styles }: Props = $props();

  /** Columns of words are set left, and columns of figures right. */
  const isText = (column: number): boolean => !/^[-+$]?\d/.test(String(table.rows[0]?.[column] ?? ""));

  /** One CSS value for both schemes. The browser picks a side from the page's `color-scheme`. */
  const pair = (light: string | undefined, dark: string | undefined): string =>
    `light-dark(${light ?? "inherit"}, ${dark ?? "inherit"})`;

  const cellStyle = (row: number, column: number): string | undefined => {
    const [light, dark] = [styles?.light[row]?.[column], styles?.dark[row]?.[column]];
    if (light == null || dark == null) return undefined;
    const color = light.color || dark.color ? `; color: ${pair(light.color, dark.color)}` : "";
    return `background-color: ${pair(light.background, dark.background)}${color}`;
  };
</script>

<figure class="wide">
  <figcaption>
    <span class="label">{label}</span>
    <span class="name">{table.title}</span>
  </figcaption>
  <div class="scroll">
    <table id={table.id} data-pd={shade ? "" : undefined} data-pd-palette={palette}>
      <caption class="sr">{table.title}</caption>
      <thead>
        <tr>
          {#each table.headers as header, c (c)}
            <th scope="col" class:text={isText(c)} data-pd={off.includes(header) ? "off" : undefined}>{header}</th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each table.rows as row, r (r)}
          <tr>
            {#each row as cell, c (c)}
              {#if c === 0}
                <th scope="row">{cell}</th>
              {:else}
                <td class:text={isText(c)} style={cellStyle(r, c)}>{cell}</td>
              {/if}
            {/each}
          </tr>
        {/each}
        {#if summary}
          <tr class="summary" data-pd="off">
            {#each summary as cell, c (c)}
              {#if c === 0}
                <th scope="row">{cell}</th>
              {:else}
                <td class:text={isText(c)}>{cell}</td>
              {/if}
            {/each}
          </tr>
        {/if}
      </tbody>
    </table>
  </div>
  {#if note}<p class="note">{note}</p>{/if}
</figure>

<style>
  figure {
    margin: 2.75rem 0;
  }
  figcaption {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.15rem 0.9rem;
    margin-bottom: 0.7rem;
  }
  .label {
    font: 600 0.72rem/1 var(--sans);
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .name {
    font: italic 1.3rem/1.2 var(--display);
  }
  /* A wide table scrolls inside its own box, so the page never scrolls sideways. */
  .scroll {
    overflow-x: auto;
    border-top: 2px solid var(--ink);
    border-bottom: 1px solid var(--ink);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums lining-nums;
  }
  th,
  td {
    padding: 0.62rem 0.85rem;
    text-align: right;
    white-space: nowrap;
    border-bottom: 1px solid var(--rule);
  }
  tbody tr:last-child > * {
    border-bottom: 0;
  }
  /* The capitals are only on screen. The library reads a header as it is
     written, so the model and the legend get "Price" and not "PRICE". */
  thead th {
    padding-block: 0.6rem 0.7rem;
    vertical-align: bottom;
    font: 600 0.7rem/1.25 var(--sans);
    letter-spacing: 0.13em;
    text-transform: uppercase;
    color: var(--muted);
  }
  td {
    font: 0.98rem/1.3 var(--sans);
    letter-spacing: 0.01em;
  }
  tbody th {
    font: 600 1.02rem/1.3 var(--body);
  }
  /* The row that sums up the others, under the same rule that closes the table. */
  .summary > * {
    border-top: 1px solid var(--ink);
  }
  .summary th {
    font-style: italic;
    font-weight: 400;
  }
  th:first-child,
  .text {
    text-align: left;
  }
  .note {
    margin: 0.55rem 0 0;
    font: 0.8rem/1.4 var(--sans);
    letter-spacing: 0.01em;
    color: var(--muted);
  }
  @media (max-width: 40rem) {
    th,
    td {
      padding-inline: 0.6rem;
    }
  }
</style>
