/**
 * Loads the example page in Chromium and checks that the three ways of
 * shading give the same colors, and that the `data-pd` attributes of the
 * fourth table are honored. The model answers from test/recordings.
 * Screenshots go to artifacts/.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

declare global {
  interface Window {
    /** The script-tag build, which the example page loads. */
    readonly PracticalData: typeof import("../src/dom.ts");
  }
}

const PORT = 4174;
const server = spawn("node", ["examples/serve.ts"], {
  env: { ...process.env, PD_RECORDED: "1", PORT: String(PORT) },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise<void>((resolve, reject) => {
  server.stdout.once("data", () => resolve());
  server.once("exit", (code) => reject(new Error(`the example server exited with ${code}`)));
});

/** What the endpoint should be sent for the fourth table: the first table's text, with nothing that is marked off. */
const phonesSent = {
  id: "hooks",
  title: "Phones compared",
  headers: ["Phone", "Price", "Battery", "Weight", "Camera score"],
  rows: [
    ["Pixel 11", "$799", "31 h", "198 g", "154"],
    ["iPhone 18", "$899", "27 h", "172 g", "151"],
    ["Galaxy S27", "$859", "29 h", "168 g", "149"],
    ["Nothing 4", "$549", "33 h", "190 g", "128"],
    ["Fairphone 6", "$629", "24 h", "212 g", "117"],
  ],
};

const browser = await chromium.launch();
try {
  await mkdir("artifacts", { recursive: true });
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 900, height: 1100 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    /** The body of every request to the endpoint. */
    const sent: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/shade") sent.push(request.postData() ?? "");
    });
    await page.goto(`http://localhost:${PORT}/`);
    await page.waitForFunction(() => {
      const d = document.documentElement.dataset;
      return d["runtime"] === "done" && d["global"] === "done" && d["hooks"] !== undefined;
    });
    /** The background of every body cell of a table, row by row. */
    const fills = (id: string) =>
      page.$$eval(`#${id} tbody tr`, (rows) =>
        rows.map((row) => Array.from(row.children, (cell) => getComputedStyle(cell).backgroundColor)),
      );
    const [runtime, rendered, global] = [await fills("runtime"), await fills("server"), await fills("global")];
    const clear = "rgba(0, 0, 0, 0)";
    // The name column is not shaded, and every other column is.
    assert.ok(
      runtime.every((row) => row[0] === clear),
      `${colorScheme}: the label column is shaded`,
    );
    assert.ok(
      runtime.every((row) => row.slice(1).every((c) => c !== clear)),
      `${colorScheme}: a measure is not shaded`,
    );
    assert.deepEqual(global, runtime, `${colorScheme}: the script-tag build differs from the module`);
    // The cheapest phone (row 3) and the dearest (row 1) are at opposite ends.
    assert.notEqual(runtime[3]![1], runtime[1]![1]);
    // Server rendering is told the page color; the browser reads it. On this page they agree.
    assert.deepEqual(rendered, runtime, `${colorScheme}: server-rendered colors differ from the browser's`);
    // A legend opens from a shaded header.
    await page.hover("#runtime thead th:nth-child(2)");
    // The card lives in a shadow root, so page styles cannot reach it.
    await page.waitForFunction(
      () => document.querySelector("[data-pd-card]")?.shadowRoot?.textContent?.includes("Lower is better") === true,
    );
    // Wait for the card's fade-in to end, so the screenshot shows it as a reader sees it.
    await page.waitForFunction(() => {
      const card = document.querySelector("[data-pd-card]")?.shadowRoot?.querySelector(".card");
      return card != null && getComputedStyle(card).opacity === "1";
    });
    await page.screenshot({ path: `artifacts/example-${colorScheme}.png`, fullPage: true });
    // Unshading leaves no trace: no inline style, no marker, and the cells back to their own background.
    await page.evaluate(() => window.PracticalData.unshade("#global"));
    assert.equal(await page.locator("#global [style], #global[data-pd-shaded]").count(), 0, "unshade left a trace");
    assert.ok((await fills("global")).every((row) => row.every((c) => c === clear)));

    // The fourth table: `data-pd` attributes in the markup.
    // With no target, only the table that opted in was shaded.
    assert.equal(await page.evaluate(() => document.documentElement.dataset["hooks"]), "hooks");
    // Nothing marked off reached the endpoint: not the margin or stock columns, and not the reference row.
    assert.equal(sent.length, 3);
    for (const body of sent) assert.doesNotMatch(body, /Margin|Stock|Foldable|1,799|38%|47%|1,204|253 g/);
    const bodies = sent.map((body) => JSON.parse(body) as { tables: (typeof phonesSent)[] });
    assert.deepEqual(
      bodies.flatMap((body) => body.tables).find((t) => t.id === "hooks"),
      phonesSent,
      `${colorScheme}: the fourth table was not sent as the phones table alone`,
    );
    /** The columns of the fourth table that are also in the first: all but margin (2) and stock (6). */
    const KEPT = [0, 1, 3, 4, 5];
    const hooks = await fills("hooks");
    assert.equal(hooks.length, 6);
    assert.ok(
      hooks.every((row) => row[2] === clear && row[6] === clear),
      `${colorScheme}: an excluded column is shaded`,
    );
    assert.ok(
      hooks[5]!.every((c) => c === clear),
      `${colorScheme}: the excluded row is shaded`,
    );
    assert.ok(
      hooks.slice(0, 5).every((row) => KEPT.slice(1).every((c) => row[c] !== clear)),
      `${colorScheme}: a measure beside an excluded column is not shaded`,
    );
    // The table names its own palette, so its colors are not the first table's.
    assert.notEqual(hooks[3]![1], runtime[3]![1], `${colorScheme}: data-pd-palette was ignored`);
    // A header opens its legend, but not the one marked data-pd-legend="off". Both carry the gradient bar.
    // The module and the script-tag build each keep a card of their own, so look at every card.
    const cardIsOpen = () =>
      Array.from(document.querySelectorAll("[data-pd-card]")).some(
        (host) => host.shadowRoot?.querySelector(".card.open") != null,
      );
    // Scroll first and let the scroll event pass, because a scroll closes the card.
    await page.locator("#hooks").scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.hover("#hooks thead th:nth-child(4)");
    await page.waitForFunction(cardIsOpen);
    await page.hover("#hooks thead th:nth-child(5)");
    assert.equal(await page.evaluate(cardIsOpen), false, `${colorScheme}: a legend opened under data-pd-legend="off"`);
    assert.equal(await page.locator("#hooks thead th[style]").count(), 4);

    /** Every `data-pd` attribute the author wrote in the fourth table. */
    const authored = () =>
      page.$$eval("#hooks, #hooks *", (els) =>
        els.flatMap((el) =>
          Array.from(el.attributes)
            .filter((a) => a.name.startsWith("data-pd") && a.name !== "data-pd-shaded")
            .map((a) => `${el.localName} ${a.name}=${a.value}`),
        ),
      );
    // Unshading with no target clears the opted-in table and leaves the author's attributes as they were.
    await page.evaluate(() => window.PracticalData.unshade());
    assert.equal(await page.locator("#hooks [style], #hooks[data-pd-shaded]").count(), 0, "unshade left a trace");
    assert.deepEqual(await authored(), [
      "table data-pd=",
      "table data-pd-palette=teal",
      "col data-pd=off",
      "th data-pd=off",
      "th data-pd-legend=off",
      "tr data-pd=off",
    ]);
    assert.equal(
      await page.locator("#runtime[data-pd-shaded]").count(),
      1,
      "unshade() cleared a table with no data-pd",
    );

    // With the default palette the kept cells have the first table's colors. So the judged
    // column indexes landed on the right columns, and the excluded row did not stretch a range.
    const again = await page.evaluate(async () => {
      document.querySelector("#hooks")!.removeAttribute("data-pd-palette");
      return (await window.PracticalData.shade("#hooks", { endpoint: "/api/shade" })).judgment;
    });
    assert.deepEqual(
      (await fills("hooks")).slice(0, 5).map((row) => KEPT.map((c) => row[c])),
      runtime,
      `${colorScheme}: the kept columns are not shaded as the same table without the excluded parts`,
    );

    // One excluded cell reads as blank and stays unpainted, also under a judgment made while it had a value.
    const cell = await page.evaluate(async (judgment) => {
      document.querySelector("#hooks tbody tr:nth-child(4) td:nth-child(2)")!.setAttribute("data-pd", "off");
      await window.PracticalData.shade("#hooks", { judgment });
      return window.PracticalData.snapshot("#hooks")[0]?.rows[3];
    }, again);
    assert.deepEqual(cell, ["Nothing 4", "", "33 h", "190 g", "128"]);
    const withCellOff = await fills("hooks");
    assert.equal(withCellOff[3]![1], clear, `${colorScheme}: an excluded cell is shaded`);
    assert.ok(withCellOff[3]![3] !== clear && withCellOff[2]![1] !== clear);

    // Which tables are read: opted-in ones by default, any table by selector, and never one marked off.
    const read = await page.evaluate(() => {
      const ids = (target?: string) => window.PracticalData.snapshot(target).map((t) => t.id);
      const main = document.querySelector("main")!;
      const hooks = document.querySelector("#hooks")!;
      const before = { byDefault: ids(), bySelector: ids("#runtime") };
      hooks.setAttribute("data-pd", "off");
      const tableOff = { byDefault: ids(), bySelector: ids("#hooks") };
      hooks.setAttribute("data-pd", "");
      main.setAttribute("data-pd", "off");
      const ancestorOff = { byDefault: ids(), bySelector: ids("table") };
      main.removeAttribute("data-pd");
      return { before, tableOff, ancestorOff };
    });
    assert.deepEqual(read, {
      before: { byDefault: ["hooks"], bySelector: ["runtime"] },
      tableOff: { byDefault: [], bySelector: [] },
      ancestorOff: { byDefault: [], bySelector: [] },
    });
    assert.deepEqual(errors, [], `${colorScheme}: the page logged errors`);
    await page.close();
    console.log(`✓ ${colorScheme}`);
  }
} finally {
  await browser.close();
  server.kill();
}
