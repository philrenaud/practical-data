import { test } from "node:test";
import assert from "node:assert/strict";
import { DecisionError, type Answer, type DecisionModel, type DecisionRequest } from "../src/judge/model.ts";
import { judgePage, type JudgeFailure } from "../src/judge/judge.ts";
import { followsRows, sumRows } from "../src/judge/questions.ts";
import type { NumericProfile } from "../src/read/profile.ts";
import type { PageSnapshot } from "../src/types.ts";

/** A fake model that answers by question id, so tests exercise judge composition, not inference. */
const scripted = (answer: (id: string, req: DecisionRequest) => Answer): DecisionModel => ({
  name: "scripted",
  evaluate: async (req) => ({
    model: "scripted",
    answers: Object.fromEntries(Object.keys(req.questions).map((id) => [id, answer(id, req)])),
    usage: { input_tokens: 1 },
  }),
});

const choice = (probabilities: Record<string, number>): Answer => {
  const [choice] = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]!;
  return { type: "choice", choice, probabilities, confidence: 1 };
};

const pricing = (id: string, headers: string[], rows: string[][]) => ({ id, title: id, headers, rows });

const page: PageSnapshot = {
  title: "Pricing",
  tables: [
    pricing(
      "t0",
      ["Model", "Category", "Input"],
      [
        ["A", "Lightweight", "$0.25"],
        ["B", "Powerful", "$15.00"],
        ["C", "Versatile", "$2.50"],
        ["D", "Lightweight", "$0.10"],
      ],
    ),
    pricing(
      "t1",
      ["Model", "Category", "Input"],
      [
        ["E", "Versatile", "$3.00"],
        ["F", "Powerful", "$30.00"],
        ["G", "Versatile", "$1.00"],
      ],
    ),
  ],
};

// The rank of each label, keyed by its text in the pairwise question.
const rankOf: Record<string, number> = { Lightweight: 1, Versatile: 2, Powerful: 3, Default: 1, "Long context": 2 };

const answers = scripted((id, req) => {
  if (id.endsWith(".role")) return choice({ measure: 0.9, identifier: 0.05, time: 0.03, rank: 0.02 });
  if (id.endsWith(".polarity")) return choice({ lower_is_better: 0.9, higher_is_better: 0.05, neutral: 0.05 });
  if (id.endsWith(".log")) return { type: "noul", noul: 0.8 };
  if (id.endsWith(".relation"))
    return choice({ ordered_levels: 0.9, unordered_kinds: 0.1, workflow_states: 0, options: 0 });
  if (id.endsWith(".share")) return { type: "noul", noul: 0.9 };
  if (/\.lt\d+_\d+$/.test(id)) {
    const { a, b } = req.questions[id]!.instructions as { a: string; b: string };
    const known = a in rankOf && b in rankOf;
    return choice(
      known && rankOf[a]! < rankOf[b]! ? { a: 0.95, b: 0.05 } : known ? { a: 0.05, b: 0.95 } : { a: 0.5, b: 0.5 },
    );
  }
  return { type: "noul", noul: 0 };
});

test("judges price and category columns, sharing scales across tables", async () => {
  const j = await judgePage(answers, page);
  const [t0, t1] = j.tables;
  const input0 = t0!.encodings.find((e) => e.header === "Input");
  const input1 = t1!.encodings.find((e) => e.header === "Input");
  assert.ok(input0?.kind === "quantitative" && input1?.kind === "quantitative");
  assert.equal(input0.polarity, "lower_is_better");
  assert.equal(input0.transform, "log");
  assert.deepEqual(input0.domain, [0.1, 30]);
  assert.deepEqual(input1.domain, [0.1, 30]);
  assert.equal(input0.group, input1.group);

  const cat1 = t1!.encodings.find((e) => e.header === "Category");
  assert.ok(cat1?.kind === "ordinal");
  // t1 has no "Lightweight" row, but the shared order still spans all three levels.
  assert.deepEqual(cat1.order, ["lightweight", "versatile", "powerful"]);
  assert.deepEqual(
    t0!.skipped.map((s) => s.header),
    ["Model"],
  );
  // Per table: numeric request, then per label column (Model, Category) a relation request and,
  // because the script calls everything ordered, a pairwise request; then one share request.
  assert.equal(j.usage.requests, 11);
});

