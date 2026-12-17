/**
 * Loads dist/ as an unpacked extension in Chromium, opens every fixture page,
 * and checks what a user sees.
 *
 *   node scripts/e2e.ts                  # calls the decision API and records answers (needs TYPESAFE_API_KEY)
 *   node scripts/e2e.ts --offline        # answers API calls from fixtures/recordings
 *   node scripts/e2e.ts --record-missing # replays recordings and goes live only for unrecorded questions
 *   node scripts/e2e.ts --live      # also visits the real URLs in fixtures/live/sources.json
 *   node scripts/e2e.ts --headed
 *
 * On each page, it checks the following:
 *
 * - The pipeline finishes.
 * - Every encoded column paints all of its non-missing cells.
 * - Text on painted cells keeps a contrast ratio of at least 4.5:1.
 * - In a directional column, the best cell is greener than the worst.
 * - Legend headers carry the gradient underline.
 * - Painting changes no column width or header text color.
 * - A collapsed table is judged after it expands.
 * - Turning shading off restores the original markup exactly.
 * - A table marked `data-e2e-skip` (an app list) is not judged.
 *
 * Then it runs scenarios for the page lifecycle, the per-table controls and
 * their Why panel, and the popup. Screenshots go to artifacts/screens/.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chromium, type BrowserContext, type Page, type Route } from "playwright";
import { logKey } from "./lib/cache.ts";
import { PAGE_HOST, buildTestExtension, fixturePages, serve } from "./serve.ts";

const { values: args } = parseArgs({
  options: {
    offline: { type: "boolean", default: false },
    "record-missing": { type: "boolean", default: false },
    live: { type: "boolean", default: false },
    headed: { type: "boolean", default: false },
    only: { type: "string" },
  },
});

const apiKey = process.env["TYPESAFE_API_KEY"] ?? "";
if (!args.offline && apiKey === "") throw new Error("TYPESAFE_API_KEY is required unless --offline");

const { pagesUrl: base, url: loopback, server } = await serve("fixtures");
await mkdir("artifacts/screens", { recursive: true });

/**
 * The proxy for live API calls, when the environment sets one. Chromium ignores
 * HTTPS_PROXY, so `route.fetch()` would skip a proxy that a sandbox requires.
 * The fixture server stays direct.
 */
const proxy =
  process.env["HTTPS_PROXY"] === undefined || process.env["HTTPS_PROXY"] === ""
    ? undefined
    : { server: process.env["HTTPS_PROXY"], bypass: `127.0.0.1,localhost,${PAGE_HOST}` };

const extensionArgs = buildTestExtension();

/** Starts Chromium with dist-e2e/ loaded in a fresh profile. */
const launch = async (): Promise<BrowserContext> => {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: !args.headed,
    viewport: { width: 1360, height: 900 },
    args: extensionArgs,
    ...(proxy === undefined ? {} : { proxy }),
  });
  await context.route("**/*", routeRequest);
  return context;
};

/** Settings for every run: the Jev provider, so offline runs replay fixtures/recordings. */
const SETTINGS = {
  provider: "jev",
  typesafeApiKey: args.offline ? "offline" : apiKey,
  palette: "classic",
  disabledHosts: [],
};

// Fixture pages get no network access. Decision API calls go live or replay from recordings.
let replayMisses = 0;
/** Reports the extension POSTed to the stubbed /v1/flag, and the statuses the stub answers with (201 when empty). */
const flagPosts: string[] = [];
const flagStatuses: number[] = [];
const routeRequest = async (route: Route) => {
  const req = route.request();
  const url = req.url();
  if (url.startsWith(base) || url.startsWith(loopback) || url.startsWith("chrome-extension://"))
    return route.continue();
  if (url === "https://api.practicaldata.dev/v1/flag" && req.method() === "POST") {
    flagPosts.push(req.postData() ?? "");
    const status = flagStatuses.shift() ?? 201;
    return route.fulfill({
      status,
      contentType: "application/json",
      body: status === 201 ? '{"ok":true}' : '{"error":"flag_limit","message":"over"}',
    });
  }
  if (url.startsWith("https://api.typesafe.ai/")) {
    // Use the AnswerCache key, the SHA-256 of the exact JSON body.
    const key = createHash("sha256")
      .update(req.postData() ?? "")
      .digest("hex");
    await logKey(key);
    if (!args.offline) {
      // --record-missing keeps existing recordings as they are: a new fixture's
      // questions go live, everything already recorded replays.
      if (args["record-missing"]) {
        const cached = await readFile(`fixtures/recordings/${key}.json`, "utf8").catch(() => null);
        if (cached !== null) return route.fulfill({ status: 200, contentType: "application/json", body: cached });
      }
      // Record each live answer, so an offline run can replay every request that this run made.
      // A failed call reaches the extension as a network error, as it would in a browser.
      try {
        const response = await route.fetch();
        const body = await response.text();
        if (response.ok()) await writeFile(`fixtures/recordings/${key}.json`, body);
        return await route.fulfill({ response, body });
      } catch {
        return route.abort("failed").catch(() => undefined);
      }
    }
    const body = await readFile(`fixtures/recordings/${key}.json`, "utf8").catch(() => null);
    if (body === null) replayMisses++;
    return body === null
      ? route.fulfill({ status: 401, body: "no recording" })
      : route.fulfill({ status: 200, contentType: "application/json", body });
  }
  // Load live sites unmodified. Blocking their images triggers ad-block walls that lock scrolling.
  if (args.live) return route.continue();
  return route.abort();
};

const context = await launch();
const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
await worker.evaluate((settings) => chrome.storage.local.set({ settings }), SETTINGS);
// The worker opens the options page on first install. Close it.
for (const p of context.pages()) if (p.url().includes("options.html")) await p.close();

interface PageReport {
  status: string;
  /** The number of tables judged before scrolling. On long pages, lazy judging keeps it below `tables`. */
  initial: number;
  tables: number;
  columns: number;
  problems: string[];
}

/** Checks the painted state. Runs inside the page. */
const inspect = () => {
  // Resolve any CSS color, such as oklch() or color-mix(), to sRGB through a 1-pixel canvas, as the painter does.
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const toRgb = (css: string) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  };
  const lum = (css: string) => {
    const m = toRgb(css)
      .match(/[\d.]+/g)!
      .map(Number);
    const ch = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(m[0]!) + 0.7152 * ch(m[1]!) + 0.0722 * ch(m[2]!);
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
    return (x + 0.05) / (y + 0.05);
  };
  const greenness = (c: string) => {
    const m = toRgb(c)
      .match(/[\d.]+/g)!
      .map(Number);
    return m[1]! - m[0]!;
  };
  const problems: string[] = [];
  let columns = 0;
  const tables = [...document.querySelectorAll<HTMLTableElement>("table[data-pd-table]")];
  for (const table of tables) {
    const id = table.dataset["pdTable"];
    const encoded = (table.dataset["pdEncoded"] ?? "").split("|").filter(Boolean);
    for (const spec of encoded) {
      columns++;
      const [colText, kind] = spec.split(":") as [string, string];
      const col = Number(colText);
      const painted = [...table.querySelectorAll<HTMLTableCellElement>(`[data-pd-col="${col}"]`)];
      if (painted.length === 0) {
        problems.push(`${id} col ${col}: nothing painted`);
        continue;
      }
      for (const c of painted) {
        const cs = getComputedStyle(c);
        const ratio = contrast(cs.backgroundColor, cs.color);
        if (ratio < 4.5)
          problems.push(`${id} col ${col}: contrast ${ratio.toFixed(2)} on "${c.innerText.slice(0, 20)}"`);
      }
      if (kind === "higher_is_better" || kind === "lower_is_better") {
        const byT = painted.map((c) => [Number(c.dataset["pdT"]), c] as const).sort((a, b) => a[0] - b[0]);
        const worst = byT[0]![1];
        const best = byT.at(-1)![1];
        if (
          byT.at(-1)![0] - byT[0]![0] > 0.5 &&
          greenness(getComputedStyle(best).backgroundColor) <= greenness(getComputedStyle(worst).backgroundColor)
        ) {
          problems.push(`${id} col ${col}: best cell is not greener than worst`);
        }
      }
    }
    const legends = table.querySelectorAll<HTMLElement>("[data-pd-legend]");
    if (legends.length === 0 && encoded.length > 0) problems.push(`${id}: no header carries a legend`);
    for (const h of legends) {
      if (!getComputedStyle(h).backgroundImage.includes("gradient"))
        problems.push(`${id}: header "${h.innerText.slice(0, 20)}" has no underline`);
    }
  }
  // Fixture tables marked data-e2e-skip are app lists, which the extractor must skip.
  for (const t of document.querySelectorAll<HTMLTableElement>("table[data-e2e-skip]")) {
    if (t.hasAttribute("data-pd-table")) problems.push(`#${t.id}: an app list was judged`);
  }
  return {
    tables: tables.length,
    columns,
    problems,
    encoded: tables.map((t) => `${t.dataset["pdTable"]}=${t.dataset["pdEncoded"]}`),
  };
};

