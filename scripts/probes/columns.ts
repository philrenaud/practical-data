/**
 * The label columns that the probes ask about. A column comes from the
 * labelled corpus (fixtures/expectations.json and fixtures/snapshots/) or
 * from one of the hand-picked lists the probes first ran on in October 2026.
 * The hand-picked lists stay here so that the original comparison can be
 * reproduced.
 */
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { placeOrder } from "../../src/core/order.ts";
import { profileTable, type CategoricalProfile } from "../../library/src/read/profile.ts";
import type { PageSnapshot } from "../../src/core/types.ts";

/** One label column, with the hand label that scores it. */
export interface ProbeColumn {
  /** Where the column comes from, such as `edge-cases t3 "Priority"`. */
  readonly id: string;
  readonly header: string;
  /** Display labels in first-seen order. */
  readonly labels: readonly string[];
  /** True when the hand label says the labels are ordered levels. */
  readonly ordinal: boolean;
  /** The expected order of `labels`, lowest first. Null when it is unknown or the column is not ordinal. */
  readonly order: readonly string[] | null;
  /** Returns the request state with the labels listed in `labels` order and no sibling context. */
  readonly state: (labels: readonly string[]) => Readonly<Record<string, unknown>>;
  /** The column's table. Hand-written columns have none. */
  readonly table: {
    /** The other non-empty headers. */
    readonly siblings: readonly string[];
    readonly rows: readonly (readonly string[])[];
    readonly headers: readonly string[];
    /** Rows per label, in `labels` order. */
    readonly counts: readonly number[];
  } | null;
}

/** The labels as a `CategoricalProfile` in column 0, so the extension's question builders accept them. */
export const labelProfile = (header: string, labels: readonly string[]): CategoricalProfile => ({
  kind: "categorical",
  col: 0,
  header,
  values: labels,
  levels: labels,
  display: Object.fromEntries(labels.map((l) => [l, l])),
});

type Spec = "none" | { readonly kind: string; readonly order?: readonly string[] };
type Expectations = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, Spec>>>>>>;

const fromSnapshot = (slug: string, page: PageSnapshot, tableId: string, p: CategoricalProfile, spec: Spec) => {
  const table = page.tables.find((t) => t.id === tableId)!;
  const labels = p.levels.map((l) => p.display[l] ?? l);
  const ordinal = spec !== "none" && spec.kind === "ordinal";
  // The hand order can name levels that this table lacks, as with MMI. Keep the ones it has.
  const order =
    ordinal && spec.order !== undefined
      ? spec.order.filter((l) => p.levels.includes(l)).map((l) => p.display[l] ?? l)
      : null;
  const column: ProbeColumn = {
    id: `${slug} ${tableId} "${p.header}"`,
    header: p.header,
    labels,
    ordinal,
    order,
    state: (ls) => ({
      page_title: page.title,
      table_title: table.title,
      column: { header: p.header, kind: "label", values: ls },
      other_columns: [],
    }),
    table: {
      siblings: table.headers.filter((h, i) => i !== p.col && h !== ""),
      rows: table.rows,
      headers: table.headers,
      counts: p.levels.map((l) => p.values.filter((v) => v === l).length),
    },
  };
  return column;
};

const readJson = async <A>(path: string) => JSON.parse(await readFile(path, "utf8")) as A;

/** The labelled categorical columns of every snapshot. Columns that code orders, such as places, are left out. */
export const corpusColumns = async (dir = "fixtures"): Promise<ProbeColumn[]> => {
  const expectations = await readJson<Expectations>(`${dir}/expectations.json`);
  const out: ProbeColumn[] = [];
  for (const file of (await readdir(`${dir}/snapshots`)).sort()) {
    const slug = file.replace(/\.json$/, "");
    const tables = expectations[slug];
    if (slug.startsWith("$") || tables === undefined) continue;
    const page = await readJson<PageSnapshot>(`${dir}/snapshots/${file}`);
    for (const table of page.tables) {
      for (const p of profileTable(table)) {
        const spec = tables[table.id]?.[p.header];
        if (p.kind !== "categorical" || spec === undefined || placeOrder(p.levels) !== null) continue;
        if (spec === "none" || spec.kind === "ordinal") out.push(fromSnapshot(slug, page, table.id, p, spec));
      }
    }
  }
  return out;
};

/** A snapshot column named by slug, table id, and header, with the label the probe gave it. */
export type Case = readonly [slug: string, tableId: string, header: string, ordinal: boolean];