test("declines numeric columns the model calls identifiers", async () => {
  const ids = scripted((id) =>
    id.endsWith(".role")
      ? choice({ measure: 0.1, identifier: 0.85, time: 0.03, rank: 0.02 })
      : id.endsWith(".relation")
        ? choice({ ordered_levels: 0.05, unordered_kinds: 0.9, workflow_states: 0.05, options: 0 })
        : { type: "noul", noul: 0 },
  );
  const j = await judgePage(ids, { ...page, tables: [page.tables[0]!] });
  assert.deepEqual(j.tables[0]!.encodings, []);
  assert.deepEqual(
    j.tables[0]!.skipped.map((s) => [s.header, s.reason]),
    [
      ["Model", "labels look like unordered kinds"],
      ["Category", "labels look like unordered kinds"],
      ["Input", "looks like identifier"],
    ],
  );
});

test("drops two-level ordinals unless a shared scale widens them", async () => {
  const tiers: PageSnapshot = {
    ...page,
    tables: [
      pricing(
        "t0",
        ["Model", "Tier", "Input"],
        [
          ["A", "Default", "$1.00"],
          ["B", "Long context", "$2.00"],
          ["C", "Default", "$1.50"],
        ],
      ),
    ],
  };
  const j = await judgePage(answers, tiers);
  assert.deepEqual(
    j.tables[0]!.encodings.map((e) => e.header),
    ["Input"],
  );
  assert.equal(j.tables[0]!.skipped.find((s) => s.header === "Tier")?.reason, "only two levels");

  // In the shared page, t1 has only Versatile and Powerful, but it keeps its color through t0's three-level scale.
  const shared = await judgePage(answers, page);
  assert.ok(shared.tables[1]!.encodings.some((e) => e.header === "Category"));
});

test("a failed share request keeps per-table scales instead of failing the page", async () => {
  const flaky: DecisionModel = {
    name: "flaky",
    evaluate: async (req) => {
      if (Object.keys(req.questions).some((id) => id.endsWith(".share")))
        throw new DecisionError({ reason: "overloaded", message: "529" });
      return answers.evaluate(req);
    },
  };
  const reported: JudgeFailure[] = [];
  const j = await judgePage(flaky, page, { onFailure: (failure) => reported.push(failure) });
  assert.deepEqual(
    reported.map((f) => [f.table, f.error.reason, f.error.message]),
    [[null, "overloaded", "529"]],
  );
  const inputs = j.tables.map((t) => t.encodings.find((e) => e.header === "Input"));
  assert.ok(inputs.every((e) => e?.kind === "quantitative" && e.group === null));
  assert.deepEqual(
    inputs.map((e) => (e?.kind === "quantitative" ? e.domain : null)),
    [
      [0.1, 15],
      [1, 30],
    ],
  );
});

test("one table's failure leaves the other tables judged", async () => {
  const failSecond: DecisionModel = {
    name: "partial",
    evaluate: async (req) => {
      if (JSON.stringify(req.state).includes('"F"') || JSON.stringify(req.state).includes("$30.00"))
        throw new DecisionError({ reason: "overloaded", message: "529" });
      return answers.evaluate(req);
    },
  };
  const reported: JudgeFailure[] = [];
  const j = await judgePage(failSecond, page, { onFailure: (failure) => reported.push(failure) });
  assert.deepEqual(
    j.tables.map((t) => t.id),
    ["t0"],
  );
  assert.deepEqual(j.failed, [{ id: "t1", reason: "overloaded" }]);
  // The judgment is sent to browsers, so the provider's message goes to the callback and not into it.
  assert.deepEqual(
    reported.map((f) => [f.table, f.error.reason, f.error.message]),
    [["t1", "overloaded", "529"]],
  );
});