/** Waits for a settled status. It waits past "idle", which means that the page has tables but none near the viewport yet. */
const waitForStatus = async (page: Page) => {
  await page
    .waitForFunction(
      () => !["working", "idle", undefined].includes(document.documentElement.dataset["pdStatus"]),
      undefined,
      { timeout: 8_000, polling: 100 },
    )
    .catch(() => undefined);
  return (await page.evaluate(() => document.documentElement.dataset["pdStatus"])) ?? "missing";
};

/** Returns the outerHTML of every table, to prove that turning shading off restores the markup exactly. */
const markup = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("table")].map((t, i) => `<!--table ${i}-->${t.outerHTML}`).join("\n"),
  );

/** Long pages where some tables start well below the fold. */
const LAZY_PAGES = ["bbref-aaron-judge", "wiki-mtg-sets"];

const run = async (name: string, url: string, live: boolean): Promise<PageReport> => {
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  // Saved Baseball-Reference pages hide #content until the site's script runs. Offline, that script never runs.
  if (!live && name.startsWith("bbref-"))
    await page.addStyleTag({ content: "#content { display: block !important; }" });
  // Capture the untouched markup as early as possible for the restore check.
  const before = await markup(page);
  let status = await waitForStatus(page);
  let toggles: Awaited<ReturnType<ReturnType<Page["locator"]>["all"]>> = [];
  const initial = await page.evaluate(() => document.querySelectorAll("table[data-pd-table]").length);
  if (status === "done" || status === "idle") {
    // Scroll through the page as a user would, so that lazily judged tables get painted.
    // Wait for load first, because some sites, such as Baseball-Reference, reset the scroll position on load.
    await page.waitForLoadState("load", { timeout: 15_000 }).catch(() => undefined);
    await page.mouse.move(400, 400);
    for (let i = 0; i < 200; i++) {
      await page.mouse.wheel(0, 700);
      await page.waitForTimeout(120);
      const atEnd = await page.evaluate(() => scrollY + innerHeight >= document.documentElement.scrollHeight - 2);
      if (atEnd) break;
    }
    await page.waitForTimeout(800);
    // Expand collapsed tables as a user would. Each one must be judged after it expands.
    toggles = await page.locator("[data-e2e-expand]").all();
    for (const toggle of toggles) {
      await toggle.scrollIntoViewIfNeeded();
      await toggle.click();
    }
    if (toggles.length > 0) await page.waitForTimeout(1500);
    status = await waitForStatus(page);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  const report: PageReport = { status, initial, tables: 0, columns: 0, problems: [] };
  // The extension must not touch a page that opts out. The demo site opts out because it paints itself.
  const optedOut = await page.evaluate(
    () => document.querySelector('meta[name="practical-data"][content="off"]') !== null,
  );
  if (optedOut) {
    if (status !== "off") report.problems.push(`opted-out page has status ${status}`);
    if ((await page.evaluate(() => document.querySelectorAll("[data-pd-t], [data-pd-table]").length)) > 0) {
      report.problems.push("opted-out page was painted");
    }
    await page.close();
    return report;
  }
  if (status === "done") {
    // Wait for background transitions, and any repaint by the page's own scripts, to finish.
    await page
      .waitForFunction(() => document.getAnimations().length === 0, undefined, { polling: 100, timeout: 10_000 })
      .catch(() => undefined);
    Object.assign(report, await page.evaluate(inspect));
    const unpaintedExpanded = await page.evaluate(
      () =>
        [...document.querySelectorAll("[data-e2e-expand]")].filter(
          (t) => t.closest("table")?.querySelector("[data-pd-t]:not([data-pd-t=''])") == null,
        ).length,
    );
    if (unpaintedExpanded > 0) report.problems.push(`${unpaintedExpanded} expanded table(s) never got painted`);
    const first = page.locator("table[data-pd-table]").first();
    await first.scrollIntoViewIfNeeded().catch(() => undefined);
    // Playwright hides the caret with an inline style on each input and leaves style="", which the restore check would catch.
    await page.screenshot({ path: `artifacts/screens/${name}.png`, caret: "initial" });
    // Toggle off through the same message the toolbar button sends.
    const thWidths = () =>
      page.evaluate(() => [...document.querySelectorAll("th")].map((h) => h.getBoundingClientRect().width));
    const paintedWidths = await thWidths();
    // Painting must not change a header's text color. Some pages color text by the style attribute itself.
    const thColors = () =>
      page.evaluate(() => [...document.querySelectorAll("th")].map((h) => getComputedStyle(h).color));
    const paintedColors = await thColors();
    // Without the "tabs" permission, the worker cannot match tabs by URL. Only this page is open, so send to every tab.
    await worker.evaluate(async () => {
      for (const tab of await chrome.tabs.query({})) {
        if (tab.id !== undefined)
          await chrome.tabs.sendMessage(tab.id, { type: "toggle", enabled: false }).catch(() => undefined);
      }
    });
    await page.waitForFunction(() => document.documentElement.dataset["pdStatus"] === "off", undefined, {
      polling: 100,
    });
    // Painting must not change layout. Each header must keep its width after the paint is removed.
    const plainWidths = await thWidths();
    const shifted = plainWidths.filter((w, i) => Math.abs(w - (paintedWidths[i] ?? w)) > 1).length;
    if (shifted > 0) report.problems.push(`painting changed the width of ${shifted} header cell(s)`);
    const recolored = (await thColors()).filter((c, i) => c !== (paintedColors[i] ?? c)).length;
    if (recolored > 0) report.problems.push(`painting changed the text color of ${recolored} header cell(s)`);
    const leftovers = await page.evaluate(
      () => document.querySelectorAll("[data-pd-styled], [data-pd-t], [data-pd-table], [data-pd-legend]").length,
    );
    if (leftovers > 0) report.problems.push(`toggle off left ${leftovers} painted elements behind`);
    // Exact markup equality holds only on saved pages, whose scripts do not rewrite tables,
    // and only if this test did not expand a table.
    const after = await markup(page);
    if (!live && toggles.length === 0 && after !== before) {
      let i = 0;
      while (i < after.length && after[i] === before[i]) i++;
      const which =
        before
          .slice(0, i)
          .match(/<!--table (\d+)-->/g)
          ?.at(-1) ?? "?";
      report.problems.push(
        `toggle off did not restore the original table markup (${which}): ${JSON.stringify(before.slice(Math.max(0, i - 30), i + 50))} became ${JSON.stringify(after.slice(Math.max(0, i - 30), i + 50))}`,
      );
    }
    if (LAZY_PAGES.includes(name) && initial >= report.tables) {
      report.problems.push(`expected lazy judging: ${initial} tables judged before scrolling, ${report.tables} after`);
    }
  } else if (status !== "none") {
    report.problems.push(`status ${status}`);
  }
  await page.close();
  return report;
};

const targets: { name: string; url: string; live: boolean }[] = [];
for (const { slug, path } of await fixturePages()) targets.push({ name: slug, url: `${base}/${path}`, live: false });
if (args.live) {
  const sources = JSON.parse(await readFile("fixtures/live/sources.json", "utf8")) as { slug: string; url: string }[];
  for (const s of sources) targets.push({ name: `live-${s.slug}`, url: s.url, live: true });
}

let failed = 0;
const results: Record<string, PageReport> = {};
const selected = targets.filter((t) => args.only === undefined || t.name.includes(args.only));
for (const t of selected) {
  const r = await run(t.name, t.url, t.live).catch((e: unknown) => ({
    status: "crash",
    initial: 0,
    tables: 0,
    columns: 0,
    problems: [String(e).split("\n")[0]!],
  }));
  results[t.name] = r;
  const ok = r.problems.length === 0 && (r.status === "done" || r.status === "none" || r.status === "off");
  if (!ok) failed++;
  console.log(
    `${ok ? "✓" : "✗"} ${t.name.padEnd(42)} ${r.status.padEnd(6)} ${String(r.initial).padStart(2)}→${String(r.tables).padEnd(2)} tables ${String(r.columns).padStart(3)} columns`,
  );
  for (const p of r.problems.slice(0, 8)) console.log(`    - ${p}`);
  if (r.problems.length > 8) console.log(`    … ${r.problems.length - 8} more`);
}
// ── Popup: turning a page or a site off ─────────────────────────────────────

const popupScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  // The toolbar button must open the popup. The steps below open the popup by URL.
  const popupPath = await worker.evaluate(() => chrome.action.getPopup({}));
  if (!popupPath.endsWith("/popup.html")) problems.push(`toolbar button opens "${popupPath}", not popup.html`);
  const target = await context.newPage();
  await target.goto(`${base}/synthetic/dark-theme.html`, { waitUntil: "domcontentloaded" });
  if ((await waitForStatus(target)) !== "done") return ["popup: target page never finished"];
  const tabId = await worker.evaluate(async () =>
    (await chrome.tabs.query({}))
      .map((t) => t.id)
      .filter((id) => id !== undefined)
      .at(-1),
  );
  const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html?tab=${tabId}`;
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 300, height: 260 });
  await popup.goto(popupUrl);
  await popup
    .waitForFunction(() => /shaded/.test(document.querySelector("#summary")?.textContent ?? ""), undefined, {
      timeout: 5000,
    })
    .catch(() => undefined);
  const summary = (await popup.textContent("#summary")) ?? "";
  if (!/\d+ columns? shaded in \d+ tables?/.test(summary)) problems.push(`popup summary reads "${summary}"`);
  await popup.screenshot({ path: "artifacts/screens/popup.png" });

  const painted = () => target.evaluate(() => document.querySelectorAll("[data-pd-t]:not([data-pd-t=''])").length);
  const status = () => target.evaluate(() => document.documentElement.dataset["pdStatus"]);

  // Turning this page off clears the shading now and after a reload.
  await popup.click("label:has(#page)");
  await target
    .waitForFunction(() => document.documentElement.dataset["pdStatus"] === "off", undefined, { timeout: 5000 })
    .catch(() => undefined);
  if ((await painted()) > 0) problems.push("popup: 'Color this page' off left cells painted");
  await target.reload({ waitUntil: "domcontentloaded" });
  await target.waitForTimeout(800);
  if ((await status()) !== "off") problems.push(`popup: paused page came back after reload (status ${await status()})`);
  // Turn the page back on.
  await popup.reload();
  await popup.click("label:has(#page)");
  if ((await waitForStatus(target)) !== "done" || (await painted()) === 0)
    problems.push("popup: turning the page back on didn't repaint");

  // Turning this site off persists across reloads. Then turn the site back on.
  await popup.reload();
  await popup.click("label:has(#site)");
  await target.reload({ waitUntil: "domcontentloaded" });
  await target.waitForTimeout(800);
  if ((await status()) !== "off") problems.push(`popup: site switch didn't persist (status ${await status()})`);
  await popup.reload();
  await popup.click("label:has(#site)");
  await popup.close();
  await target.close();
  return problems;
};

