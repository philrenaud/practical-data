/**
 * Compares the library with the extension's code in ../src, which it started
 * as a copy of. The two have to agree until the extension uses the library
 * directly. Run it with `npm run parity`. It needs no network.
 *
 *  1. Judging: both give the same judgment for every page in fixtures/.
 *  2. Color: both give the same fill for every palette, scheme and position.
 *     The extension computes colors with d3 and the library with src/color.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseColor, toCss } from "../src/color/color.ts";
import { PALETTES, type PaletteId } from "../src/color/palettes.ts";
import { legendStops, schemeTint } from "../src/color/scale.ts";
import { cellFill, isDark } from "../src/color/tint.ts";
import { judgePage } from "../src/judge/judge.ts";
import { jev, type AnswerCache, type DecisionResponse } from "../src/judge/model.ts";
import type { ColumnEncoding, PageSnapshot } from "../src/types.ts";

const repo = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
const theirs = <T>(path: string): Promise<T> => import(pathToFileURL(`${repo}/${path}`).href) as Promise<T>;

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
for (const slug of slugs) {
  const page = JSON.parse(await readFile(`${repo}/fixtures/snapshots/${slug}.json`, "utf8")) as PageSnapshot;
  const ours = await outcome(judgePage(jev("", { cache: recordings }), page, undefined, undefined, NOW));
  const { url: _url, ...expected } = (await outcome(
    extensionJudge.judgePage(extensionModel.jev("", { cache: recordings }), page, undefined, undefined, NOW),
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
