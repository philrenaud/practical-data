/**
 * Scores one eval run for the model comparison in fixtures/model-comparison.json.
 * scripts/compare-models.ts writes that file, and the tests site reads it.
 * The checks come from scorePage, so a model's row matches its eval summary.
 */
import type { PageJudgment, TableJudgment } from "../../src/core/types.ts";
import { scorePage, type Check, type CheckKind, type PageExpect } from "./score.ts";

export interface KindTally {
  readonly ok: number;
  readonly total: number;
}

/** The failing polarity checks of a run, by what the model answered. */
export interface PolarityMisses {
  /** The model said neutral, and the label names a direction. */
  readonly neutral: number;
  /** The model said the direction opposite to the label. The scale is then painted backwards. */
  readonly opposite: number;
  /** The model said a direction, and the label is neutral. */
  readonly unexpected: number;
}

export interface RunScore {
  readonly kinds: Readonly<Record<CheckKind, KindTally>>;
  readonly polarityMisses: PolarityMisses;
  readonly requests: number;
  readonly inputTokens: number;
  /** Tables whose judgment failed after retries. Their labeled columns count as misses. */
  readonly failedTables: number;
}

/** How a model is reached. "typesafe" is the TypeSafe API, and "workers-ai" is Cloudflare Workers AI. */
export type Route = "typesafe" | "workers-ai" | "openrouter";

export interface ModelRow extends RunScore {
  /** The model id that the provider takes, such as "google/gemini-decision-1". */
  readonly id: string;
  readonly name: string;
  readonly vendor: string;
  readonly via: Route;
  /** US dollars per million input tokens. Null when no price is published. */
  readonly pricePerMTok: number | null;
  /** True for the extension's default model. */
  readonly isDefault: boolean;
}

export interface Comparison {
  /** The day of the eval runs, as YYYY-MM-DD. */
  readonly generated: string;
  readonly corpus: { readonly pages: number; readonly checks: number };
  /** Sorted with byFewestMisses. */
  readonly models: readonly ModelRow[];
  /** Models that have no score, each with the reason. */
  readonly failed: readonly { readonly id: string; readonly name: string; readonly reason: string }[];
  /** The tables that the page shows, each with the judgment that shades it. */
  readonly tables: readonly JudgedTable[];
}

/**
 * A table as the page shows it. The page renders these strings and the judge
 * reads the same strings, so the painted cells always match the judgment.
 */
export interface DisplayTable {
  readonly id: string;
  readonly title: string;
  readonly headers: readonly string[];
  /** One row for each model, in the order of `Comparison.models` for the misses table. */
  readonly rows: readonly (readonly string[])[];
}

export interface JudgedTable extends DisplayTable {
  readonly judgment: TableJudgment;
}

/** The check kinds in column order, each with its header in the misses table. */
export const KIND_COLUMNS: readonly { readonly kind: CheckKind; readonly header: string }[] = [
  { kind: "detect", header: "Shade" },
  { kind: "polarity", header: "Direction" },
  { kind: "transform", header: "Log" },
  { kind: "order", header: "Labels" },
  { kind: "aggregates", header: "Totals" },
  { kind: "shared", header: "Shared" },
  { kind: "orientation", header: "Rows" },
];

const emptyKinds = (): Record<CheckKind, { ok: number; total: number }> => ({
  detect: { ok: 0, total: 0 },
  polarity: { ok: 0, total: 0 },
  transform: { ok: 0, total: 0 },
  order: { ok: 0, total: 0 },
  aggregates: { ok: 0, total: 0 },
  shared: { ok: 0, total: 0 },
  orientation: { ok: 0, total: 0 },
});

/**
 * Returns the kind of a failing polarity check, or null for any other check.
 * It reads the check's `expected` and `actual` fields, not its message.
 */
const polarityMiss = (check: Check): keyof PolarityMisses | null => {
  if (check.kind !== "polarity" || check.ok) return null;
  if (check.actual === "neutral") return "neutral";
  const opposite = check.actual === "higher_is_better" ? "lower_is_better" : "higher_is_better";
  return check.expected.split("|").includes(opposite) ? "opposite" : "unexpected";
};