// ── Private hosts ───────────────────────────────────────────────────────────

/** A page on 127.0.0.1 is off until the user turns the site on, and sends nothing before that. */
const privateHostScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const target = await context.newPage();
  await target.goto(`${loopback}/synthetic/dark-theme.html`, { waitUntil: "domcontentloaded" });
  await target.waitForTimeout(1500);
  const status = () => target.evaluate(() => document.documentElement.dataset["pdStatus"]);
  const judged = await target.evaluate(() => document.querySelectorAll("[data-pd-t]:not([data-pd-t=''])").length > 0);
  if ((await status()) !== "off") problems.push(`private host: status ${await status()}, not off`);
  if (judged) problems.push("private host: cells painted before the site was turned on");

  const tabId = await worker.evaluate(async () =>
    (await chrome.tabs.query({}))
      .map((t) => t.id)
      .filter((id) => id !== undefined)
      .at(-1),
  );
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html?tab=${tabId}`);
  await popup.waitForTimeout(300);
  const summary = (await popup.textContent("#summary")) ?? "";
  if (!/private network/.test(summary)) problems.push(`private host: popup reads "${summary}"`);
  await popup.click("label:has(#site)");
  await target.reload({ waitUntil: "domcontentloaded" });
  if ((await waitForStatus(target)) !== "done") problems.push("private host: turning the site on didn't shade it");
  // Turn the site off again, so that the setting does not carry into other scenarios.
  await popup.reload();
  await popup.click("label:has(#site)");
  await popup.close();
  await target.close();
  return problems;
};

// ── Sorting by parsed values ────────────────────────────────────────────────

const sortScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/synthetic/sort-tools.html`, { waitUntil: "domcontentloaded" });
  const funding = page.locator("#funding table");
  await funding.scrollIntoViewIfNeeded();
  await page
    .waitForFunction(() => document.documentElement.dataset["pdStatus"] === "done", undefined, {
      timeout: 15_000,
      polling: 100,
    })
    .catch(() => undefined);
  const firstColumn = (section: string) =>
    page.evaluate(
      (s) => [...document.querySelectorAll(`${s} tbody tr td:first-child`)].map((td) => td.textContent ?? ""),
      section,
    );
  const original = await firstColumn("#funding");
  const hover = async (locator: ReturnType<typeof page.locator>) => {
    await page.mouse.move(0, 0);
    const box = (await locator.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.waitForTimeout(200);
  };
  const select = page.locator("[data-pd-controls] select");
  await hover(funding);
  if ((await select.count()) === 0) {
    problems.push("sort: the bar shows no sort control on the funding table");
    await page.close();
    return problems;
  }
  // "Raised" is column 1. Ascending puts the smallest round first; the totals row never moves.
  await select.selectOption("1:asc");
  await page.waitForTimeout(250);
  const asc = await firstColumn("#funding");
  if (asc.join("|") !== "Oakroute|Fernworks|Brightcap|Harrow Labs|Quellstack|Nimbus Systems|Total")
    problems.push(`sort: ascending by Raised got ${asc.join(", ")}`);
  const paintedCells = await page.evaluate(
    () => document.querySelector("#funding table")!.querySelectorAll("[data-pd-t]:not([data-pd-t=''])").length,
  );
  if (paintedCells === 0) problems.push("sort: shading did not move with the rows");
  await page.screenshot({ path: "artifacts/screens/sort.png" });
  await hover(funding);
  await select.selectOption("1:desc");
  await page.waitForTimeout(250);
  if ((await firstColumn("#funding"))[0] !== "Nimbus Systems")
    problems.push("sort: descending should put the largest round first");
  await hover(funding);
  await select.selectOption("");
  await page.waitForTimeout(250);
  const restored = await firstColumn("#funding");
  if (restored.join("|") !== original.join("|"))
    problems.push(`sort: page order should restore exactly, got ${restored.join(", ")}`);
  const status = await page.evaluate(() => document.documentElement.dataset["pdStatus"]);
  if (status !== "done") problems.push(`sort: sorting should not re-judge (status "${status}")`);

  // The transfers table sits next to a pager, so its sort says it orders one page.
  const transfers = page.locator("#transfers table");
  await transfers.scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  await hover(transfers);
  await select.selectOption("1:asc");
  await page.waitForTimeout(250);
  await hover(transfers);
  const note = await page
    .locator("[data-pd-controls]")
    .evaluate((host) => host.shadowRoot?.querySelector(".note")?.textContent ?? "");
  if (!note.includes("sorting this page only")) problems.push(`sort: the paginated table should warn, got "${note}"`);
  await page.close();
  return problems;
};

// ── Copying as CSV ──────────────────────────────────────────────────────────

const copyScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/synthetic/sort-tools.html`, { waitUntil: "domcontentloaded" });
  await page.bringToFront();
  // The http fixture origin has no async clipboard API, so the check pastes
  // into a textarea instead of reading the clipboard directly.
  const readClipboard = async (): Promise<string> => {
    await page.evaluate(() => {
      const area = document.createElement("textarea");
      area.id = "pd-e2e-paste";
      document.body.append(area);
      area.focus();
    });
    await page.keyboard.press("ControlOrMeta+V");
    return await page.evaluate(() => {
      const area = document.querySelector<HTMLTextAreaElement>("#pd-e2e-paste")!;
      const value = area.value;
      area.remove();
      return value;
    });
  };
  const funding = page.locator("#funding table");
  await funding.scrollIntoViewIfNeeded();
  await page
    .waitForFunction(() => document.documentElement.dataset["pdStatus"] === "done", undefined, {
      timeout: 15_000,
      polling: 100,
    })
    .catch(() => undefined);
  const hover = async (locator: ReturnType<typeof page.locator>) => {
    await page.mouse.move(0, 0);
    const box = (await locator.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.waitForTimeout(200);
  };
  const copyButton = page.locator('[data-pd-controls] button[aria-label="Copy as CSV"]');
  const flashNote = () =>
    page
      .locator("[data-pd-controls]")
      .evaluate((host) => host.shadowRoot?.querySelector(".note.flash")?.textContent ?? "");
  await hover(funding);
  if ((await copyButton.count()) === 0) {
    problems.push("copy: the bar shows no copy button on the funding table");
    await page.close();
    return problems;
  }
  await copyButton.click();
  await page.waitForTimeout(250);
  const csv = await readClipboard();
  // The cell "1,200" holds a comma, so CSV quotes it. The textarea paste
  // normalizes the CRLF line ends to LF; the unit test covers the CRLF.
  if (!csv.startsWith('Company,Raised,Employees\nNimbus Systems,$1.5B,"1,200"\n'))
    problems.push(`copy: CSV should quote the comma in 1,200, got "${csv.slice(0, 60)}"`);
  if ((await flashNote()) !== "Copied") problems.push("copy: the bar should flash Copied");
  // A copy after sorting takes the sorted order.
  const sortSelect = page.locator("[data-pd-controls] select");
  await hover(funding);
  await sortSelect.selectOption("1:asc");
  await page.waitForTimeout(250);
  await hover(funding);
  await copyButton.click();
  await page.waitForTimeout(250);
  const sorted = (await readClipboard()).split("\n");
  if (sorted[1]?.startsWith("Oakroute,") !== true)
    problems.push(`copy: the copy should take the sorted order, got "${sorted[1]}"`);
  await page.screenshot({ path: "artifacts/screens/copy.png" });
  // The transfers table sits next to a pager, so its copy says it takes one page.
  const transfers = page.locator("#transfers table");
  await transfers.scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  await hover(transfers);
  await copyButton.click();
  await page.waitForTimeout(250);
  const note = await flashNote();
  if (!note.includes("this page only")) problems.push(`copy: the paginated table should warn, got "${note}"`);
  await page.close();
  return problems;
};

// ── Isolating a table from the page's shared scales ─────────────────────────

const isolateScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/synthetic/edge-cases.html`, { waitUntil: "domcontentloaded" });
  const storeA = page.locator("#store-a");
  await storeA.scrollIntoViewIfNeeded();
  await page
    .waitForFunction(
      () => (document.querySelector("#store-a")?.getAttribute("data-pd-encoded") ?? "") !== "",
      undefined,
      { timeout: 15_000, polling: 100 },
    )
    .catch(() => undefined);
  const hover = async (locator: ReturnType<typeof page.locator>) => {
    await page.mouse.move(0, 0);
    const box = (await locator.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.waitForTimeout(200);
  };
  // Store A's Blender ($89) sits mid-scale on the shared [35, 249] domain and
  // at the end of the table's own [39, 89] domain, so its tint must change.
  const blender = page.locator("#store-a tbody tr:nth-child(3) td:nth-child(2)");
  const fill = () => blender.evaluate((td) => getComputedStyle(td).backgroundColor);
  const before = await fill();
  await hover(storeA);
  const chip = page.locator("[data-pd-controls] button", { hasText: "Isolate scales" });
  if ((await chip.count()) === 0) {
    problems.push("isolate: a shared-scale table should offer the chip");
    await page.close();
    return problems;
  }
  await chip.click();
  await page
    .waitForFunction(
      (prev) => {
        const td = document.querySelector("#store-a tbody tr:nth-child(3) td:nth-child(2)");
        return td !== null && getComputedStyle(td).backgroundColor !== prev;
      },
      before,
      { timeout: 10_000, polling: 100 },
    )
    .catch(() => undefined);
  const isolated = await fill();
  if (isolated === before) problems.push("isolate: the Blender cell should rescale to the table's own extent");
  await hover(storeA);
  const share = page.locator("[data-pd-controls] button", { hasText: "Share scales" });
  if ((await share.count()) === 0) problems.push("isolate: the chip should now offer to share again");
  await page.screenshot({ path: "artifacts/screens/isolate.png" });
  // The wine table shares with nothing, so its bar offers no chip.
  const wine = page.locator("#wine");
  await wine.scrollIntoViewIfNeeded();
  await hover(wine);
  if ((await page.locator("[data-pd-controls] button", { hasText: "scales" }).count()) > 0)
    problems.push("isolate: a table without shared scales should not offer the chip");
  await hover(storeA);
  await share.click();
  await page
    .waitForFunction(
      (want) => {
        const td = document.querySelector("#store-a tbody tr:nth-child(3) td:nth-child(2)");
        return td !== null && getComputedStyle(td).backgroundColor === want;
      },
      before,
      { timeout: 10_000, polling: 100 },
    )
    .catch(() => undefined);
  if ((await fill()) !== before) problems.push("isolate: sharing again should restore the shared tint");
  await page.close();
  return problems;
};

// ── The stat line on a column's card ────────────────────────────────────────

const statsScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/synthetic/edge-cases.html`, { waitUntil: "domcontentloaded" });
  const wine = page.locator("#wine");
  await wine.scrollIntoViewIfNeeded();
  await page
    .waitForFunction(() => (document.querySelector("#wine")?.getAttribute("data-pd-encoded") ?? "") !== "", undefined, {
      timeout: 15_000,
      polling: 100,
    })
    .catch(() => undefined);
  const statText = () =>
    page
      .locator("[data-pd-card]")
      .evaluate((h) =>
        h.shadowRoot?.querySelector(".card.open") == null
          ? null
          : (h.shadowRoot.querySelector(".stats")?.textContent ?? ""),
      )
      .catch(() => null);
  const hover = async (selector: string, wait = 300) => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    const box = (await page.locator(selector).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
    await page.waitForTimeout(wait);
  };
  const layout = () =>
    page.evaluate(() => {
      const r = document.querySelector("#wine")!.getBoundingClientRect();
      return `${r.x},${r.y},${r.width},${r.height},${document.documentElement.scrollHeight}`;
    });

  const before = await layout();
  // The prices are written "€9", so the line shows them that way; six rows, none blank.
  await hover("#wine thead th:nth-child(5)");
  const glass = await statText();
  if (glass !== "low€7median€12high€186 rows")
    problems.push(`stats: Glass should read low €7 · median €12 · high €18 · 6 rows, got ${glass}`);
  if ((await layout()) !== before) problems.push("stats: opening a card moved the table");
  await page.screenshot({ path: "artifacts/screens/stats.png" });
  // Ordered labels rank by their judged order.
  await hover("#wine thead th:nth-child(4)");
  const body = await statText();
  if (body !== "lowLightmedianMediumhighFull6 rows")
    problems.push(`stats: Body should rank Light to Full, got ${body}`);
  // A text column and an unjudged table have no card at all.
  await hover("#wine thead th:nth-child(1)");
  if ((await statText()) !== null) problems.push("stats: the unshaded Wine column should open no card");
  await hover("#glossary thead th:nth-child(1)");
  if ((await statText()) !== null) problems.push("stats: the unjudged glossary should open no card");

  // A cell opens its column's card only while the header is out of the window.
  const cell = "#wine tbody tr:nth-child(6) td:nth-child(5)";
  await hover(cell, 900);
  if ((await statText()) !== null) problems.push("stats: a cell should open no card while its header is in view");
  await page.mouse.move(0, 0);
  // The wine table is last on the page, so room below it lets the header scroll away.
  await page.evaluate(() => {
    const room = document.createElement("div");
    room.style.height = "2000px";
    document.body.append(room);
    const header = document.querySelector("#wine thead")!.getBoundingClientRect();
    scrollBy(0, header.bottom + 2);
  });
  await page.waitForTimeout(300);
  await hover(cell, 900);
  const fromCell = await statText();
  if (fromCell !== "low€7median€12high€186 rows")
    problems.push(`stats: a cell should open its column's card once the header is out of view, got ${fromCell}`);
  await page.close();
  return problems;
};

// ── The Why panel: each column's judgment in words ──────────────────────────

const whyScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/synthetic/edge-cases.html`, { waitUntil: "domcontentloaded" });
  const wine = page.locator("#wine");
  await wine.scrollIntoViewIfNeeded();
  await page
    .waitForFunction(
      () =>
        ["#wine", "#store-a"].every((id) => (document.querySelector(id)?.getAttribute("data-pd-encoded") ?? "") !== ""),
      undefined,
      { timeout: 15_000, polling: 100 },
    )
    .catch(() => undefined);
  const hover = async (locator: ReturnType<typeof page.locator>) => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(450);
    const box = (await locator.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.waitForTimeout(200);
  };
  const panelText = () =>
    page
      .locator("[data-pd-controls]")
      .evaluate((h) => h.shadowRoot?.querySelector(".why")?.textContent ?? null)
      .catch(() => null);
  const layout = () =>
    page.evaluate(() => {
      const r = document.querySelector("#wine")!.getBoundingClientRect();
      return `${r.x},${r.y},${r.width},${r.height},${document.documentElement.scrollHeight},${scrollY}`;
    });

  if ((await panelText()) !== null) problems.push("why: the panel should not exist before the bar opens it");
  await hover(wine);
  if ((await panelText()) !== null) problems.push("why: opening the bar should not open the panel");
  const before = await layout();
  const why = page.locator("[data-pd-controls] button", { hasText: "Why" });
  if ((await why.count()) === 0) {
    problems.push("why: a shaded table's bar should offer Why");
    await page.close();
    return problems;
  }
  await why.click();
  const text = (await panelText()) ?? "";
  // The wine table's judgment, recorded: two label columns ordered, the price an amount, the names ignored.
  for (const want of [
    "SweetnessOrdered labelsDry → Off-dry → Sweet",
    "BodyOrdered labelsLight → Medium → Full",
    "GlassAmountlower is better · linear",
    "RegionIgnoredlabels with no natural order",
  ])
    if (!text.includes(want)) problems.push(`why: the wine panel should say "${want}", got "${text}"`);
  if ((await why.getAttribute("aria-expanded")) !== "true") problems.push("why: the open chip should be expanded");
  if ((await layout()) !== before) problems.push("why: opening the panel moved the table or the page");
  await page.screenshot({ path: "artifacts/screens/why.png" });
  await page.keyboard.press("Escape");
  if ((await panelText()) !== null) problems.push("why: Escape should close the panel");

  // A table on a shared scale says so, and the panel closes with the bar.
  const storeA = page.locator("#store-a");
  await storeA.scrollIntoViewIfNeeded();
  await hover(storeA);
  await why.click();
  const shared = (await panelText()) ?? "";
  if (!shared.includes("Price (USD)Amountlower is better · linear · shared scale"))
    problems.push(`why: Store A's price should read as a shared scale, got "${shared}"`);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
  if ((await panelText()) !== null) problems.push("why: the panel should close when the bar does");
  await page.close();
  return problems;
};

