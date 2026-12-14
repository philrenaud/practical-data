/**
 * Scores one eval run for the model comparison in fixtures/model-comparison.json.
 * scripts/compare-models.ts writes that file, and the tests site reads it.
 * The checks come from scorePage, so a model's row matches its eval summary.
 */
import type { PageJudgment } from "../../src/core/types.ts";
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
}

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