test("when every table fails, judgePage rejects and reports nothing", async () => {
  const down: DecisionModel = {
    name: "down",
    evaluate: async () => {
      throw new DecisionError({ reason: "network", message: "TypeError: fetch failed" });
    },
  };
  const reported: JudgeFailure[] = [];
  await assert.rejects(
    judgePage(down, page, { onFailure: (failure) => reported.push(failure) }),
    (e) => e instanceof DecisionError && e.reason === "network" && e.message === "TypeError: fetch failed",
  );
  assert.deepEqual(reported, []);
});

test("unordered label columns never send pairwise order questions", async () => {
  const asked: string[] = [];
  const unordered: DecisionModel = {
    name: "unordered",
    evaluate: async (req) => {
      asked.push(...Object.keys(req.questions));
      return {
        model: "unordered",
        answers: Object.fromEntries(
          Object.keys(req.questions).map((id) => [
            id,
            id.endsWith(".relation")
              ? choice({
                  ordered_levels: 0.05,
                  unordered_kinds: 0.95,
                  workflow_states: 0,
                  options: 0,
                  scores_or_records: 0,
                  names_or_versions: 0,
                })
              : id.endsWith(".role")
                ? choice({ measure: 0.9, identifier: 0.1, time: 0, rank: 0, bins: 0, record: 0, threshold: 0 })
                : id.endsWith(".polarity")
                  ? choice({ higher_is_better: 0.1, lower_is_better: 0.8, neutral: 0.1 })
                  : ({ type: "noul", noul: 0 } as Answer),
          ]),
        ),
        usage: { input_tokens: 1 },
      };
    },
  };
  await judgePage(unordered, { ...page, tables: [page.tables[0]!] });
  assert.equal(asked.filter((id) => /\.lt\d+_\d+$/.test(id)).length, 0);
});

test("never offers a share for same-named columns of different magnitude", async () => {
  // Home runs per game (0 to 1) and per season (4 to 62) share a header but not a scale.
  const games = pricing(
    "t0",
    ["Date", "HR"],
    [
      ["Sep 12", "0"],
      ["Sep 13", "1"],
      ["Sep 14", "0"],
      ["Sep 15", "1"],
    ],
  );
  const seasons = pricing(
    "t1",
    ["Season", "HR"],
    [
      ["2017", "52"],
      ["2022", "62"],
      ["2023", "37"],
      ["2016", "4"],
    ],
  );
  const asked: string[] = [];
  const spy = scripted((id, req) => {
    if (id.endsWith(".share")) asked.push(JSON.stringify(req.questions[id]!.instructions));
    if (id.endsWith(".role")) return choice({ measure: 0.9, identifier: 0.05, time: 0.03, rank: 0.02 });
    if (id.endsWith(".polarity")) return choice({ higher_is_better: 0.9, lower_is_better: 0.05, neutral: 0.05 });
    if (id.endsWith(".share")) return { type: "noul", noul: 0.9 };
    return choice({ unordered_kinds: 0.9, ordered_levels: 0.1, workflow_states: 0, options: 0 });
  });
  const j = await judgePage(spy, { ...page, tables: [games, seasons] });
  const hr = j.tables.map((t) => t.encodings.find((e) => e.header === "HR"));
  assert.ok(hr[0]?.kind === "quantitative" && hr[1]?.kind === "quantitative");
  assert.equal(hr[0].group, null);
  assert.equal(hr[1].group, null);
  assert.deepEqual(hr[0].domain, [0, 1]);
  assert.equal(asked.length, 0);
});