// ── Setting a column's range ────────────────────────────────────────────────

const rangeScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  const ready = () =>
    page
      .waitForFunction(
        () =>
          ["#store-a", "#store-b"].every(
            (id) => (document.querySelector(id)?.getAttribute("data-pd-encoded") ?? "") !== "",
          ),
        undefined,
        { timeout: 15_000, polling: 100 },
      )
      .catch(() => undefined);
  await page.goto(`${base}/synthetic/edge-cases.html`, { waitUntil: "domcontentloaded" });
  await page.locator("#store-a").scrollIntoViewIfNeeded();
  await ready();
  // Blender is $89 in Store A and $120 in Store B, mid-scale on the shared [35, 249] domain.
  const CELL_A = "#store-a tbody tr:nth-child(3) td:nth-child(2)";
  const CELL_B = "#store-b tbody tr:nth-child(3) td:nth-child(2)";
  const fill = (selector: string) => page.locator(selector).evaluate((td) => getComputedStyle(td).backgroundColor);
  const changes = (selector: string, from: string) =>
    page
      .waitForFunction(
        ([sel, prev]) => {
          const td = document.querySelector(sel!);
          return td !== null && getComputedStyle(td).backgroundColor !== prev;
        },
        [selector, from],
        { timeout: 10_000, polling: 100 },
      )
      .catch(() => undefined);
  const openCard = async (table: string) => {
    await page.mouse.move(0, 0);
    const box = (await page.locator(`${table} thead th:nth-child(2)`).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    await page.waitForTimeout(250);
  };
  const lo = page.locator('[data-pd-card] input[data-end="lo"]');
  const hi = page.locator('[data-pd-card] input[data-end="hi"]');
  const preset = (label: string) => page.locator("[data-pd-card] button", { hasText: label });
  const cardText = () => page.locator("[data-pd-card]").evaluate((host) => host.shadowRoot?.textContent ?? "");
  /** The two ends as the card prints them, such as "$35 to $249". */
  const ends = () =>
    page
      .locator("[data-pd-card]")
      .evaluate((host) =>
        [...(host.shadowRoot?.querySelectorAll(".ends span") ?? [])].map((x) => x.textContent).join(" to "),
      );
  const stored = async () =>
    JSON.stringify((await worker.evaluate(() => chrome.storage.local.get("ranges")))["ranges"] ?? {});

  const sharedA = await fill(CELL_A);
  const sharedB = await fill(CELL_B);
  await openCard("#store-a");
  if ((await hi.count()) === 0) {
    problems.push("range: the card of a number column should have a thumb for each end of its scale");
    await page.close();
    return problems;
  }
  if ((await ends()) !== "$35 to $249")
    problems.push(`range: the ends should start at the fitted range, got ${await ends()}`);

  // Dragging the high thumb repaints the page before the mouse is let go, and saves nothing until then.
  const slider = (await hi.boundingBox())!;
  const thumbY = slider.y + slider.height / 2;
  // $249 is halfway along the 0 to 498 track.
  const thumbX = slider.x + slider.width / 2;
  await page.mouse.move(thumbX, thumbY);
  await page.mouse.down();
  await page.mouse.move(thumbX + 50, thumbY, { steps: 5 });
  await changes(CELL_A, sharedA);
  if ((await fill(CELL_A)) === sharedA) problems.push("range: dragging a thumb should repaint the column as it moves");
  if ((await fill(CELL_B)) === sharedB)
    problems.push("range: dragging a thumb on a shared scale should repaint Store B");
  if ((await stored()) !== "{}") problems.push("range: a drag should save nothing before the mouse is let go");
  await page.screenshot({ path: "artifacts/screens/range-drag.png" });
  // Back near the data's top, the thumb lands on it, which is where it started.
  await page.mouse.move(thumbX + 1, thumbY, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  if ((await fill(CELL_A)) !== sharedA || (await ends()) !== "$35 to $249")
    problems.push(`range: a thumb dragged back to the data's end should restore the fitted range, got ${await ends()}`);
  if ((await stored()) !== "{}") problems.push("range: a thumb let go where it started should save nothing");

  // The high thumb at the end of its track widens the shared scale, which moves both tables.
  await hi.focus();
  await hi.press("End");
  await changes(CELL_A, sharedA);
  const wideA = await fill(CELL_A);
  if (wideA === sharedA) problems.push("range: a wider range should change Store A's tint");
  if ((await fill(CELL_B)) === sharedB) problems.push("range: a range on a shared scale should change Store B too");
  await page.waitForTimeout(300);
  if ((await page.locator("[data-pd-card] .card.open").count()) === 0)
    problems.push("range: the card should stay open after a range is set");
  if (!(await cardText()).includes("Custom range")) problems.push("range: the card should say the range is custom");
  if ((await stored()).includes("edge-cases")) problems.push("range: storage should not hold the page's address");
  await page.screenshot({ path: "artifacts/screens/range.png" });

  if ((await ends()) !== "$35 to $498") problems.push(`range: the card should print the new ends, got ${await ends()}`);

  // The low thumb stops short of the high one.
  await lo.focus();
  await lo.press("End");
  await page.waitForTimeout(300);
  if ((await fill(CELL_A)) !== wideA || (await ends()) !== "$35 to $498")
    problems.push(`range: the low thumb should not pass the high one, got ${await ends()}`);

  // The range outlasts the page.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#store-a").scrollIntoViewIfNeeded();
  await ready();
  if ((await fill(CELL_A)) !== wideA) problems.push("range: the range should still apply after a reload");

  // An isolated table leaves the shared range and takes its own.
  const wideB = await fill(CELL_B);
  await page.mouse.move(0, 0);
  const tableBox = (await page.locator("#store-a").boundingBox())!;
  await page.mouse.move(tableBox.x + 30, tableBox.y + 30);
  await page.waitForTimeout(200);
  await page.locator("[data-pd-controls] button", { hasText: "Isolate scales" }).click();
  await changes(CELL_A, wideA);
  const isolatedA = await fill(CELL_A);
  if (isolatedA === wideA) problems.push("range: an isolated table should drop the shared range");
  await openCard("#store-a");
  if ((await ends()) !== "$39 to $89")
    problems.push(`range: an isolated table should show its own extent, got ${await ends()}`);
  // On the table's own [39, 89] the Blender is the dearest either way, so the Toaster ($54) shows the change.
  const MID_A = "#store-a tbody tr:nth-child(2) td:nth-child(2)";
  const isolatedMid = await fill(MID_A);
  await preset("From zero").click();
  await changes(MID_A, isolatedMid);
  const ownMid = await fill(MID_A);
  if (ownMid === isolatedMid) problems.push("range: From zero should rescale the isolated table");
  if ((await fill(CELL_B)) !== wideB) problems.push("range: an isolated table's range should leave Store B alone");

  // Fit to data puts each range back.
  await openCard("#store-a");
  await preset("Fit to data").click();
  await changes(MID_A, ownMid);
  if ((await fill(MID_A)) !== isolatedMid)
    problems.push("range: Fit to data should restore the isolated table's own extent");
  await page.mouse.move(tableBox.x + 30, tableBox.y + 30);
  await page.waitForTimeout(200);
  await page.locator("[data-pd-controls] button", { hasText: "Share scales" }).click();
  await changes(CELL_A, isolatedA);
  await openCard("#store-b");
  await preset("Fit to data").click();
  await changes(CELL_B, wideB);
  if ((await fill(CELL_A)) !== sharedA || (await fill(CELL_B)) !== sharedB)
    problems.push("range: Fit to data on the shared scale should restore both tables");
  await page.waitForTimeout(200);
  if ((await stored()) !== "{}")
    problems.push(`range: clearing every range should empty storage, got ${await stored()}`);
  await page.close();
  return problems;
};

// ── Reports: the store build's "Looks wrong" dialog ─────────────────────────

const reportScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/synthetic/edge-cases.html`, { waitUntil: "domcontentloaded" });
  const wine = page.locator("#wine");
  await wine.scrollIntoViewIfNeeded();
  await page
    .waitForFunction(() => (document.querySelector("#wine")?.getAttribute("data-pd-encoded") ?? "") !== "", undefined, {
      timeout: 15_000,
      polling: 100,
    })
    .catch(() => undefined);
  const hover = async () => {
    await page.mouse.move(0, 0);
    const box = (await wine.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.waitForTimeout(200);
  };
  const open = async () => {
    await hover();
    await page.locator("[data-pd-controls] button", { hasText: "Looks wrong" }).click();
    await page.waitForTimeout(150);
  };
  await open();
  if (
    !(await page
      .locator("[data-pd-report] h1")
      .isVisible()
      .catch(() => false))
  ) {
    problems.push("report: the dialog did not open");
    await page.close();
    return problems;
  }
  // The preview is the payload: the dialog must show the table's headers.
  const previewHeads = await page.locator("[data-pd-report] th").allTextContents();
  if (previewHeads.length === 0) problems.push("report: the dialog shows no table sample");
  await page.locator("[data-pd-report] button", { hasText: "Cancel" }).click();
  if (flagPosts.length > 0) problems.push("report: cancel still sent a report");

  await open();
  await page.locator("[data-pd-report] input[type=checkbox]").uncheck();
  await page.locator("[data-pd-report] textarea").fill("the vintage column looks off");
  await page.screenshot({ path: "artifacts/screens/report.png" });
  await page.locator("[data-pd-report] button", { hasText: "Send report" }).click();
  await page.waitForTimeout(500);
  if (flagPosts.length !== 1) problems.push(`report: expected one POST, saw ${flagPosts.length}`);
  const sent = JSON.parse(flagPosts[0] ?? "{}") as {
    url?: string;
    kind?: string;
    note?: string;
    table?: { rows?: unknown[] };
  };
  if (sent.url !== undefined) problems.push("report: unticking the address still sent the url");
  if (sent.kind !== "shaded") problems.push(`report: kind was "${sent.kind}"`);
  if (sent.note !== "the vintage column looks off") problems.push("report: the note didn't travel");
  if ((sent.table?.rows?.length ?? 99) > 5) problems.push("report: more than five rows were sent");
  const sentToast = await page
    .locator("[data-pd-toast]")
    .evaluate((h) => h.shadowRoot?.textContent ?? "")
    .catch(() => "");
  if (!sentToast.includes("Report sent")) problems.push(`report: toast said "${sentToast}"`);

  // The daily-limit refusal, in the user's words.
  flagStatuses.push(429);
  await open();
  await page.locator("[data-pd-report] button", { hasText: "Send report" }).click();
  await page.waitForTimeout(500);
  const limitToast = await page
    .locator("[data-pd-toast]")
    .evaluate((h) => h.shadowRoot?.textContent ?? "")
    .catch(() => "");
  if (!limitToast.includes("today's reports")) problems.push(`report: limit toast said "${limitToast}"`);
  await page.close();
  return problems;
};

// ── Per-table controls: rows/columns and hide ───────────────────────────────

const controlsScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/live/cloudflare-clef.html`, { waitUntil: "domcontentloaded" });
  const table = page.locator("table").first();
  await table.scrollIntoViewIfNeeded();
  await page
    .waitForFunction(() => document.querySelector("table")?.dataset["pdOrientation"] !== undefined, undefined, {
      timeout: 15_000,
      polling: 100,
    })
    .catch(() => undefined);
  const orientation = () => page.evaluate(() => document.querySelector("table")?.dataset["pdOrientation"] ?? "none");
  const painted = () =>
    page.evaluate(() => document.querySelector("table")!.querySelectorAll("[data-pd-t]:not([data-pd-t=''])").length);
  if ((await orientation()) !== "rows")
    problems.push(`controls: benchmark table judged "${await orientation()}", expected rows`);
  const hover = async () => {
    const box = (await table.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.waitForTimeout(150);
  };
  const click = (name: string) => page.locator("[data-pd-controls] button", { hasText: name }).click();
  const waitFor = (fn: () => Promise<boolean>) =>
    (async () => {
      for (let i = 0; i < 50; i++) {
        if (await fn()) return true;
        await page.waitForTimeout(100);
      }
      return false;
    })();

  await hover();
  await page.screenshot({
    path: "artifacts/screens/controls.png",
    clip: { ...(await table.boundingBox())!, y: Math.max(0, (await table.boundingBox())!.y - 50), height: 200 },
  });
  // Page rules that match the shadow hosts must not give them a box.
  await page.addStyleTag({ content: "html > span { display: block !important; padding: 40px !important; }" });
  const hostSizes = await page.evaluate(() =>
    [...document.querySelectorAll("[data-pd-controls], [data-pd-card]")].map((h) => {
      const r = h.getBoundingClientRect();
      return r.width * r.height;
    }),
  );
  if (hostSizes.length === 0 || hostSizes.some((a) => a > 0))
    problems.push(`controls: page CSS gave the shadow hosts a box (areas ${hostSizes.join(", ")})`);
  await click("Columns");
  if (!(await waitFor(async () => (await orientation()) === "columns")))
    problems.push("controls: 'Columns' didn't re-shade by column");
  await hover();
  await click("Hide shading");
  if (!(await waitFor(async () => (await painted()) === 0)))
    problems.push("controls: 'Hide shading' left cells painted");
  await page.reload({ waitUntil: "domcontentloaded" });
  await table.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  if ((await painted()) > 0) problems.push("controls: hidden table came back after reload");
  await hover();
  await click("Show shading");
  if (!(await waitFor(async () => (await orientation()) === "columns" && (await painted()) > 0))) {
    problems.push(`controls: 'Show shading' should restore the user's columns choice (got ${await orientation()})`);
  }

  // A judged table with nothing shaded gets no bar. The glossary table's two
  // text columns leave it unshaded; the wine table above it is shaded.
  await page.goto(`${base}/synthetic/edge-cases.html`, { waitUntil: "domcontentloaded" });
  await page.locator("#glossary").scrollIntoViewIfNeeded();
  await page
    .waitForFunction(() => document.querySelector("#wine [data-pd-t]") !== null, undefined, {
      timeout: 15_000,
      polling: 100,
    })
    .catch(() => undefined);
  const barOpen = () =>
    page.evaluate(() => document.querySelector("[data-pd-controls]")?.shadowRoot?.querySelector(".bar.open") != null);
  const hoverTable = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.waitForTimeout(500);
  };
  await hoverTable("#wine");
  if (!(await barOpen())) problems.push("controls: shaded wine table should show the bar");
  await hoverTable("#glossary");
  if (await barOpen()) problems.push("controls: unshaded glossary table should show no bar");

  // A stored orientation that shades nothing must keep the bar. The instruments
  // table shades by columns, but no row of it makes a comparable series, and
  // the bar is the user's only way back to Columns.
  await page.goto(`${base}/synthetic/orient-escape.html`, { waitUntil: "domcontentloaded" });
  await page.locator("#instruments table").scrollIntoViewIfNeeded();
  const instrumentsPainted = () =>
    page.evaluate(() => document.querySelectorAll("#instruments [data-pd-t]:not([data-pd-t=''])").length);
  if (!(await waitFor(async () => (await instrumentsPainted()) > 0)))
    problems.push("escape: the instruments table should shade by columns");
  await hoverTable("#instruments table");
  const barButton = (name: string) => page.locator("[data-pd-controls] button", { hasText: name });
  await barButton("Rows").click();
  if (!(await waitFor(async () => (await instrumentsPainted()) === 0)))
    problems.push("escape: comparing the instruments table by rows should shade nothing");
  await page.mouse.move(0, 0);
  await page.waitForTimeout(500);
  await hoverTable("#instruments table");
  if (!(await barOpen())) problems.push("escape: the bar must survive an orientation that shades nothing");
  if ((await barButton("Hide shading").count()) > 0)
    problems.push("escape: a table with nothing shaded should not offer 'Hide shading'");
  await page.screenshot({ path: "artifacts/screens/orient-escape.png" });
  await barButton("Columns").click();
  if (!(await waitFor(async () => (await instrumentsPainted()) > 0)))
    problems.push("escape: 'Columns' should shade the table again");
  await page.close();
  return problems;
};

