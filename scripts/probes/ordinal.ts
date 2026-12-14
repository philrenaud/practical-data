/**
 * Probe. Compares question designs for ordinal detection and ordering on
 * label columns. It is not part of the eval. Its first run chose the design
 * that the eval scores (see docs/decisions.md). Run it with `npm run probes`.
 *
 * Each column gets two requests. The first lists the labels as the page does
 * and asks every design. The second lists them in reverse and asks the
 * extension's relation and pairwise questions again, to see how much the
 * listing order moves each answer.
 *
 * The "comes earlier" pair wording and the position questions are
 * reconstructions. The October 2026 wordings were never committed.
 */
import { orderFromPairs } from "../../src/core/order.ts";
import type { DecisionModel, Question } from "../../src/decide/model.ts";
import { categoricalQuestions, pairQuestions, probabilities, type Answers } from "../../src/decide/questions.ts";
import { labelProfile, type ProbeColumn } from "./columns.ts";
import { auc, fmt, range, type Section } from "./report.ts";

const ref = (h: string) => `the column \`column\` ("${h}")`;

/** The relation designs, keyed by question id. Each `read` returns P(ordered). */
const relationDesigns = (c: ProbeColumn) => {
  const production = categoricalQuestions(labelProfile(c.header, c.labels));
  return {
    noul: {
      question: {
        type: "noul",
        instructions: `Do the values of ${ref(c.header)} form a natural progression from less to more of one property, the way small < medium < large or Common < Uncommon < Rare do?`,
      } satisfies Question,
      read: (a: Answers) => {
        const x = a["noul"];
        return x?.type === "noul" ? x.noul : 0;
      },
    },
    choice4: {
      question: {
        type: "choice",
        instructions: `How do the values of ${ref(c.header)} relate to each other?`,
        criteria: {
          ordered_levels:
            "They are levels or grades of one property that most readers would put in the same order (sizes, tiers, severities, rarities, priorities, ratings).",
          unordered_kinds:
            "They are names, kinds, places, or groups with no inherent order (teams, regions, colors, weather types, leagues).",
          workflow_states: "They are stages or statuses of a process (open, in progress, done; preview, released).",
          options: "They are alternative options or modes where neither is more of anything (default vs custom).",
        },
      } satisfies Question,
      read: (a: Answers) => probabilities(a, "choice4")["ordered_levels"] ?? 0,
    },
    "c0.relation": {
      question: production.questions["c0.relation"]!,
      read: production.ordinalOf,
    },
  };
};

/** Pairs worded "which comes earlier", in both orders. `read` returns P(i before j). */
const earlierPairs = (header: string, labels: readonly string[]) => {
  const ask = (a: string, b: string): Question => ({
    type: "choice",
    instructions: { a, b, question: `In the natural order of ${ref(header)}, which of \`a\` and \`b\` comes earlier?` },
    criteria: { a: `"${a}" comes earlier than "${b}".`, b: `"${b}" comes earlier than "${a}".` },
  });
  const questions: Record<string, Question> = {};
  labels.forEach((a, i) =>
    labels.forEach((b, j) => {
      if (i !== j) questions[`ea.${i}_${j}`] = ask(a, b);
    }),
  );
  const read = (answers: Answers) => (i: number, j: number) =>
    ((probabilities(answers, `ea.${i}_${j}`)["a"] ?? 0.5) + (probabilities(answers, `ea.${j}_${i}`)["b"] ?? 0.5)) / 2;
  return { questions, read };
};

/** One Choice per label that asks for its position from lowest to highest. `read` returns the expected positions. */
const positions = (header: string, labels: readonly string[]) => {
  const slots = labels.map((_, k) => String(k + 1));
  const questions = Object.fromEntries(
    labels.map((label, i) => [
      `pos.${i}`,
      {
        type: "choice",
        instructions: {
          label,
          question: `Put the ${labels.length} values of ${ref(header)} in order from the lowest grade to the highest. In which position does \`label\` go?`,
        },
        criteria: Object.fromEntries(
          slots.map((s, k) => [
            s,
            k === 0 ? "1: the lowest grade" : k === slots.length - 1 ? `${s}: the highest grade` : `${s}`,
          ]),
        ),
      } satisfies Question,
    ]),
  );
  const read = (answers: Answers) =>
    labels.map((_, i) => {
      const p = probabilities(answers, `pos.${i}`);
      return slots.reduce((sum, s, k) => sum + (k + 1) * (p[s] ?? 0), 0);
    });
  return { questions, read };
};

