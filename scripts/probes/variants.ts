/**
 * Probe. Checks whether per-label row counts, sibling headers, or the whole
 * table in the state change the pairwise order of an ordinal column. Each
 * column gets one request per state. Run it with `npm run probes`.
 *
 * The full-table state is a reconstruction. The October 2026 version that
 * produced C < M < U < R was never committed.
 */
import { orderFromPairs } from "../../src/core/order.ts";
import type { DecisionModel } from "../../src/decide/model.ts";
import { pairQuestions } from "../../src/decide/questions.ts";
import type { ProbeColumn } from "./columns.ts";
import { fmt, range, type Section } from "./report.ts";

const STATES = ["base", "counts", "headers", "full_table"] as const;

/** The most rows the full-table state carries. */
const MAX_ROWS = 40;

/** What decisions.md cited for each state after the October 2026 run. */
const CITED: Record<(typeof STATES)[number], string> = {
  base: "",
  counts: "",
  headers: "",
  full_table: "orders got worse, such as C < M < U < R",
};

const LABELS: Record<(typeof STATES)[number], string> = {
  base: "Titles and labels only",
  counts: "Plus rows per label",
  headers: "Plus the other headers (the extension)",
  full_table: `Plus the whole table, up to ${MAX_ROWS} rows (reconstructed)`,
};

/** Runs the probe on the ordinal columns of `columns` that have a table, and returns its section of the results. */
export const variantsProbe = async (model: DecisionModel, columns: readonly ProbeColumn[]): Promise<Section> => {
  const targets = columns.filter((c) => c.ordinal && c.table !== null);
  const readings = await Promise.all(
    targets.map(async (c) => {
      const t = c.table!;
      const pairs = pairQuestions("c0", `the column \`column\` ("${c.header}")`, c.labels);
      const base = c.state(c.labels);
      const states = {
        base,
        counts: {
          ...base,
          column: {
            ...(base["column"] as object),
            rows_per_value: Object.fromEntries(c.labels.map((l, i) => [l, t.counts[i]])),
          },
        },
        headers: { ...base, other_columns: t.siblings },
        full_table: {
          ...base,
          other_columns: t.siblings,
          table: { headers: t.headers, rows: t.rows.slice(0, MAX_ROWS) },
        },
      };
      const results = await Promise.all(
        STATES.map(async (s) => {
          const r = await model.evaluate({ state: states[s], questions: pairs.questions });
          return orderFromPairs(c.labels, pairs.read(r.answers));
        }),
      );
      return {
        column: c,
        results: Object.fromEntries(STATES.map((s, i) => [s, results[i]!])) as Record<
          (typeof STATES)[number],
          (typeof results)[number]
        >,
      };
    }),
  );
  const known = readings.filter((r) => r.column.order !== null);
  return {
    title: "State variants for the pairwise order",
    script: "scripts/probes/variants.ts",
    about:
      "Each state asks the extension's pairwise questions, both orders. The score counts columns whose order matches the hand label exactly, then the range of agreement, the mean probability of the chosen direction of each pair.",
    rows: STATES.map((s) => ({
      design: LABELS[s],
      score: `${known.filter((r) => r.results[s].order.join("|") === r.column.order!.join("|")).length} of ${known.length} in order; agreement ${range(readings.map((r) => r.results[s].confidence))}`,
      n: `${readings.length} ordinal, ${known.length} with an order`,
      cited: CITED[s],
    })),
    details: readings.map(
      (r) =>
        `${r.column.id}: ${STATES.map((s) => `${s} ${r.results[s].order.join(" < ")} (${fmt(r.results[s].confidence)})`).join("; ")}`,
    ),
  };
};