// ── Lifecycle: what live pages do to tables after they're shaded ────────────

const lifecycleScenario = async (): Promise<string[]> => {
  const problems: string[] = [];
  const page = await context.newPage();
  await page.goto(`${base}/synthetic/lifecycle.html`, { waitUntil: "domcontentloaded" });
  if ((await waitForStatus(page)) !== "done")
    return [`lifecycle: status ${await page.evaluate(() => document.documentElement.dataset["pdStatus"])}`];
  const until = async (fn: () => Promise<boolean>, ms = 6000) => {
    for (let t = 0; t < ms; t += 150) {
      if (await fn()) return true;
      await page.waitForTimeout(150);
    }
    return false;
  };
  const painted = (sel: string) =>
    page.evaluate((s) => document.querySelectorAll(`${s} [data-pd-t]:not([data-pd-t=''])`).length, sel);

  // 1. The page rewrites prices in place. The most expensive cell must end up at the bad end.
  await page.click("#reprice");
  const repriced = await until(() =>
    page.evaluate(() => {
      const cells = [...document.querySelectorAll<HTMLElement>("#prices tbody td:nth-child(2)")];
      const dear = cells.find((c) => c.textContent === "$9.00");
      return dear?.dataset["pdT"] === "0.000" && dear.parentElement!.querySelector("td")!.textContent === "Kettle";
    }),
  );
  if (!repriced) problems.push("lifecycle: shading didn't follow prices rewritten in place");

  // 2. Hide Standings, then insert a table above it. The hidden choice must stay with Standings.
  const standings = page.locator("#standings");
  const box = (await standings.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 30);
  await page.locator("[data-pd-controls] button", { hasText: "Hide shading" }).click();
  if (!(await until(async () => (await painted("#standings")) === 0)))
    problems.push("lifecycle: Hide shading didn't clear Standings");
  await page.click("#insert");
  await page.waitForTimeout(1500);
  await waitForStatus(page);
  if ((await painted("#standings")) > 0)
    problems.push("lifecycle: inserting a table above moved the hidden choice off Standings");
  if ((await painted("#prices")) === 0) problems.push("lifecycle: inserting a table above unshaded Prices");

  // 3. The page changes a shaded cell's style. Turning shading off must keep that change.
  await page.click("#nudge");
  await worker.evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) {
      if (tab.id !== undefined)
        await chrome.tabs.sendMessage(tab.id, { type: "toggle", enabled: false }).catch(() => undefined);
    }
  });
  await until(() => page.evaluate(() => document.documentElement.dataset["pdStatus"] === "off"));
  const left = await page.evaluate(
    () => document.querySelector<HTMLElement>("#prices tbody td:nth-child(2)")!.style.left,
  );
  if (left !== "3px")
    problems.push(`lifecycle: turning shading off undid the page's own style change (left="${left}")`);
  await worker.evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) {
      if (tab.id !== undefined)
        await chrome.tabs.sendMessage(tab.id, { type: "toggle", enabled: true }).catch(() => undefined);
    }
  });
  await waitForStatus(page);

  // 4. An oklch() dark background must be read as dark, so the ramp starts near the page color, not near white.
  const rain = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#rain [data-pd-t]:not([data-pd-t=''])")].map(
      (c) => getComputedStyle(c).backgroundColor,
    ),
  );
  const light = rain.filter(
    (c) =>
      (c.match(/\d+/g) ?? [])
        .slice(0, 3)
        .map(Number)
        .reduce((a, b) => a + b, 0) >
      3 * 150,
  );
  if (rain.length === 0) problems.push("lifecycle: the oklch dark table wasn't shaded");
  else if (light.length > 0)
    problems.push(`lifecycle: ${light.length} cells on the oklch dark background got light fills (${light[0]})`);

  // 5. After in-app navigation, page 2 starts fresh, so Standings is shaded again.
  await page.click("#navigate");
  if (!(await until(async () => (await painted("#standings")) > 0, 8000)))
    problems.push("lifecycle: after pushState, page 1's hidden choice still applied");

  await page.close();
  return problems;
};

