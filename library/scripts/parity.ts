/**
 * Compares the library with the extension's code in ../src, which it started
 * as a copy of. The two have to agree until the extension uses the library
 * directly. Run it with `npm run parity`. It needs no network.
 *
 *  1. Extraction: both read the same tables from every page in fixtures/,
 *     in Chromium.
 *  2. Judging: both give the same judgment for every page in fixtures/.
 *  3. Color: both give the same fill for every palette, scheme and position.
 *     The extension computes colors with d3 and the library with src/color.
 *  4. Scales: for every column judged in step 2, both put each value at the
 *     same position, draw the same legend, and give it the same status and
 *     facts.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import type { Server } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { parseColor, toCss } from "../src/color/color.ts";
import { describeColumn } from "../src/color/legend.ts";
import { PALETTES, type PaletteId } from "../src/color/palettes.ts";
import { legendStops, positions, schemeTint } from "../src/color/scale.ts";
import { cellFill, isDark } from "../src/color/tint.ts";
import { judgePage } from "../src/judge/judge.ts";
import { jev, type AnswerCache, type DecisionResponse } from "../src/judge/model.ts";
import type { ColumnEncoding, Judgment, PageSnapshot, TableSnapshot } from "../src/types.ts";

const repo = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
const theirs = <T>(path: string): Promise<T> => import(pathToFileURL(`${repo}/${path}`).href) as Promise<T>;

// ── Extraction ──────────────────────────────────────────────────────────────

/** One source file and what it imports, as a script that sets `globalName` on the page. */
const bundle = async (entry: string, globalName: string): Promise<string> => {
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    globalName,
    target: "es2022",
    write: false,
    logLevel: "warning",
  });
  return outputFiles[0]!.text;
};
declare global {
  interface Window {
    readonly __practicalData: { readonly extractPage: () => PageSnapshot };
    readonly PracticalData: typeof import("../src/dom.ts");
  }
}
// The extension's probe sets `__practicalData` itself, as scripts/snapshot.ts loads it.
const [extensionExtractor, libraryExtractor] = await Promise.all([
  bundle(`${repo}/src/dom/probe.ts`, "__probe"),
  bundle("src/dom.ts", "PracticalData"),
]);
const { serve } = await theirs<{
  serve: (root: string) => Promise<{ url: string; server: Server }>;
}>("scripts/serve.ts");
const { url, server } = await serve(`${repo}/fixtures`);
const browser = await chromium.launch();
let read = 0;
let tables = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Pages render from the saved HTML alone.
  await context.route("**/*", (route) => (route.request().url().startsWith(url) ? route.continue() : route.abort()));
  for (const dir of ["live", "synthetic"]) {
    for (const file of (await readdir(`${repo}/fixtures/${dir}`)).filter((f) => f.endsWith(".html")).sort()) {
      const page = await context.newPage();
      await page.goto(`${url}/${dir}/${file}`, { waitUntil: "domcontentloaded" });
      for (const toggle of await page.locator("[data-e2e-expand]").all()) await toggle.click();
      await page.addScriptTag({ content: extensionExtractor });
      await page.addScriptTag({ content: libraryExtractor });
      const [expected, ours] = await page.evaluate(() => [
        window.__practicalData.extractPage().tables,
        window.PracticalData.snapshot("table"),
      ]);
      // The library names a table by its id attribute, and the extension by its place on the page.
      const shape = (ts: readonly TableSnapshot[]) => ts.map(({ headers, rows }) => ({ headers, rows }));
      assert.deepEqual(shape(ours), shape(expected), `${dir}/${file}: the tables are read differently`);
      read++;
      tables += ours.length;
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`✓ extraction: ${read} pages give the same headers and rows, ${tables} tables in all`);

// ── Judging ─────────────────────────────────────────────────────────────────

/** Fails every request that has no recording. A 401 is not retried. */
globalThis.fetch = async () => new Response("no recording for this request", { status: 401 });

const recordings: AnswerCache = {
  get: (key) =>
    readFile(`${repo}/fixtures/recordings/${key}.json`, "utf8").then(
      (text) => JSON.parse(text) as DecisionResponse,
      () => undefined,
    ),
  set: async () => undefined,
};

const NOW = Date.UTC(2026, 10, 18);
const extensionJudge = await theirs<{ judgePage: (...args: unknown[]) => Promise<object> }>("src/decide/judge.ts");
const extensionModel = await theirs<{ jev: (key: string, options: object) => unknown }>("src/decide/model.ts");

const slugs = (await readdir(`${repo}/fixtures/snapshots`))
  .filter((file) => file.endsWith(".json") && !file.startsWith("$"))
  .map((file) => file.replace(/\.json$/, ""));
/** The judgment, or the error's message when every table of the page failed. */
const outcome = (judging: Promise<object>): Promise<object> =>
  judging.then(
    (judgment) => judgment,
    (error: unknown) => ({ rejected: String(error) }),
  );

let judged = 0;
/** Every column judged from a recording, for the scale checks below. */
const encodings: ColumnEncoding[] = [];
for (const slug of slugs) {
  const page = JSON.parse(await readFile(`${repo}/fixtures/snapshots/${slug}.json`, "utf8")) as PageSnapshot;
  const ours = await outcome(judgePage(jev("", { cache: recordings }), page, { now: NOW }));
  if ("tables" in ours) for (const table of (ours as Judgment).tables) encodings.push(...table.encodings);
  const { url: _url, ...expected } = (await outcome(
    extensionJudge.judgePage(extensionModel.jev("", { cache: recordings }), page, { now: NOW }),
  )) as { url?: string };
  assert.deepEqual(ours, expected, `${slug}: the judgments differ`);
  if (!("rejected" in ours)) judged++;
}
console.log(`✓ judging: ${slugs.length} pages give the same result, ${judged} of them judged from recordings`);

// ── Color ───────────────────────────────────────────────────────────────────

interface ExtensionColor {
  readonly schemeColor: (
    e: ColumnEncoding,
    palette: string,
    t: number,
    dark: boolean,
  ) => { color: string; weight: number };
  readonly legendStops: (e: ColumnEncoding, palette: string, dark: boolean, mid: string) => string[];
  readonly positions: (e: ColumnEncoding) => (number | null)[];
}
interface ExtensionLegend {
  readonly describeColumn: (
    e: ColumnEncoding,
    palette: string,
    dark: boolean,
    context: { sharedWith: number; aggregates: readonly string[] },
  ) => { status: string; facts: string[] };
}
interface ExtensionTint {
  readonly cellFill: (
    color: string,
    weight: number,
    base: string,
    text: string,
  ) => { fill: string; text: string | null };
}
const extensionScale = await theirs<ExtensionColor>("src/core/scale.ts");
const extensionTint = await theirs<ExtensionTint>("src/core/tint.ts");

const evidence = {
  comparable: 1,
  polarity: { higher_is_better: 0, lower_is_better: 0, neutral: 0 },
  log: null,
  orderConfidence: null,
};
const number = (polarity: ColumnEncoding["polarity"], header = "Price", unit: string | null = "$"): ColumnEncoding => ({
  kind: "quantitative",
  col: 1,
  header,
  polarity,
  transform: "linear",
  unit,
  domain: [0, 30],
  values: [],
  group: null,
  evidence,
});
const columns: readonly ColumnEncoding[] = [
  number("higher_is_better"),
  number("lower_is_better"),
  number("neutral"),
  number("neutral", "High", "°C"),
  {
    kind: "ordinal",
    col: 1,
    header: "Tier",
    polarity: "neutral",
    order: ["a", "b"],
    labels: ["A", "B"],
    values: [],
    group: null,
    evidence,
  },
];
/** A page background and its text color. */
const pages = [
  ["#ffffff", "#222222"],
  ["#f6f3ee", "#0000ee"],
  ["#0f1115", "#e6e6e6"],
  ["#0f1115", "#9aa3b2"],
  ["#a188fc", "#202122"],
] as const;
const same = (css: string | null) => (css === null ? null : toCss(parseColor(css)));

let fills = 0;
for (const palette of Object.keys(PALETTES) as PaletteId[]) {
  for (const column of columns) {
    for (const [background, text] of pages) {
      const [page, pageText] = [parseColor(background), parseColor(text)];
      const dark = isDark(page);
      for (let i = 0; i <= 200; i++) {
        const t = i / 200;
        const ours = cellFill(schemeTint(column, palette, t, dark), page, pageText);
        const { color, weight } = extensionScale.schemeColor(column, palette, t, dark);
        const expected = extensionTint.cellFill(color, weight, toCss(page), toCss(pageText));
        const at = `${palette}, ${column.header} ${column.polarity}, on ${background}, t=${t}`;
        assert.equal(toCss(ours.background), same(expected.fill), `fill: ${at}`);
        assert.equal(ours.text === null ? null : toCss(ours.text), same(expected.text), `text: ${at}`);
        fills++;
      }
      const mid = dark ? "#3a3840" : "#e9e6df";
      assert.deepEqual(
        legendStops(column, palette, dark, parseColor(mid)).map(toCss),
        extensionScale.legendStops(column, palette, dark, mid).map(same),
        `legend: ${palette}, ${column.header}`,
      );
    }
  }
}
console.log(`✓ color: ${fills} fills and their legends, the same as d3`);

// ── Scales ──────────────────────────────────────────────────────────────────

const extensionLegend = await theirs<ExtensionLegend>("src/core/legend.ts");
let placed = 0;
for (const e of encodings) {
  const at = `${e.header} (${e.kind}, ${e.polarity})`;
  const ours = positions(e);
  const expected = extensionScale.positions(e);
  assert.equal(ours.length, expected.length, `positions: ${at}`);
  // d3 and plain arithmetic can differ in the last bits of a float.
  ours.forEach((t, row) =>
    assert.ok(
      t === expected[row] || (t !== null && Math.abs(t - expected[row]!) < 1e-9),
      `position: ${at}, row ${row}: ${t} and ${expected[row]}`,
    ),
  );
  placed += ours.length;
  for (const palette of Object.keys(PALETTES) as PaletteId[]) {
    for (const dark of [false, true]) {
      const mid = dark ? "#3a3840" : "#e9e6df";
      assert.deepEqual(
        legendStops(e, palette, dark, parseColor(mid)).map(toCss),
        extensionScale.legendStops(e, palette, dark, mid).map(same),
        `legend: ${palette}, ${dark ? "dark" : "light"}, ${at}`,
      );
    }
  }
  const context = { sharedWith: 1, aggregates: [] };
  const { status, facts } = describeColumn(e, "calm", context);
  const theirLegend = extensionLegend.describeColumn(e, "calm", false, context);
  assert.deepEqual({ status, facts }, { status: theirLegend.status, facts: theirLegend.facts }, `legend facts: ${at}`);
}
console.log(`✓ scales: ${encodings.length} judged columns place ${placed} values and draw their legends the same`);