/** Returns the snapshot columns in `cases`. The order comes from fixtures/expectations.json when it has one. */
export const fromCases = async (cases: readonly Case[], dir = "fixtures"): Promise<ProbeColumn[]> => {
  const expectations = await readJson<Expectations>(`${dir}/expectations.json`);
  return Promise.all(
    cases.map(async ([slug, tableId, header, ordinal]) => {
      const page = await readJson<PageSnapshot>(`${dir}/snapshots/${slug}.json`);
      const table = page.tables.find((t) => t.id === tableId);
      const p = table === undefined ? undefined : profileTable(table).find((c) => c.header === header);
      if (p?.kind !== "categorical") throw new Error(`${slug} ${tableId} "${header}" is not a label column`);
      const spec = expectations[slug]?.[tableId]?.[header];
      return fromSnapshot(
        slug,
        page,
        tableId,
        p,
        spec !== undefined && spec !== "none" ? spec : ordinal ? { kind: "ordinal" } : "none",
      );
    }),
  );
};

/**
 * Returns every ordinal column and at most `others` of the rest. The rest
 * are picked by a hash of their id, so a column stays in the sample when the
 * corpus grows, unless a new column hashes ahead of it.
 */
export const sample = (columns: readonly ProbeColumn[], others: number): ProbeColumn[] => {
  const rank = (c: ProbeColumn) => createHash("sha256").update(c.id).digest("hex");
  const rest = columns
    .filter((c) => !c.ordinal)
    .sort((a, b) => (rank(a) < rank(b) ? -1 : 1))
    .slice(0, others);
  return [...columns.filter((c) => c.ordinal), ...rest];
};

// ── The October 2026 lists ──────────────────────────────────────────────────

const hand = (
  header: string,
  labels: readonly string[],
  context: string,
  order: readonly string[] | null | false,
): ProbeColumn => ({
  id: `"${header}" (${context})`,
  header,
  labels,
  ordinal: order !== false,
  order: order === false ? null : order,
  state: (ls) => ({ page_title: context, column: { header, values: ls } }),
  table: null,
});

/** The hand-written columns of the first ordinal probe. `false` marks a column that is not ordinal. */
export const ORIGINAL_ORDINAL: readonly ProbeColumn[] = [
  hand("Category", ["Lightweight", "Powerful", "Versatile"], "GitHub Copilot models and pricing", [
    "Lightweight",
    "Versatile",
    "Powerful",
  ]),
  hand("Tier", ["Default", "Long context"], "GitHub Copilot models and pricing", false),
  hand("Release status", ["GA", "Public preview"], "GitHub Copilot models and pricing", false),
  hand("Tier", ["Flagship", "High-end", "Mid-range", "Entry"], "GPU benchmarks", [
    "Entry",
    "Mid-range",
    "High-end",
    "Flagship",
  ]),
  hand("R", ["C", "U", "R", "M"], "Bloomburrow (BLB) Magic: The Gathering card checklist", ["C", "U", "R", "M"]),
  hand(
    "Storm classification at peak intensity",
    [
      "Category 5 hurricane",
      "Category 4 hurricane",
      "Tropical storm",
      "Category 3 hurricane",
      "Category 1 hurricane",
      "Category 2 hurricane",
    ],
    "Costliest Atlantic hurricanes",
    [
      "Tropical storm",
      "Category 1 hurricane",
      "Category 2 hurricane",
      "Category 3 hurricane",
      "Category 4 hurricane",
      "Category 5 hurricane",
    ],
  ),
  hand("Status", ["Investigating", "Open", "Resolved"], "Incident queue", false),
  hand("Conditions", ["Snow", "Sunny", "Cloudy", "Rain"], "Weekly temperature change", false),
  hand("Lg", ["AL", "NL"], "Standard Pitching Table", false),
  hand("Region", ["Mosel", "Bordeaux", "Burgundy", "Alsace"], "Wine list", false),
  hand("Size", ["M", "XS", "XL", "S", "L"], "Apparel sizes", ["XS", "S", "M", "L", "XL"]),
  hand("Rarity", ["Mythic", "Rare", "Uncommon", "Common", "Special"], "Modern price index", null),
];

/** The columns of the first context probe. */
export const ORIGINAL_CONTEXT: readonly Case[] = [
  ["readme-cards", "t1", "Category", true],
  ["github-copilot-pricing", "t0", "Category", true],
  ["readme-cards", "t4", "Priority", true],
  ["github-copilot-pricing", "t0", "Tier", false],
  ["edge-cases", "t3", "Status", false],
  ["edge-cases", "t9", "Region", false],
  ["bbref-tarik-skubal", "t1", "Team", false],
  ["mtggoldfish-modern-price-index", "t1", "Rarity", true],
];

/** The columns of the first state-variants probe. */
export const ORIGINAL_VARIANTS: readonly Case[] = [
  ["scryfall-blb-checklist", "t0", "R", true],
  ["mtggoldfish-modern-price-index", "t1", "Rarity", true],
  ["wiki-costliest-atlantic-hurricanes", "t1", "Storm classification at peak intensity", true],
  ["edge-cases", "t0", "Size", true],
  ["edge-cases", "t3", "Priority", true],
  ["edge-cases", "t9", "Sweetness", true],
  ["edge-cases", "t9", "Body", true],
  ["dark-theme", "t0", "Tier", true],
  ["github-copilot-pricing", "t0", "Category", true],
];