test("columns on one shared scale share one direction", async () => {
  // Prices from two stores. The model is sure about one table and unsure about the other.
  const a = pricing(
    "t0",
    ["Item", "Price"],
    [
      ["Kettle", "$39"],
      ["Toaster", "$54"],
      ["Blender", "$89"],
    ],
  );
  const b = pricing(
    "t1",
    ["Item", "Price"],
    [
      ["Kettle", "$35"],
      ["Toaster", "$59"],
      ["Blender", "$95"],
    ],
  );
  const split = scripted((id, req) => {
    const table = (req.state as { table_title?: string }).table_title;
    if (id.endsWith(".role")) return choice({ measure: 0.95, identifier: 0.02, time: 0.02, rank: 0.01 });
    if (id.endsWith(".polarity"))
      return table === "t0"
        ? choice({ lower_is_better: 0.9, higher_is_better: 0.05, neutral: 0.05 })
        : choice({ lower_is_better: 0.5, neutral: 0.45, higher_is_better: 0.05 });
    if (id.endsWith(".share")) return { type: "noul", noul: 0.9 };
    return choice({ unordered_kinds: 0.9, ordered_levels: 0.1, workflow_states: 0, options: 0 });
  });
  const j = await judgePage(split, { ...page, tables: [a, b] });
  const [p0, p1] = j.tables.map((t) => t.encodings.find((e) => e.header === "Price"));
  assert.ok(p0?.kind === "quantitative" && p1?.kind === "quantitative");
  assert.equal(p0.group, p1.group);
  assert.equal(p0.polarity, "lower_is_better");
  assert.equal(p1.polarity, "lower_is_better");
});

test("brackets that name the rows are ignored; brackets that are values are shaded", async () => {
  // Age brackets name each row, as years do. A median-age bracket is a value of the row.
  const ages = pricing(
    "t0",
    ["Age group", "Median age", "Population"],
    [
      ["0–14", "5–9", "14,000"],
      ["15–64", "35–39", "72,000"],
      ["65+", "70–74", "36,000"],
      ["15–24", "20–24", "11,000"],
    ],
  );
  const bins = scripted((id) => {
    if (id.endsWith(".role"))
      return id.startsWith("n2.") ? choice({ measure: 0.95, bins: 0.05 }) : choice({ bins: 0.95, measure: 0.05 });
    if (id.endsWith(".polarity")) return choice({ neutral: 0.9, higher_is_better: 0.05, lower_is_better: 0.05 });
    return { type: "noul", noul: 0 };
  });
  const j = await judgePage(bins, { ...page, tables: [ages] });
  const shaded = j.tables[0]!.encodings.map((e) => e.header);
  assert.ok(!shaded.includes("Age group"), "row-naming brackets are ignored");
  assert.ok(shaded.includes("Median age"), "bracket values are shaded");
  assert.ok(shaded.includes("Population"));
});

test("ranks that count the rows, and ranks that don't", () => {
  const follows = (values: (number | null)[]) => followsRows({ values } as unknown as NumericProfile);
  assert.ok(follows([1, 2, 3, 4]));
  assert.ok(follows([51, 52, 53]), "a second page");
  assert.ok(follows([1, 1, 3, 4]), "ties, competition style");
  assert.ok(follows([1, 1, 2, 3]), "ties, dense style");
  assert.ok(follows([10, 9, 8, 7]), "counting down");
  assert.ok(follows([1, null, 3]));
  assert.ok(follows([7, 8, null, 10]), "a tie written once");
  assert.ok(!follows([2, 1, 5, 3]), "one outlet's ranking");
  assert.ok(!follows([3, 4, 5, 7, 8, 9, 9, 10]), "rising, but not one row at a time");
});

