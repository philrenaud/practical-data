/**
 * The numbers and the Markdown that the probes report.
 */

/** One design's result. `cited` is what docs/decisions.md said after the previous run. */
export interface Row {
  readonly design: string;
  readonly score: string;
  readonly n: string;
  readonly cited: string;
}

/** One probe's results. `details` lists every column's raw numbers. */
export interface Section {
  readonly title: string;
  readonly script: string;
  readonly about: string;
  readonly rows: readonly Row[];
  readonly details: readonly string[];
}

/**
 * Returns the probability that a random positive scores above a random
 * negative, counting ties as half. NaN when either group is empty.
 */
export const auc = (positives: readonly number[], negatives: readonly number[]): number => {
  if (positives.length === 0 || negatives.length === 0) return NaN;
  let wins = 0;
  for (const p of positives) for (const n of negatives) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (positives.length * negatives.length);
};

/** Formats a number to two decimals, or "n/a". With `signed`, positive numbers get a plus sign. */
export const fmt = (x: number, signed = false): string =>
  Number.isFinite(x) ? `${signed && x > 0 ? "+" : ""}${x.toFixed(2)}` : "n/a";

/** Formats the smallest and largest of `xs` as "a to b". */
export const range = (xs: readonly number[], signed = false): string =>
  xs.length === 0 ? "n/a" : `${fmt(Math.min(...xs), signed)} to ${fmt(Math.max(...xs), signed)}`;

const cell = (s: string) => s.replaceAll("|", "\\|");

/** Renders one section as a heading, a sentence, a table, and the per-column numbers. */
export const renderSection = (s: Section, source: string): string =>
  [
    `### ${s.title}, ${source}`,
    "",
    `From \`${s.script}\`. ${s.about}`,
    "",
    "| Design | Score | n | Cited last time |",
    "| --- | --- | --- | --- |",
    ...s.rows.map((r) => `| ${cell(r.design)} | ${cell(r.score)} | ${cell(r.n)} | ${cell(r.cited)} |`),
    "",
    "<details><summary>Per column</summary>",
    "",
    ...s.details.map((d) => `- ${d}`),
    "",
    "</details>",
    "",
  ].join("\n");