// ── Extractor: malformed markup and editable tables ─────────────────────────

const malformedScenario = async (): Promise<string[]> => {
  const page = await context.newPage();
  // Row "B" has one cell, and the rowspan above reaches its fourth slot: a hole at slots 1 and 2.
  await page.setContent(`
    <table><tr><td>A</td><td>1</td><td>2</td><td rowspan="2">3</td></tr><tr><td>B</td></tr>
      <tr><td>C</td><td>4</td><td>5</td><td>6</td></tr><tr><td>D</td><td>7</td><td>8</td><td>9</td></tr></table>
    <table><tr><th>x</th><th>y</th></tr><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>
    <div contenteditable=""><table><tr><th>x</th><th>y</th></tr><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table></div>
    <div contenteditable="plaintext-only"><table><tr><th>x</th><th>y</th></tr><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table></div>`);
  await page.addScriptTag({ path: "dist-probe/probe.js" });
  const result = await page.evaluate(() => {
    try {
      const probe = (globalThis as unknown as { __practicalData: { extractPage: () => unknown } }).__practicalData;
      return probe.extractPage() as { tables: { rows: unknown[][] }[] };
    } catch (e) {
      return String(e);
    }
  });
  await page.close();
  if (typeof result === "string") return [`malformed: extraction threw (${result})`];
  const problems: string[] = [];
  // The editable tables are left out: styles painted into an editor would be saved with the document.
  if (result.tables.length !== 2) problems.push(`malformed: expected 2 tables, got ${result.tables.length}`);
  const rows = result.tables.flatMap((t) => t.rows);
  if (rows.some((r) => r.some((c) => typeof c !== "string")))
    problems.push("malformed: a snapshot row has a missing cell");
  return problems;
};

const malformedProblems = await malformedScenario();
console.log(`${malformedProblems.length === 0 ? "✓" : "✗"} extractor: a row with a hole, editable tables`);
for (const p of malformedProblems) console.log(`    - ${p}`);
if (malformedProblems.length > 0) failed++;

// ── Extractor: text is read as written ──────────────────────────────────────

/**
 * `text-transform` changes the case of the text on screen, not the text the
 * author wrote. The model reads meaning from a header, and the legend shows
 * it, so both get the authored case. What is hidden stays out, and a <br> or
 * a block still separates words.
 */
const authoredTextScenario = async (): Promise<string[]> => {
  const page = await context.newPage();
  await page.setContent(`
    <style>
      h2, caption, th { text-transform: uppercase; }
      td { text-transform: capitalize; }
      td.code { text-transform: lowercase; }
      .dow { text-transform: uppercase; }
      .narrow { display: none; }
    </style>
    <h2>Transit <span style="display: none">sorted </span>lines</h2>
    <table id="lines">
      <thead><tr>
        <th>Line<br>name</th>
        <th>Weekday riders<sup><a href="#note">[1]</a></sup></th>
        <th><button>Fare</button></th>
        <th class="narrow">Short name</th>
        <th>Straße <span style="visibility: hidden">▲</span></th>
        <th>Code</th>
      </tr></thead>
      <tbody>
        <tr>
          <td><div>north</div><div>line</div></td>
          <td><span style="display: none">0042</span>42 thousand</td>
          <td>$2<sup>a</sup></td>
          <td class="narrow">n</td>
          <td>hauptstraße</td>
          <td class="code">NL-1</td>
        </tr>
        <tr>
          <td>east line</td>
          <td><span style="display: none">0007</span>7 thousand</td>
          <td>$3</td>
          <td class="narrow">e</td>
          <td>am ring</td>
          <td class="code">EL-2</td>
        </tr>
        <tr>
          <td>iPhone line</td>
          <td><span style="display: none">0019</span>19 thousand</td>
          <td>$4</td>
          <td class="narrow">i</td>
          <td>o'neil-weg</td>
          <td class="code">IL-3</td>
        </tr>
      </tbody>
    </table>
    <table id="days">
      <caption>Signups by day</caption>
      <tr><th>Source</th><th><button><span class="dow">Mo</span> <span>3 Feb</span></button></th></tr>
      <tr><td>newsletter</td><td>51</td></tr>
      <tr><td>search</td><td>47</td></tr>
    </table>`);
  await page.addScriptTag({ path: "dist-probe/probe.js" });
  // The page does show the transformed text, so the comparison below is not vacuous.
  const shown = [
    await page.locator("#lines th").nth(1).innerText(),
    await page.locator("#lines tbody tr").nth(2).locator("td").first().innerText(),
    await page.locator("#lines td.code").first().innerText(),
  ];
  const result = await page.evaluate(() => {
    const probe = (globalThis as unknown as { __practicalData: { extractPage: () => unknown } }).__practicalData;
    return (probe.extractPage() as { tables: unknown[] }).tables;
  });
  await page.close();
  const problems: string[] = [];
  const expectEqual = (what: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      problems.push(`authored text: ${what} read as ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  };
  expectEqual("the text on screen", shown, ["WEEKDAY RIDERS[1]", "IPhone Line", "nl-1"]);
  expectEqual("the tables", result, [
    {
      id: "t0",
      title: "Transit lines",
      headers: ["Line name", "Weekday riders", "Fare", "", "Straße", "Code"],
      rows: [
        ["north line", "42 thousand", "$2", "", "hauptstraße", "NL-1"],
        ["east line", "7 thousand", "$3", "", "am ring", "EL-2"],
        ["iPhone line", "19 thousand", "$4", "", "o'neil-weg", "IL-3"],
      ],
    },
    {
      id: "t1",
      title: "Signups by day",
      headers: ["Source", "Mo 3 Feb"],
      rows: [
        ["newsletter", "51"],
        ["search", "47"],
      ],
    },
  ]);
  return problems;
};

const authoredTextProblems = await authoredTextScenario();
console.log(`${authoredTextProblems.length === 0 ? "✓" : "✗"} extractor: text is read as written under text-transform`);
for (const p of authoredTextProblems) console.log(`    - ${p}`);
if (authoredTextProblems.length > 0) failed++;

// ── Cold start: a page that loads as soon as the extension does ────────────

/**
 * Covers a fresh install, or a browser restart that restores tabs. The page
 * loads while the service worker is still starting, so the worker may not yet
 * have opened storage.session to content scripts.
 */
const coldStartScenario = async (): Promise<string[]> => {
  const cold = await launch();
  try {
    const page = await cold.newPage();
    const coldWorker = cold.serviceWorkers()[0] ?? (await cold.waitForEvent("serviceworker"));
    // Don't wait for the settings write: an awaited round trip gives the worker time to finish starting.
    await Promise.all([
      coldWorker.evaluate((settings) => chrome.storage.local.set({ settings }), SETTINGS),
      page.goto(`${base}/synthetic/dark-theme.html`, { waitUntil: "domcontentloaded" }),
    ]);
    const status = await waitForStatus(page);
    if (status !== "done") return [`cold start: status ${status}`];
    const painted = await page.evaluate(() => document.querySelectorAll("[data-pd-t]:not([data-pd-t=''])").length);
    return painted > 0 ? [] : ["cold start: nothing painted"];
  } finally {
    await cold.close();
  }
};

// ── Storage: what the content script's context can read ────────────────────

/** The content script's isolated world must read neither storage area: they hold API keys and visited URLs. */
const storageScenario = async (): Promise<string[]> => {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const worlds: { id: number; auxData?: { type?: string } }[] = [];
  cdp.on("Runtime.executionContextCreated", (e) => worlds.push(e.context));
  await cdp.send("Runtime.enable");
  await page.goto(`${base}/synthetic/dark-theme.html`, { waitUntil: "domcontentloaded" });
  await waitForStatus(page);
  const world = worlds.findLast((w) => w.auxData?.type === "isolated");
  if (world === undefined) return ["storage: found no content-script world"];
  const read = async (area: string) =>
    (
      await cdp.send("Runtime.evaluate", {
        contextId: world.id,
        awaitPromise: true,
        expression: `chrome.storage.${area}.get(null).then((items) => "read " + Object.keys(items).join(","), (e) => String(e))`,
      })
    ).result.value as string;
  const problems: string[] = [];
  const local = await read("local");
  if (local.startsWith("read")) problems.push(`storage: the content script can read storage.local (${local})`);
  const session = await read("session");
  if (session.startsWith("read")) problems.push(`storage: the content script can read storage.session (${session})`);
  // The popup's site switch, sent from the content script's world, must change nothing.
  await cdp.send("Runtime.evaluate", {
    contextId: world.id,
    awaitPromise: true,
    expression: `chrome.runtime.sendMessage({ type: "setSiteEnabled", tabId: 0, host: "fixtures.test", enabled: false }).catch(() => undefined)`,
  });
  const disabled = await worker.evaluate(
    async () => ((await chrome.storage.local.get("settings"))["settings"] as { disabledHosts: string[] }).disabledHosts,
  );
  if (disabled.length > 0) problems.push(`storage: a content script turned off ${disabled.join(", ")}`);
  await page.close();
  return problems;
};

// ── Live pages: a table that changes every second ──────────────────────────

/** Changed text misses the answer cache, so judge requests from page changes must back off. */
const liveScenario = async (): Promise<string[]> => {
  const page = await context.newPage();
  const url = `${base}/__ticker.html`;
  await page.route(url, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Ticker</title><table id="t">
        <thead><tr><th>Symbol</th><th>Price</th><th>Change</th></tr></thead>
        <tbody>${["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"].map((s, i) => `<tr><td>${s}</td><td>${10 + i}.00</td><td>${i - 3}%</td></tr>`).join("")}</tbody>
      </table>
      <script>
        // Count judge requests: content.ts sets data-pd-status to "working" for each one.
        window.judges = 0;
        new MutationObserver(() => {
          if (document.documentElement.dataset.pdStatus === "working") window.judges++;
        }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-pd-status"] });
        let n = 0;
        setInterval(() => { document.querySelector("#t tbody td:nth-child(2)").textContent = (20 + ++n / 100).toFixed(2); }, 1000);
      </script>`,
    }),
  );
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(16_000);
  const judges = await page.evaluate(() => (window as unknown as { judges: number }).judges);
  await page.close();
  // Unpaced, a change every second sends about 16. Paced, the waits are 0.6, 1.2, 2.4, 4.8, and 9.6 seconds.
  return judges <= 6 ? [] : [`live: ${judges} judge requests in 16 seconds`];
};

