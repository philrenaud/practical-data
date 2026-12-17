/**
 * Writes fixtures/model-comparison.json, the table behind /tests/models.
 *
 *   node scripts/eval.ts --provider openrouter --model google/gemini-decision-1
 *   node scripts/compare-models.ts
 *
 * It scores every artifacts/eval-*.json that scripts/eval.ts wrote, on the
 * same pages and with the same scoring as the eval. The recordings of models
 * other than Jev are not committed, so CI cannot rebuild the comparison. The
 * JSON file is committed in their place.
 *
 * It then has Jev judge the page's two tables, so that the site can shade
 * them, and stores the judgment in the same file. That step calls Jev, and
 * needs TYPESAFE_API_KEY, only when the tables' text has changed.
 */
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import type { PageJudgment, PageSnapshot } from "../src/core/types.ts";
import { judgePage } from "../src/decide/judge.ts";
import { DecisionError } from "../src/decide/model.ts";
import { recordedJev } from "./lib/cache.ts";
import {
  byFewestMisses,
  checkCount,
  directionsTable,
  checksTable,
  scoreRun,
  type Comparison,
  type DisplayTable,
  type JudgedTable,
  type ModelRow,
  type Route,
} from "./lib/compare.ts";
import { describeEncoding, type PageExpect } from "./lib/score.ts";

interface ModelInfo {
  readonly name: string;
  readonly vendor: string;
  readonly via: Route;
  /** US dollars per million input tokens, or null when no price is published. */
  readonly pricePerMTok: number | null;
  readonly isDefault?: true;
}

/**
 * Facts about each model that the artifacts do not hold, by artifact label
 * (the file name between "eval-" and ".json").
 *
 * The Jev and Clef prices are the ones in docs/decisions.md. The OpenRouter
 * prices are the `pricing.prompt` values of
 * https://openrouter.ai/api/v1/models?output_modalities=decisions, read on
 * 2026-12-14, for Jev 1.16 and Drex Max on 2026-12-16, and for the models
 * added after them on 2026-12-17. Clef 2 has no price here: docs/decisions.md
 * has none for it, and OpenRouter's price for it is not the Workers AI price.
 */
const MODELS: Readonly<Record<string, ModelInfo>> = {
  jev: { name: "Jev", vendor: "TypeSafe", via: "typesafe", pricePerMTok: 0.042, isDefault: true },
  clef: { name: "Clef", vendor: "Cloudflare", via: "workers-ai", pricePerMTok: 0.24 },
  "clef-2": { name: "Clef 2", vendor: "Cloudflare", via: "workers-ai", pricePerMTok: null },
  "clef-flash": { name: "Clef Flash", vendor: "Cloudflare", via: "workers-ai", pricePerMTok: 0.038 },
  "openrouter-typesafe-jev-1.14": { name: "Jev 1.14", vendor: "TypeSafe", via: "openrouter", pricePerMTok: 0.042 },
  "openrouter-typesafe-jev-1.16": { name: "Jev 1.16", vendor: "TypeSafe", via: "openrouter", pricePerMTok: 0.021 },
  "openrouter-google-gemini-decision-1": {
    name: "Gemini Decision 1",
    vendor: "Google",
    via: "openrouter",
    pricePerMTok: 0.1,
  },
  "openrouter-perplexity-pplx-decider-v1.2": {
    name: "Decider V1.2",
    vendor: "Perplexity",
    via: "openrouter",
    pricePerMTok: 0.02,
  },
  "openrouter-perplexity-pplx-decider-v1.3-free": {
    name: "Decider V1.3 (free)",
    vendor: "Perplexity",
    via: "openrouter",
    pricePerMTok: 0,
  },
  "openrouter-microsoft-microsoft-decision-1.1": {
    name: "Microsoft-Decision-1.1",
    vendor: "Microsoft",
    via: "openrouter",
    pricePerMTok: 0.042,
  },
  "openrouter-openai-gpt-6-luna-decisions": {
    name: "GPT-6 Luna Decisions",
    vendor: "OpenAI",
    via: "openrouter",
    pricePerMTok: 0.1,
  },
  "openrouter-heygen-heygen-decision-1-turbo": {
    name: "HeyGen Decision 1 Turbo",
    vendor: "HeyGen",
    via: "openrouter",
    pricePerMTok: 0.09,
  },
  "openrouter-baseten-bison-1": { name: "Bison 1", vendor: "Baseten", via: "openrouter", pricePerMTok: 0.1 },
  "openrouter-nace-ai-drex-max": { name: "Drex Max", vendor: "Nace.AI", via: "openrouter", pricePerMTok: 0.06 },
  "openrouter-nace-ai-drex-max-v2": { name: "Drex Max v2", vendor: "Nace.AI", via: "openrouter", pricePerMTok: 0.06 },
  "openrouter-google-gemini-decision-2": {
    name: "Gemini Decision 2",
    vendor: "Google",
    via: "openrouter",
    pricePerMTok: 0.1,
  },
  "openrouter-liquid-d1.3-ultra": { name: "d1.3-ultra", vendor: "LiquidAI", via: "openrouter", pricePerMTok: 0.042 },
  "openrouter-liquid-d1.3": { name: "d1.3", vendor: "LiquidAI", via: "openrouter", pricePerMTok: 0.02 },
  "openrouter-perplexity-guardian-1-decider": {
    name: "Guardian 1 Decider",
    vendor: "Perplexity",
    via: "openrouter",
    pricePerMTok: 0.02,
  },
  "openrouter-baseten-groundhog-1": { name: "Groundhog 1", vendor: "Baseten", via: "openrouter", pricePerMTok: 0.035 },
  "openrouter-nvidia-nemotron-3.5-decision-8b": {
    name: "Nemotron 3.5 Decision 8B",
    vendor: "NVIDIA",
    via: "openrouter",
    pricePerMTok: 0.042,
  },
};