test("ranks in row order are ignored; ranks out of row order are shaded, on a linear scale", async () => {
  // A combined ranking sorted by its own order, beside one outlet's ranking of the same teams.
  const rankings = pricing(
    "t0",
    ["#", "Team", "Outlet A"],
    [
      ["1", "Gulls", "2"],
      ["2", "Owls", "1"],
      ["3", "Elks", "5"],
      ["4", "Foxes", "3"],
      ["5", "Hawks", "4"],
      ["6", "Bears", "12"],
      ["7", "Wolves", "6"],
      ["8", "Rams", "9"],
      ["9", "Jays", "7"],
      ["10", "Cats", "8"],
      ["11", "Lynx", "10"],
      ["12", "Pikes", "11"],
    ],
  );
  const ranks = scripted((id) => {
    if (id.endsWith(".role")) return choice({ rank: 0.9, measure: 0.1 });
    if (id.endsWith(".polarity")) return choice({ lower_is_better: 0.9, higher_is_better: 0.05, neutral: 0.05 });
    return { type: "noul", noul: 1 };
  });
  const j = await judgePage(ranks, { ...page, tables: [rankings] });
  const t = j.tables[0]!;
  assert.deepEqual(
    t.encodings.map((e) => e.header),
    ["Outlet A"],
  );
  const outlet = t.encodings[0]!;
  assert.ok(outlet.kind === "quantitative");
  assert.equal(outlet.polarity, "lower_is_better");
  assert.equal(outlet.transform, "linear", "the model's log answer is overruled for ranks");
  assert.equal(t.skipped.find((s) => s.header === "#")?.reason, "looks like rank");
});

test("date columns are shaded by code, never asked about, and never shared", async () => {
  const now = Date.UTC(2026, 9, 20);
  const asked: string[] = [];
  const model = scripted((id) => {
    asked.push(id);
    return { type: "noul", noul: 0 };
  });
  // Nine unique names read as free text, so the dates are the only candidate column.
  const releases = (id: string) =>
    pricing(
      id,
      ["Set", "Released"],
      [
        ["Alpha", "August 5, 1993"],
        ["Beta", "October 4, 1993"],
        ["Unlimited", "December 1, 1993"],
        ["Arabian Nights", "December 17, 1993"],
        ["Antiquities", "March 4, 1994"],
        ["Legends", "June 1, 1994"],
        ["The Dark", "August 1, 1994"],
        ["Ice Age", "June 1995"],
        ["Mirage", "3 days ago"],
      ],
    );
  const j = await judgePage(model, { title: "Sets", tables: [releases("t0"), releases("t1")] }, { now });
  assert.deepEqual(asked, []);
  assert.equal(j.usage.requests, 0);
  const e = j.tables[0]!.encodings[0]!;
  assert.equal(e.kind === "quantitative" && e.unit, "ago");
  assert.deepEqual(e.kind === "quantitative" && [e.polarity, e.transform, e.group], ["neutral", "linear", null]);
  assert.deepEqual(e.kind === "quantitative" && e.domain, [Date.UTC(1993, 7, 5), now - 3 * 86_400_000]);
  assert.deepEqual(
    j.tables[0]!.skipped.map((s) => s.header),
    ["Set"],
  );
});

test("a shared ordinal scale too wide to reorder leaves each table its own order", async () => {
  // Seven grades per table and thirteen across both: more than the union order asks about.
  const grades = Array.from({ length: 13 }, (_, i) => `G${String(i + 1).padStart(2, "0")}`);
  const graded = (id: string, levels: readonly string[]) =>
    pricing(
      id,
      ["Item", "Grade"],
      levels.map((g, i) => [`${id}-${i}`, g]),
    );
  const model = scripted((id, req) => {
    if (id.endsWith(".relation"))
      return choice({ ordered_levels: 0.95, unordered_kinds: 0.05, workflow_states: 0, options: 0 });
    if (id.endsWith(".polarity")) return choice({ higher_is_better: 0.9, lower_is_better: 0.05, neutral: 0.05 });
    if (id.endsWith(".share")) return { type: "noul", noul: 0.9 };
    if (/\.lt\d+_\d+$/.test(id)) {
      const { a, b } = req.questions[id]!.instructions as { a: string; b: string };
      return a < b ? choice({ a: 0.95, b: 0.05 }) : choice({ a: 0.05, b: 0.95 });
    }
    return { type: "noul", noul: 0 };
  });
  const tables = [graded("t0", grades.slice(0, 7)), graded("t1", grades.slice(6))];
  const j = await judgePage(model, { ...page, tables });
  const grade1 = j.tables[1]!.encodings.find((e) => e.header === "Grade");
  assert.ok(grade1?.kind === "ordinal");
  assert.deepEqual(
    grade1.order,
    grades.slice(6).map((g) => g.toLowerCase()),
  );
  assert.equal(grade1.group, null);
});