/**
 * Scores a run's judgments on the pages in `slugs`. Returns null if the run
 * lacks one of the pages, because a partial run has different totals.
 */
export const scoreRun = (
  run: Readonly<Record<string, PageJudgment>>,
  expectations: Readonly<Record<string, PageExpect>>,
  slugs: readonly string[],
): RunScore | null => {
  const kinds = emptyKinds();
  const polarityMisses = { neutral: 0, opposite: 0, unexpected: 0 };
  let requests = 0;
  let inputTokens = 0;
  let failedTables = 0;
  for (const slug of slugs) {
    const judgment = run[slug];
    const expect = expectations[slug];
    if (judgment === undefined || expect === undefined) return null;
    requests += judgment.usage.requests;
    inputTokens += judgment.usage.inputTokens;
    failedTables += judgment.failed.length;
    for (const check of scorePage(slug, judgment, expect)) {
      kinds[check.kind].total++;
      if (check.ok) kinds[check.kind].ok++;
      const miss = polarityMiss(check);
      if (miss !== null) polarityMisses[miss]++;
    }
  }
  return { kinds, polarityMisses, requests, inputTokens, failedTables };
};

/** Returns the number of failing checks in a run, over every kind. */
export const missCount = (score: RunScore): number =>
  Object.values(score.kinds).reduce((n, k) => n + k.total - k.ok, 0);

/** Returns the number of checks in a run, over every kind. */
export const checkCount = (score: RunScore): number => Object.values(score.kinds).reduce((n, k) => n + k.total, 0);

/** Orders runs by fewest failing checks. Ties go to the run with fewer opposite directions. */
export const byFewestMisses = (a: RunScore, b: RunScore): number =>
  missCount(a) - missCount(b) || a.polarityMisses.opposite - b.polarityMisses.opposite;

/**
 * Returns a price per million input tokens as text, with two decimals, or
 * three when the third is not zero. A free model is "$0", and a model with no
 * price is an empty string.
 */
const priceText = (price: number | null): string =>
  price === null ? "" : price === 0 ? "$0" : `$${price.toFixed(3).replace(/(\.\d\d)0$/, "$1")}`;

/** Returns the cost of a run's input tokens at the model's price, or an empty string with no price. */
const costText = (m: ModelRow): string =>
  m.pricePerMTok === null ? "" : `$${((m.inputTokens * m.pricePerMTok) / 1e6).toFixed(2)}`;

/**
 * Returns the main table: for each model, the checks that it missed of each
 * kind, their sum, its price, and the cost of its run. A cell holds a count
 * and not "578/580", because the judge reads such a fraction as a record and
 * leaves the column plain.
 */
export const missesTable = (models: readonly ModelRow[]): DisplayTable => ({
  id: "misses",
  title: "Checks missed by each decision model",
  headers: ["Model", ...KIND_COLUMNS.map((k) => k.header), "Missed", "Price", "This run"],
  rows: models.map((m) => [
    m.name,
    ...KIND_COLUMNS.map((k) => String(m.kinds[k.kind].total - m.kinds[k.kind].ok)),
    String(missCount(m)),
    priceText(m.pricePerMTok),
    costText(m),
  ]),
});

/** Returns the polarity misses of each model that has one, by what the model answered. */
export const directionsTable = (models: readonly ModelRow[]): DisplayTable => ({
  id: "directions",
  title: "Direction checks missed by each decision model",
  headers: ["Model", "Said neutral", "Opposite direction", "Direction where I labelled neutral"],
  rows: models
    .filter((m) => m.polarityMisses.neutral + m.polarityMisses.opposite + m.polarityMisses.unexpected > 0)
    .map((m) => [
      m.name,
      String(m.polarityMisses.neutral),
      String(m.polarityMisses.opposite),
      String(m.polarityMisses.unexpected),
    ]),
});