/**
 * Models whose eval did not finish, with the reason. A model leaves this list
 * when its artifact exists. The list is printed and is not written to the
 * fixture, because the reasons are notes for whoever runs the script.
 */
const FAILED: readonly {
  readonly label: string;
  readonly id: string;
  readonly name: string;
  readonly reason: string;
}[] = [
  {
    label: "openrouter-liquid-d1.2-ultra",
    id: "liquid/d1.2-ultra",
    name: "d1.2-ultra",
    reason: "OpenRouter no longer serves it, so it couldn't be rerun on the pages added since.",
  },
  {
    label: "openrouter-morph-prism",
    id: "morph/prism",
    name: "Prism",
    reason: "It only answers whether a text was written by an AI model, and turns down every other question.",
  },
  {
    label: "openrouter-levanto-sage2",
    id: "levanto/sage2",
    name: "Sage 2",
    reason: "It refused the direction questions.",
  },
];

// The pages of scripts/eval.ts that every run has. Runs made before a page
// joined the corpus lack it, and a model is only compared on pages all the
// others faced too.
const expectations = JSON.parse(await readFile("fixtures/expectations.json", "utf8")) as Record<string, PageExpect>;
const corpus = (await readdir("fixtures/snapshots"))
  .map((f) => f.replace(/\.json$/, ""))
  .filter((s) => !s.startsWith("$") && s in expectations);

const files = (await readdir("artifacts")).filter((f) => /^eval-.+\.json$/.test(f)).sort();
const runs: { label: string; info: ModelInfo; run: Record<string, PageJudgment>; mtimeMs: number }[] = [];
for (const file of files) {
  const label = file.slice("eval-".length, -".json".length);
  const info = MODELS[label];
  if (info === undefined) {
    console.warn(`artifacts/${file}: skipped, because MODELS has no entry for "${label}"`);
    continue;
  }
  const run = JSON.parse(await readFile(`artifacts/${file}`, "utf8")) as Record<string, PageJudgment>;
  runs.push({ label, info, run, mtimeMs: (await stat(`artifacts/${file}`)).mtimeMs });
}
const slugs = corpus.filter((s) => runs.every(({ run }) => s in run));
const left = corpus.filter((s) => !slugs.includes(s));
if (left.length > 0)
  console.warn(`Not every run has ${left.join(", ")}. Comparing on the ${slugs.length} pages they all have.`);