/** Orders `labels` from a pairwise `lower(i, j)`. */
const ordered = (labels: readonly string[], lower: (i: number, j: number) => number) =>
  orderFromPairs(labels, lower).order;

const same = (a: readonly string[], b: readonly string[]) => a.join("\u0000") === b.join("\u0000");

/** The answers for one column. */
interface Reading {
  readonly column: ProbeColumn;
  readonly relation: Record<string, number>;
  /** The extension's relation answer with the labels listed in reverse. */
  readonly reversedRelation: number;
  readonly orders: {
    readonly lower: readonly string[];
    readonly lowerOneWay: readonly string[];
    readonly earlier: readonly string[];
    readonly position: readonly string[];
    readonly lowerReversed: readonly string[];
  } | null;
  /** Mean of (P(a) asked a, b + P(a) asked b, a) / 2 - 0.5 over the pairs. Positive means slot `a` is favored. */
  readonly slotBias: number | null;
  readonly pairAgreement: number | null;
}

const readColumn = async (model: DecisionModel, c: ProbeColumn): Promise<Reading> => {
  const designs = relationDesigns(c);
  const asksOrder = c.ordinal && c.labels.length >= 2;
  const lower = pairQuestions("c0", ref(c.header), c.labels);
  const earlier = earlierPairs(c.header, c.labels);
  const pos = positions(c.header, c.labels);
  const reversed = [...c.labels].reverse();
  const lowerRev = pairQuestions("c0", ref(c.header), reversed);
  const [listed, rev] = await Promise.all([
    model.evaluate({
      state: c.state(c.labels),
      questions: {
        ...Object.fromEntries(Object.entries(designs).map(([id, d]) => [id, d.question])),
        ...(asksOrder ? { ...lower.questions, ...earlier.questions, ...pos.questions } : {}),
      },
    }),
    model.evaluate({
      state: c.state(reversed),
      questions: { "c0.relation": designs["c0.relation"].question, ...(asksOrder ? lowerRev.questions : {}) },
    }),
  ]);
  const a = listed.answers;
  const relation = Object.fromEntries(Object.entries(designs).map(([id, d]) => [id, d.read(a)]));
  if (!asksOrder)
    return {
      column: c,
      relation,
      reversedRelation: designs["c0.relation"].read(rev.answers),
      orders: null,
      slotBias: null,
      pairAgreement: null,
    };
  const n = c.labels.length;
  const pa = (i: number, j: number) => probabilities(a, `c0.lt${i}_${j}`)["a"] ?? 0.5;
  let bias = 0;
  let pairs = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      bias += (pa(i, j) + pa(j, i)) / 2 - 0.5;
      pairs++;
    }
  const expected = pos.read(a);
  return {
    column: c,
    relation,
    reversedRelation: designs["c0.relation"].read(rev.answers),
    orders: {
      lower: ordered(c.labels, lower.read(a)),
      lowerOneWay: ordered(c.labels, pa),
      earlier: ordered(c.labels, earlier.read(a)),
      position: c.labels
        .map((l, i) => [l, expected[i]!] as const)
        .sort((x, y) => x[1] - y[1])
        .map(([l]) => l),
      lowerReversed: ordered(reversed, lowerRev.read(rev.answers)),
    },
    slotBias: bias / pairs,
    pairAgreement: orderFromPairs(c.labels, lower.read(a)).confidence,
  };
};

/** What decisions.md cited for each design after the October 2026 run. */
const CITED = {
  noul: "Category (Lightweight, Versatile, Powerful) 0.45, Status (Open, Resolved) 0.72",
  choice4: "true ordinals 0.6 to 1.0",
  production: "not cited; this wording came later",
  lower: "every case in the correct order",
  earlier: "GPU tiers and card rarities reversed",
  position: "worse than pairwise above three levels (no number)",
  bias: "a mild preference for slot `a` (no number)",
  listing: "Lightweight, Versatile, Powerful 0.41 to 0.53 by listing order",
  pairListing: "pairwise answers barely moved (0.98)",
};

