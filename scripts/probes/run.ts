/**
 * Runs the question-design probes against the live model and writes the
 * results to docs/probes/<date>.md. Not part of `npm run check` or CI,
 * because every run calls Jev and needs TYPESAFE_API_KEY.
 *
 *   npm run probes                         # both column sources, 20 non-ordinal corpus columns
 *   npm run probes -- --source original    # only the October 2026 hand-picked columns
 *   npm run probes -- --source corpus --others 40
 *   npm run probes -- --dry-run            # counts the requests, calls nothing, writes nothing
 *
 * Answers are cached in artifacts/probes/<date>/, so a rerun on the same day
 * replays them instead of paying again. Nothing is written to
 * fixtures/recordings/.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { hashJson, jev, type Answer, type DecisionModel } from "../../src/decide/model.ts";
import { fileCache } from "../lib/cache.ts";
import { corpusColumns, fromCases, ORIGINAL_CONTEXT, ORIGINAL_ORDINAL, ORIGINAL_VARIANTS, sample } from "./columns.ts";
import { contextProbe } from "./context.ts";
import { ordinalProbe } from "./ordinal.ts";
import { renderSection, type Section } from "./report.ts";
import { variantsProbe } from "./variants.ts";

const { values: args } = parseArgs({
  options: {
    source: { type: "string", default: "both" },
    others: { type: "string", default: "20" },
    only: { type: "string" },
    date: { type: "string", default: new Date().toISOString().slice(0, 10) },
    "dry-run": { type: "boolean", default: false },
  },
});
const sources = args.source === "both" ? ["original", "corpus"] : [args.source];
if (!sources.every((s) => s === "original" || s === "corpus")) throw new Error(`unknown --source ${args.source}`);
const probes = args.only === undefined ? ["ordinal", "context", "variants"] : [args.only];
const key = process.env["TYPESAFE_API_KEY"];
if (!args["dry-run"] && (key === undefined || key === "")) throw new Error("TYPESAFE_API_KEY is not set");

/** Price per million input tokens for Jev, as docs/decisions.md states it. */
const PRICE_PER_M = 0.042;

/** Requests that reached the model in this invocation. The rest were replayed from the day's cache. */
let live = 0;
let asked = 0;
/** Input tokens per distinct request body. A body asked twice is paid for once. */
const tokens = new Map<string, number>();
const versions = new Set<string>();

/** Answers every question with even odds. Used by --dry-run. */
const stub: DecisionModel = {
  name: "stub",
  evaluate: async ({ questions }) => ({
    model: "stub",
    usage: { input_tokens: 0 },
    answers: Object.fromEntries(
      Object.entries(questions).map(([id, q]): [string, Answer] => {
        if (q.type === "noul") return [id, { type: "noul", noul: 0.5 }];
        const keys = q.type === "choice" ? Object.keys(q.criteria) : q.criteria.map((_, i) => String(i));
        const p = Object.fromEntries(keys.map((k) => [k, 1 / keys.length]));
        return [id, { type: "choice", choice: keys[0]!, probabilities: p, confidence: 1 / keys.length }];
      }),
    ),
  }),
};

const cache = fileCache(`artifacts/probes/${args.date}`);
const provider = args["dry-run"]
  ? stub
  : jev(key!, {
      cache: {
        get: cache.get,
        set: async (k, v) => {
          live++;
          await cache.set(k, v);
        },
      },
    });
const model: DecisionModel = {
  name: provider.name,
  evaluate: async (request, signal) => {
    asked++;
    const r = await provider.evaluate(request, signal);
    versions.add(r.model);
    tokens.set(await hashJson(request), r.usage.input_tokens);
    return r;
  },
};

const corpus = await corpusColumns();
const picked = sample(corpus, Number(args.others));
const columnsFor = async (source: string, probe: string) =>
  source === "corpus"
    ? picked
    : probe === "ordinal"
      ? ORIGINAL_ORDINAL
      : fromCases(probe === "context" ? ORIGINAL_CONTEXT : ORIGINAL_VARIANTS);
const run = { ordinal: ordinalProbe, context: contextProbe, variants: variantsProbe } as const;

const sections: string[] = [];
for (const source of sources) {
  for (const probe of probes) {
    if (!(probe in run)) throw new Error(`unknown probe ${probe}`);
    const before = asked;
    const section: Section = await run[probe as keyof typeof run](model, await columnsFor(source, probe));
    console.log(`${source} ${probe}: ${asked - before} requests`);
    sections.push(renderSection(section, source === "corpus" ? "current corpus" : "October 2026 columns"));
  }
}

const total = [...tokens.values()].reduce((a, b) => a + b, 0);
const ordinals = corpus.filter((c) => c.ordinal).length;
const doc = `# Probe results, ${args.date}

Written by \`npm run probes\`. Model ${[...versions].join(", ")}. The corpus has
${corpus.length} label columns with a hand label, ${ordinals} of them ordinal; the corpus runs use all
${ordinals} ordinal columns and ${picked.length - ordinals} of the others, picked by a hash of their id.
A cold run asks ${asked} requests, ${tokens.size} of them distinct, and pays for
${total.toLocaleString("en-US")} input tokens, about $${((total / 1e6) * PRICE_PER_M).toFixed(2)}.

The "cited last time" column is what docs/decisions.md said after the first
run, in October 2026 on jev-1.13.0, against the hand-picked columns. Designs
marked "reconstructed" were rewritten from that description, because their
October wording was never committed.

${sections.join("\n")}`;

if (args["dry-run"]) {
  console.log(`dry run: ${asked} requests, ${tokens.size} distinct`);
} else {
  await mkdir("docs/probes", { recursive: true });
  await writeFile(`docs/probes/${args.date}.md`, doc);
  console.log(`wrote docs/probes/${args.date}.md: ${live} sent, ${asked - live} replayed, ${total} input tokens`);
}