const models: ModelRow[] = [];
let newest = 0;
for (const { info, run, mtimeMs } of runs) {
  const score = scoreRun(run, expectations, slugs);
  if (score === null) continue;
  newest = Math.max(newest, mtimeMs);
  models.push({
    id: run[slugs[0]!]!.model,
    name: info.name,
    vendor: info.vendor,
    via: info.via,
    pricePerMTok: info.pricePerMTok,
    isDefault: info.isDefault === true,
    ...score,
  });
}
if (models.length === 0) throw new Error("No complete artifacts/eval-*.json to compare. Run scripts/eval.ts first.");
models.sort((a, b) => byFewestMisses(a, b) || a.name.localeCompare(b.name));

// ── Shading ─────────────────────────────────────────────────────────────────

/**
 * Judges the page's tables as the extension would judge them on the page, so
 * that the site can shade them. Answers replay from fixtures/recordings/. New
 * table text has no recording and needs TYPESAFE_API_KEY.
 */
const judgeTables = async (tables: readonly DisplayTable[]): Promise<JudgedTable[]> => {
  const page: PageSnapshot = {
    url: "https://practicaldata.dev/tests/models",
    title: "Comparing models · Tests · Practical Data",
    lang: "en",
    tables,
  };
  const realFetch = globalThis.fetch;
  let unrecorded = 0;
  if ((process.env["TYPESAFE_API_KEY"] ?? "") === "") {
    // The model client does not retry a 401, so a request with no recording fails at once.
    globalThis.fetch = async () => {
      unrecorded++;
      return new Response("no key and no recording for this request", { status: 401 });
    };
  }
  let judgment: PageJudgment | null = null;
  let failure: DecisionError | null = null;
  try {
    judgment = await judgePage(recordedJev(), page);
  } catch (e) {
    if (!(e instanceof DecisionError)) throw e;
    failure = e;
  } finally {
    globalThis.fetch = realFetch;
  }
  if (unrecorded > 0)
    throw new Error(
      "The tables' text changed, so the page needs a new judgment to shade them. Set TYPESAFE_API_KEY and run again.",
    );
  if (failure !== null) throw failure;
  const failed = judgment!.failed.map((f) => `${f.id} (${f.reason})`);
  if (failed.length > 0) throw new Error(`The judge failed on ${failed.join(", ")}. Run again.`);
  return tables.map((t) => {
    const j = judgment!.tables.find((x) => x.id === t.id);
    if (j === undefined) throw new Error(`The judgment has no table "${t.id}".`);
    return { ...t, judgment: j };
  });
};

const tables = await judgeTables([checksTable(models), directionsTable(models)]);

const day = new Date(newest);
const pad = (n: number) => String(n).padStart(2, "0");
const comparison: Comparison = {
  // The local day of the newest artifact.
  generated: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
  // A run has fewer checks than the default's when it shades fewer labeled columns.
  corpus: { pages: slugs.length, checks: checkCount(models.find((m) => m.isDefault) ?? models[0]!) },
  models,
  tables,
};
await writeFile("fixtures/model-comparison.json", `${JSON.stringify(comparison, null, 1)}\n`);

const cell = (k: { ok: number; total: number }) => `${k.ok}/${k.total}`.padStart(9);
const heads = ["detect", "polarity", "log", "order", "totals", "shared", "rows"];
console.log(`${"".padEnd(36)}${heads.map((h) => h.padStart(9)).join("")}`);
for (const m of models) console.log(`${m.id.padEnd(36)}${Object.values(m.kinds).map(cell).join("")}`);
console.log("");
for (const t of tables) {
  for (const e of t.judgment.encodings)
    console.log(`${t.id.padEnd(12)}${e.header.padEnd(36)}${describeEncoding(e)}${e.group ? `  ⇄ ${e.group}` : ""}`);
  for (const s of t.judgment.skipped) console.log(`${t.id.padEnd(12)}${s.header.padEnd(36)}plain: ${s.reason}`);
}
const notRun = FAILED.filter((f) => !files.includes(`eval-${f.label}.json`));
console.log(`\nfixtures/model-comparison.json: ${models.length} models`);
for (const f of notRun) console.log(`not run: ${f.name}. ${f.reason}`);
