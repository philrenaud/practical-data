/**
 * Writes fixtures/model-comparison.json, the table behind /tests/models.
 *
 *   node scripts/eval.ts --provider openrouter --model google/gemini-decision-1
 *   node scripts/compare-models.ts
 *
 * It scores every artifacts/eval-*.json that scripts/eval.ts wrote, on the
 * same pages and with the same scoring as the eval. It calls no model. The
 * recordings of models other than Jev are not committed, so CI cannot rebuild
 * the comparison. The JSON file is committed in their place.
 */
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import type { PageJudgment } from "../src/core/types.ts";
import { byFewestMisses, checkCount, scoreRun, type Comparison, type ModelRow, type Route } from "./lib/compare.ts";
import type { PageExpect } from "./lib/score.ts";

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
 * 2026-12-14. That list has no entry for liquid/d1.2-ultra, so its price is
 * null. Clef 2 has no price here: docs/decisions.md has none for it, and
 * OpenRouter's price for it is not the Workers AI price.
 */
const MODELS: Readonly<Record<string, ModelInfo>> = {
  jev: { name: "Jev", vendor: "TypeSafe", via: "typesafe", pricePerMTok: 0.042, isDefault: true },
  clef: { name: "Clef", vendor: "Cloudflare", via: "workers-ai", pricePerMTok: 0.24 },
  "clef-2": { name: "Clef 2", vendor: "Cloudflare", via: "workers-ai", pricePerMTok: null },
  "clef-flash": { name: "Clef Flash", vendor: "Cloudflare", via: "workers-ai", pricePerMTok: 0.038 },
  "openrouter-typesafe-jev-1.14": { name: "Jev 1.14", vendor: "TypeSafe", via: "openrouter", pricePerMTok: 0.042 },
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
  "openrouter-liquid-d1.2-ultra": { name: "d1.2-ultra", vendor: "LiquidAI", via: "openrouter", pricePerMTok: null },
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
};

/**
 * Models whose eval did not finish, with the reason. A model leaves this list
 * when its artifact exists.
 */
const FAILED: readonly {
  readonly label: string;
  readonly id: string;
  readonly name: string;
  readonly reason: string;
}[] = [
  {
    label: "clef-flash",
    id: "clef-flash",
    name: "Clef Flash",
    reason: "Workers AI's free daily allocation ran out before its run finished.",
  },
  {
    label: "openrouter-nace-ai-drex-max",
    id: "nace-ai/drex-max",
    name: "Nace.AI Drex Max",
    reason: "It takes at most 16 questions per request, and the OpenRouter provider sends up to 64.",
  },
];

// The same pages as scripts/eval.ts.
const expectations = JSON.parse(await readFile("fixtures/expectations.json", "utf8")) as Record<string, PageExpect>;
const slugs = (await readdir("fixtures/snapshots"))
  .map((f) => f.replace(/\.json$/, ""))
  .filter((s) => !s.startsWith("$") && s in expectations);

const files = (await readdir("artifacts")).filter((f) => /^eval-.+\.json$/.test(f)).sort();
const models: ModelRow[] = [];
let newest = 0;
for (const file of files) {
  const label = file.slice("eval-".length, -".json".length);
  const info = MODELS[label];
  if (info === undefined) {
    console.warn(`artifacts/${file}: skipped, because MODELS has no entry for "${label}"`);
    continue;
  }
  const run = JSON.parse(await readFile(`artifacts/${file}`, "utf8")) as Record<string, PageJudgment>;
  const score = scoreRun(run, expectations, slugs);
  if (score === null) {
    console.warn(`artifacts/${file}: skipped, because it lacks some pages. Rerun the eval without --only.`);
    continue;
  }
  newest = Math.max(newest, (await stat(`artifacts/${file}`)).mtimeMs);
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

const day = new Date(newest);
const pad = (n: number) => String(n).padStart(2, "0");
const comparison: Comparison = {
  // The local day of the newest artifact.
  generated: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
  // A run has fewer checks than the default's when it shades fewer labeled columns.
  corpus: { pages: slugs.length, checks: checkCount(models.find((m) => m.isDefault) ?? models[0]!) },
  models,
  failed: FAILED.filter((f) => !files.includes(`eval-${f.label}.json`)).map(({ id, name, reason }) => ({
    id,
    name,
    reason,
  })),
};
await writeFile("fixtures/model-comparison.json", `${JSON.stringify(comparison, null, 1)}\n`);

const cell = (k: { ok: number; total: number }) => `${k.ok}/${k.total}`.padStart(9);
const heads = ["detect", "polarity", "log", "order", "totals", "shared", "rows"];
console.log(`${"".padEnd(36)}${heads.map((h) => h.padStart(9)).join("")}`);
for (const m of models) console.log(`${m.id.padEnd(36)}${Object.values(m.kinds).map(cell).join("")}`);
console.log(`\nfixtures/model-comparison.json: ${models.length} models, ${comparison.failed.length} not run`);