test("a row whose numbers add up to the other rows is a total", () => {
  const columns = (...cols: (number | null)[][]) => cols.map((values) => ({ values }) as unknown as NumericProfile);
  // A box score: the last row sums each column, with no label to say so.
  assert.deepEqual(sumRows(columns([5, 3, 2, 1, 11], [2, 1, 1, 0, 4], [0, 0, 1, 0, 1]), 5), [4]);
  assert.deepEqual(sumRows(columns([11, 5, 3, 2, 1], [4, 2, 1, 1, 0]), 5), [0], "a total on top");
  assert.deepEqual(
    sumRows(columns([5, 3, 2, 1, 11], [2, 1, 1, 0, 4], [12, 7, 33, 81, 0]), 5),
    [4],
    "a jersey number does not hide the total",
  );
  assert.deepEqual(sumRows(columns([0.33, 0.33, 0.34, 1]), 4), [], "one column of a small table is not enough");
  assert.deepEqual(sumRows(columns([620, 380, 1000], [62, 38, 100]), 3), [2], "an election result's total");
  assert.deepEqual(
    sumRows(columns([620, 380, 1000], [62, 38, 100], [4, 2, 1]), 3),
    [],
    "a small table needs every column to add up",
  );
  // A short rushing table: carries, yards and touchdowns add up; the average and the longest do not.
  assert.deepEqual(
    sumRows(columns([14, 6, 2, 22], [71, 20, -3, 88], [5.1, 3.3, -1.5, 4.0], [1, 0, 0, 1], [19, 8, -1, 19]), 4),
    [3],
    "a small table's average and longest sit inside the others' range",
  );
  assert.deepEqual(
    sumRows(columns([14, 6, 2, 22], [71, 20, -3, 88], [5.1, 3.3, -1.5, 4.0], [19, 8, -1, 19], [7, 3, 4, 5]), 4),
    [],
    "a small table still needs at least half its columns to add up",
  );
  assert.deepEqual(
    sumRows(columns([14, 6, 2, 22], [71, 20, -3, 88], [19, 8, -1, 30]), 4),
    [],
    "a value outside the others' range still counts against",
  );
  assert.deepEqual(sumRows(columns([2, 1], [2, 1]), 2), [], "two rows cannot hold a total");
  assert.deepEqual(sumRows(columns([1, 0, 0, 0, 1], [9, 7, 4, 2, 1]), 5), [], "one column adding up by chance");
  assert.deepEqual(sumRows(columns([5, 3, 2, 1, 11], [2, 1, 1, 0, 1]), 5), [], "one column of two is not enough");
  assert.deepEqual(sumRows(columns([0, 0, 0, 0, 0], [0, 0, 0, 0, 0]), 5), [], "zeros prove nothing");
});

test("a row labeled Total needs only one column to add up", () => {
  const columns = (...cols: (number | null)[][]) => cols.map((values) => ({ values }) as unknown as NumericProfile);
  const labeled = (...labels: string[]) => labels.map((l) => [l, ""]);
  // A worked bill: three line items and their total in one cost column.
  assert.deepEqual(sumRows(columns([0.2, 0.3, 0.08, 0.58]), 4, labeled("Input", "Output", "Runtime", "Total")), [3]);
  assert.deepEqual(sumRows(columns([9, 4, 2, 15]), 4, labeled("A", "B", "C", "Grand total")), [3], "a grand total");
  assert.deepEqual(sumRows(columns([9, 4, 2, 15]), 4, labeled("A", "B", "C", "D")), [], "no label, one column");
  assert.deepEqual(
    sumRows(columns([9, 4, 2, 20]), 4, labeled("A", "B", "C", "Total")),
    [],
    "a label without the sum is not enough",
  );
  assert.deepEqual(
    sumRows(columns([9, 4, 2, 15], [3, 3, 3, 3]), 4, labeled("A", "B", "C", "Total")),
    [],
    "every column that counts must add up",
  );
  assert.deepEqual(
    sumRows(columns([9, 4, 2, 15]), 4, labeled("A", "B", "C", "Totally Spies")),
    [],
    "a word that starts with total is not a total",
  );
});