/** Runs the probe on `columns` and returns its section of the results. */
export const ordinalProbe = async (model: DecisionModel, columns: readonly ProbeColumn[]): Promise<Section> => {
  const readings = await Promise.all(columns.map((c) => readColumn(model, c)));
  const ord = readings.filter((r) => r.column.ordinal);
  const not = readings.filter((r) => !r.column.ordinal);
  const detect = (id: string) => {
    const pos = ord.map((r) => r.relation[id]!);
    const neg = not.map((r) => r.relation[id]!);
    return `AUC ${fmt(auc(pos, neg))}; ordinals ${range(pos)}; others ${range(neg)}`;
  };
  const counted = `${ord.length} ordinal, ${not.length} not`;
  const known = ord.filter((r) => r.orders !== null && r.column.order !== null);
  const right = (pick: (o: NonNullable<Reading["orders"]>) => readonly string[], rs = known) =>
    `${rs.filter((r) => same(pick(r.orders!), r.column.order!)).length} of ${rs.length} in order, ${rs.filter((r) => same([...pick(r.orders!)].reverse(), r.column.order!)).length} reversed`;
  const long = known.filter((r) => r.column.labels.length > 3);
  const biases = ord.flatMap((r) => (r.slotBias === null ? [] : [r.slotBias]));
  const deltas = ord.map((r) => Math.abs(r.relation["c0.relation"]! - r.reversedRelation));
  const stable = ord.filter((r) => r.orders !== null && same(r.orders.lower, r.orders.lowerReversed));
  const agreement = ord.flatMap((r) => (r.pairAgreement === null ? [] : [r.pairAgreement]));
  return {
    title: "Ordinal question designs",
    script: "scripts/probes/ordinal.ts",
    about:
      "Each design is asked whether a column's labels are ordered levels. The score is the AUC of P(ordered) between the ordinal and the other columns, then the range of P(ordered) in each group. The order rows count columns whose pairwise order matches the hand label exactly.",
    rows: [
      { design: 'Noul, "natural progression"', score: detect("noul"), n: counted, cited: CITED.noul },
      {
        design: "Choice, four relations (Oct 2026 wording)",
        score: detect("choice4"),
        n: counted,
        cited: CITED.choice4,
      },
      {
        design: "Choice, the extension's six relations",
        score: detect("c0.relation"),
        n: counted,
        cited: CITED.production,
      },
      {
        design: 'Pairs, "lower grade", both orders',
        score: right((o) => o.lower),
        n: `${known.length} ordered`,
        cited: CITED.lower,
      },
      {
        design: 'Pairs, "lower grade", one order',
        score: right((o) => o.lowerOneWay),
        n: `${known.length} ordered`,
        cited: "",
      },
      {
        design: 'Pairs, "comes earlier" (reconstructed)',
        score: right((o) => o.earlier),
        n: `${known.length} ordered`,
        cited: CITED.earlier,
      },
      {
        design: "Position per label (reconstructed), over 3 levels",
        score: right((o) => o.position, long),
        n: `${long.length} ordered`,
        cited: CITED.position,
      },
      {
        design: 'Pairs, "lower grade", over 3 levels',
        score: right((o) => o.lower, long),
        n: `${long.length} ordered`,
        cited: "",
      },
      {
        design: "Slot `a` bias, one order",
        score: `mean ${fmt(mean(biases), true)}, ${range(biases, true)}`,
        n: `${biases.length} columns`,
        cited: CITED.bias,
      },
      {
        design: "Relation, labels listed in reverse",
        score: `mean shift ${fmt(mean(deltas))}, largest ${fmt(Math.max(...deltas))}`,
        n: `${deltas.length} ordinal`,
        cited: CITED.listing,
      },
      {
        design: "Pairwise order, labels listed in reverse",
        score: `${stable.length} of ${agreement.length} unchanged; agreement ${range(agreement)}`,
        n: `${agreement.length} ordinal`,
        cited: CITED.pairListing,
      },
    ],
    details: readings.map(
      (r) =>
        `${r.column.ordinal ? "ordinal" : "other  "} ${r.column.id}: noul ${fmt(r.relation["noul"]!)}, choice4 ${fmt(r.relation["choice4"]!)}, relation ${fmt(r.relation["c0.relation"]!)} (reversed ${fmt(r.reversedRelation)})${r.orders === null ? "" : orderDetail(r.orders)}`,
    ),
  };
};

/** Lists the "lower grade" order, then every other design's order that differs from it. */
const orderDetail = (o: NonNullable<Reading["orders"]>) =>
  [
    `; lower ${o.lower.join(" < ")}`,
    ...(["lowerOneWay", "lowerReversed", "position", "earlier"] as const)
      .filter((k) => !same(o[k], o.lower))
      .map((k) => `; ${k} ${o[k].join(" < ")}`),
  ].join("");

const mean = (xs: readonly number[]) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
