/**
 * Probe. Checks whether sibling context, meaning other headers and row names,
 * changes the relation answer for a label column. Each column gets one
 * request per state. Run it with `npm run probes`. See docs/decisions.md for
 * the results.
 */
import type { DecisionModel } from "../../src/decide/model.ts";
import { categoricalQuestions } from "../../src/decide/questions.ts";
import { labelProfile, type ProbeColumn } from "./columns.ts";
import { auc, fmt, range, type Section } from "./report.ts";

const STATES = ["base", "siblings", "siblings_rows"] as const;

/** The cutoff at which the extension calls a column ordinal on the relation answer alone. */
const ORDINAL = 0.7;

/** What decisions.md cited for each state after the October 2026 run. */
const CITED: Record<(typeof STATES)[number], string> = {
  base: "Lightweight, Versatile, Powerful 0.67",
  siblings: "Lightweight, Versatile, Powerful 0.85; Status, Region, Team 0.00",
  siblings_rows: "",
};

/** Runs the probe on the columns of `columns` that have a table, and returns its section of the results. */
export const contextProbe = async (model: DecisionModel, columns: readonly ProbeColumn[]): Promise<Section> => {
  const withTable = columns.filter((c) => c.table !== null);
  const readings = await Promise.all(
    withTable.map(async (c) => {
      const t = c.table!;
      const q = categoricalQuestions(labelProfile(c.header, c.labels));
      const base = c.state(c.labels);
      const states = {
        base,
        siblings: { ...base, other_columns: t.siblings },
        siblings_rows: { ...base, other_columns: t.siblings, rows_are: t.rows.slice(0, 4).map((r) => r[0]) },
      };
      const p = await Promise.all(
        STATES.map(async (s) =>
          q.ordinalOf((await model.evaluate({ state: states[s], questions: q.questions })).answers),
        ),
      );
      return {
        column: c,
        p: Object.fromEntries(STATES.map((s, i) => [s, p[i]!])) as Record<(typeof STATES)[number], number>,
      };
    }),
  );
  const ord = readings.filter((r) => r.column.ordinal);
  const not = readings.filter((r) => !r.column.ordinal);
  return {
    title: "Sibling context",
    script: "scripts/probes/context.ts",
    about: `Each state asks the extension's relation question. The score is the AUC of P(ordered levels) between the ordinal and the other columns, the range in each group, and how many in each group reach ${ORDINAL}, the extension's cutoff.`,
    rows: STATES.map((s) => {
      const pos = ord.map((r) => r.p[s]);
      const neg = not.map((r) => r.p[s]);
      const over = (xs: number[]) => xs.filter((x) => x >= ORDINAL).length;
      return {
        design:
          s === "base"
            ? "Titles and labels only"
            : s === "siblings"
              ? "Plus the other headers (the extension)"
              : "Plus the other headers and four row names",
        score: `AUC ${fmt(auc(pos, neg))}; ordinals ${range(pos)}, ${over(pos)} of ${pos.length} at ${ORDINAL}; others ${range(neg)}, ${over(neg)} of ${neg.length} at ${ORDINAL}`,
        n: `${ord.length} ordinal, ${not.length} not`,
        cited: CITED[s],
      };
    }),
    details: readings.map(
      (r) =>
        `${r.column.ordinal ? "ordinal" : "other  "} ${r.column.id}: ${STATES.map((s) => `${s} ${fmt(r.p[s])}`).join(", ")}`,
    ),
  };
};