test("a Total row in the middle of a table adds up the rows above it", () => {
  const columns = (...cols: (number | null)[][]) => cols.map((values) => ({ values }) as unknown as NumericProfile);
  const labeled = (...labels: string[]) => labels.map((l) => [l, ""]);
  // A monthly count read by rows: three months, their Total, then a share row and a change row.
  const months = labeled("Jan", "Feb", "Mar", "Total", "% Share", "MoM");
  assert.deepEqual(sumRows(columns([2, 1, 3, 6, 40, 0], [0, 1, 1, 2, 13.3, -100]), 6, months), [3]);
  assert.deepEqual(
    sumRows(columns([2, 1, 3, 6, 40, 0], [0, 1, 1, 3, 13.3, -100]), 6, months),
    [],
    "every column that counts must add up",
  );
  assert.deepEqual(
    sumRows(
      columns([2, 1, 3, 6, 40, 0], [0, 1, 1, 2, 13.3, -100]),
      6,
      labeled("Jan", "Feb", "Mar", "Apr", "May", "Jun"),
    ),
    [],
    "a middle row that adds up needs the label too",
  );
  assert.deepEqual(
    sumRows(columns([9, 19, 29, 49, 99]), 5, labeled("Starter", "Plus", "Total Care", "Team", "Business")),
    [],
    "a plan named Total Care is not a total",
  );
  assert.deepEqual(
    sumRows(columns([0, 0, 0, 0, 5], [0, 0, 0, 0, 2]), 5, labeled("A", "B", "Total", "C", "D")),
    [],
    "zeros above prove nothing",
  );
});

test("a total found by code is left out of the domain even when the model calls it an entry", async () => {
  const box = pricing(
    "t0",
    ["Tackles", "Solo"],
    [
      ["9", "5"],
      ["7", "4"],
      ["4", "2"],
      ["3", "1"],
      ["1", "1"],
      ["24", "13"],
    ],
  );
  const model = scripted((id) => {
    if (id.endsWith(".role")) return choice({ measure: 0.95, identifier: 0.05 });
    if (id.endsWith(".polarity")) return choice({ higher_is_better: 0.9, neutral: 0.05, lower_is_better: 0.05 });
    return { type: "noul", noul: 0 };
  });
  const t = (await judgePage(model, { ...page, tables: [box] })).tables[0]!;
  assert.deepEqual(t.aggregateRows, [5]);
  const tackles = t.encodings.find((e) => e.header === "Tackles");
  assert.ok(tackles?.kind === "quantitative");
  assert.deepEqual(tackles.domain, [1, 9]);
});

test("the polarity question says when a column is a temperature", async () => {
  const asked: string[] = [];
  const model = scripted((id, req) => {
    if (id.endsWith(".polarity")) asked.push(String(req.questions[id]!.instructions));
    if (id.endsWith(".role")) return choice({ measure: 0.95, identifier: 0.05 });
    return { type: "noul", noul: 0 };
  });
  await judgePage(model, {
    title: "Forecast",
    tables: [
      {
        id: "t0",
        title: "Forecast",
        headers: ["Day", "Feels like", "Wind", "Wind dir"],
        rows: [
          ["Mon", "12 °C", "13 km/h", "250°"],
          ["Tue", "-5 °C", "21 km/h", "280°"],
          ["Wed", "3 °C", "8 km/h", "10°"],
          ["Thu", "7 °C", "17 km/h", "170°"],
        ],
      },
    ],
  });
  const note = (header: string) => asked.find((q) => q.includes(`("${header}")`))?.includes("is a temperature");
  assert.equal(note("Feels like"), true);
  assert.equal(note("Wind"), false);
  assert.equal(note("Wind dir"), false);
});