// ── Navigation: an off page that navigates in-app to a page that is on ─────

/** The content script polls for navigation only while shading is on, so an off page must hear navigation events. */
const navigationScenario = async (): Promise<string[]> => {
  const url = `${base}/synthetic/lifecycle.html`;
  await worker.evaluate((page) => chrome.storage.session.set({ pausedPages: [page] }), url);
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const before = await waitForStatus(page);
    if (before !== "off") return [`navigation: paused page has status ${before}`];
    await page.click("#navigate");
    const after = await waitForStatus(page);
    return after === "done" ? [] : [`navigation: after pushState from a paused page, status ${after}`];
  } finally {
    await page.close();
    await worker.evaluate(() => chrome.storage.session.remove("pausedPages"));
  }
};

const navigationProblems = await navigationScenario();
console.log(
  `${navigationProblems.length === 0 ? "✓" : "✗"} navigation: an off page navigates in-app to one that is on`,
);
for (const p of navigationProblems) console.log(`    - ${p}`);
if (navigationProblems.length > 0) failed++;

const liveProblems = await liveScenario();
console.log(`${liveProblems.length === 0 ? "✓" : "✗"} live: a table that changes every second backs off`);
for (const p of liveProblems) console.log(`    - ${p}`);
if (liveProblems.length > 0) failed++;

const storageProblems = await storageScenario();
console.log(`${storageProblems.length === 0 ? "✓" : "✗"} storage: content scripts can't read storage or flip switches`);
for (const p of storageProblems) console.log(`    - ${p}`);
if (storageProblems.length > 0) failed++;

const coldStartProblems = await coldStartScenario();
console.log(`${coldStartProblems.length === 0 ? "✓" : "✗"} cold start: page opened as the extension loads`);
for (const p of coldStartProblems) console.log(`    - ${p}`);
if (coldStartProblems.length > 0) failed++;

const lifecycleProblems = await lifecycleScenario();
console.log(
  `${lifecycleProblems.length === 0 ? "✓" : "✗"} lifecycle: in-place edits, inserted tables, page styles, oklch, navigation`,
);
for (const p of lifecycleProblems) console.log(`    - ${p}`);
if (lifecycleProblems.length > 0) failed++;

const controlsProblems = await controlsScenario();
console.log(`${controlsProblems.length === 0 ? "✓" : "✗"} controls: rows/columns and hide`);
for (const p of controlsProblems) console.log(`    - ${p}`);
if (controlsProblems.length > 0) failed++;

const sortProblems = await sortScenario();
console.log(`${sortProblems.length === 0 ? "✓" : "✗"} sort: by parsed values, totals pinned, pagination noted`);
for (const p of sortProblems) console.log(`    - ${p}`);
if (sortProblems.length > 0) failed++;

const copyProblems = await copyScenario();
console.log(`${copyProblems.length === 0 ? "✓" : "✗"} copy: CSV, sorted order, pagination noted`);
for (const p of copyProblems) console.log(`    - ${p}`);
if (copyProblems.length > 0) failed++;

const isolateProblems = await isolateScenario();
console.log(`${isolateProblems.length === 0 ? "✓" : "✗"} isolate: a table leaves and rejoins the shared scales`);
for (const p of isolateProblems) console.log(`    - ${p}`);
if (isolateProblems.length > 0) failed++;

const statsProblems = await statsScenario();
console.log(`${statsProblems.length === 0 ? "✓" : "✗"} stats: a shaded column's card shows its low, median and high`);
for (const p of statsProblems) console.log(`    - ${p}`);
if (statsProblems.length > 0) failed++;
const whyProblems = await whyScenario();
console.log(`${whyProblems.length === 0 ? "✓" : "✗"} why: the bar explains each column's judgment`);
for (const p of whyProblems) console.log(`    - ${p}`);
if (whyProblems.length > 0) failed++;

const rangeProblems = await rangeScenario();
console.log(`${rangeProblems.length === 0 ? "✓" : "✗"} range: a column's range is set, saved, isolated, and reset`);
for (const p of rangeProblems) console.log(`    - ${p}`);
if (rangeProblems.length > 0) failed++;

const reportProblems = await reportScenario();
console.log(`${reportProblems.length === 0 ? "✓" : "✗"} report: the Looks wrong dialog previews, cancels, sends`);
for (const p of reportProblems) console.log(`    - ${p}`);
if (reportProblems.length > 0) failed++;

const privateHostProblems = await privateHostScenario();
console.log(`${privateHostProblems.length === 0 ? "✓" : "✗"} private host: off until the user turns it on`);
for (const p of privateHostProblems) console.log(`    - ${p}`);
if (privateHostProblems.length > 0) failed++;

const popupProblems = await popupScenario();
console.log(`${popupProblems.length === 0 ? "✓" : "✗"} popup: page and site switches`);
for (const p of popupProblems) console.log(`    - ${p}`);
if (popupProblems.length > 0) failed++;

await writeFile("artifacts/e2e.json", JSON.stringify(results, null, 1));
// Lazy judging sends share requests for intermediate sets of tables, which the eval never recorded.
// Those requests fail without effect, and the request for the full set of tables replays.
if (args.offline && replayMisses > 0) console.log(`\n${replayMisses} intermediate API requests had no recording.`);
console.log(
  `\n${failed === 0 ? "All" : `${failed} failure(s);`} ${selected.length} pages and 17 scenarios checked. Screenshots: artifacts/screens/`,
);
await context.close();
server.close();
process.exitCode = failed > 0 ? 1 : 0;
