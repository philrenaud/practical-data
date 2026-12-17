/**
 * Loads the example page in Chromium and checks that the three ways of
 * shading give the same colors, that a legend opens from the mouse and from
 * the keyboard, that each shaded header has its legend as a description,
 * that unshading leaves no trace, and that the `data-pd` attributes of the
 * fourth table are honored. Runs again with forced colors, where the browser
 * drops the shading. Then, on a page of its own, checks that text is read
 * as written under `text-transform`, that a handle from `shade` acts only on
 * its own paint, that `repaint` follows a theme change without a request,
 * that the script-tag build exports the palettes, and that `shade` rejects
 * with the status and the reason of an endpoint that fails, while the
 * provider's message stays in the server's log. The model answers from
 * test/recordings.
 * Screenshots go to artifacts/.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

declare global {
  interface Window {
    /** The script-tag build. */
    readonly PracticalData: typeof import("../src/dom.ts");
    /** A handle that a check keeps between two steps. */
    kept?: import("../src/dom.ts").Shaded;
  }
}

const PORT = 4174;
const server = spawn("node", ["examples/serve.ts"], {
  env: { ...process.env, PD_RECORDED: "1", PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});
/** The lines the handlers logged. Anything else the server writes to stderr is passed on. */
const logged: string[] = [];
server.stderr.setEncoding("utf8").on("data", (chunk: string) => {
  for (const line of chunk.split("\n").filter((l) => l !== ""))
    if (line.startsWith("practical-data: /api/")) logged.push(line);
    else console.error(line);
});
await new Promise<void>((resolve, reject) => {
  server.stdout.once("data", () => resolve());
  server.once("exit", (code) => reject(new Error(`the example server exited with ${code}`)));
});

const DESCRIPTIONS = [
  null,
  "Shaded: lower is better, linear scale, from $549 to $899.",
  "Shaded: higher is better, linear scale, from 24 h to 33 h.",
  "Shaded: lower is better, linear scale, from 168 g to 212 g.",
  "Shaded: higher is better, linear scale, from 117 to 154.",
];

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
/** Text that is only in the excluded columns and the excluded row of the fourth table. */
const EXCLUDED = /Margin|Stock|Foldable|1,799|38%|47%|1,204|253 g/;

/** The fills of the first table's measures in each color scheme, with the default palette. */
const phoneFills: { light?: string[][]; dark?: string[][] } = {};

const browser = await chromium.launch();
try {
  await mkdir("artifacts", { recursive: true });
  const runs = (["none", "active"] as const).flatMap((forcedColors) =>
    (["light", "dark"] as const).map((colorScheme) => ({ forcedColors, colorScheme })),
  );
  for (const { forcedColors, colorScheme } of runs) {
    const forced = forcedColors === "active";
    const run = forced ? `forced ${colorScheme}` : colorScheme;
    const page = await browser.newPage({ colorScheme, forcedColors, viewport: { width: 900, height: 1100 } });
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
    /** The text of the open legend card, or null. Each copy of the library on the page has a card of its own. */
    const openCard = () =>
      page.evaluate(
        () =>
          Array.from(document.querySelectorAll("[data-pd-card]"), (host) => host.shadowRoot?.querySelector(".card"))
            .find((card) => card?.classList.contains("open"))
            ?.textContent?.trim() ?? null,
      );
    /** The tabindex and aria-describedby attributes of each header of a table. */
    const headerAttributes = (id: string) =>
      page.$$eval(`#${id} thead th`, (headers) =>
        headers.map((th) => [th.getAttribute("tabindex"), th.getAttribute("aria-describedby")]),
      );
    const focusedText = () =>
      page.evaluate(() => `${document.activeElement?.tagName}: ${document.activeElement?.textContent}`);
    /** The text of the description each header of a table refers to, or null. */
    const descriptions = (id: string) =>
      page.$$eval(`#${id} thead th`, (headers) =>
        headers.map((th) => {
          const ref = th.getAttribute("aria-describedby");
          return ref === null ? null : (document.getElementById(ref)?.textContent ?? "");
        }),
      );
    const clear = "rgba(0, 0, 0, 0)";
    const runtime = await fills("runtime");

    // With no target, only the table that opted in was shaded.
    assert.equal(await page.evaluate(() => document.documentElement.dataset["hooks"]), "hooks");
    // Nothing marked off reached the endpoint: not the margin or stock columns, and not the reference row.
    assert.equal(sent.length, 3);
    assert.deepEqual(
      sent
        .flatMap((body) => (JSON.parse(body) as { tables: (typeof phonesSent)[] }).tables)
        .find((t) => t.id === "hooks"),
      phonesSent,
      `${run}: the fourth table was not sent as the phones table alone`,
    );
    if (forced) {
      // The browser replaces author colors with the system's and drops gradients, so the page reads as unshaded.
      const system = await page.evaluate(() => {
        const { backgroundColor, color } = getComputedStyle(document.body);
        return { backgroundColor, color };
      });
      assert.ok(
        runtime.every((row) => row.slice(1).every((c) => c === system.backgroundColor)),
        `${run}: a shaded cell keeps its color`,
      );
      const text = await page.$$eval("#runtime tbody td", (cells) => cells.map((cell) => getComputedStyle(cell).color));
      assert.ok(
        text.every((c) => c === system.color),
        `${run}: a cell's text is not the system's text color`,
      );
      const bar = await page.$eval("#runtime thead th:nth-child(2)", (th) => getComputedStyle(th).backgroundImage);
      assert.doesNotMatch(bar, /gradient/, `${run}: the header keeps its gradient bar`);
    } else {
      const [rendered, global] = [await fills("server"), await fills("global")];
      // The name column is not shaded, and every other column is.
      assert.ok(
        runtime.every((row) => row[0] === clear),
        `${run}: the label column is shaded`,
      );
      assert.ok(
        runtime.every((row) => row.slice(1).every((c) => c !== clear)),
        `${run}: a measure is not shaded`,
      );
      assert.deepEqual(global, runtime, `${run}: the script-tag build differs from the module`);
      // The cheapest phone (row 3) and the dearest (row 1) are at opposite ends.
      assert.notEqual(runtime[3]![1], runtime[1]![1]);
      // Server rendering is told the page color; the browser reads it. On this page they agree.
      assert.deepEqual(rendered, runtime, `${run}: server-rendered colors differ from the browser's`);
      phoneFills[colorScheme] = runtime;
    }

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
    await page.screenshot({ path: `artifacts/example-${run.replace(" ", "-")}.png`, fullPage: true });
    if (forced) {
      // The card has no shadow and no fill of its own, so it takes a border. Its ramp would be an empty box.
      // Canvas and CanvasText are resolved by a probe in the card's shadow root, so both sides share its
      // color scheme. The palette behind those keywords differs between Chromium builds and platforms.
      const card = await page.evaluate(() => {
        const root = document.querySelector("[data-pd-card]")!.shadowRoot!;
        const el = root.querySelector(".card")!;
        const probe = document.createElement("div");
        probe.style.cssText = "background: Canvas; color: CanvasText";
        root.append(probe);
        const system = getComputedStyle(probe);
        const expected = { backgroundColor: system.backgroundColor, color: system.color };
        probe.remove();
        const { backgroundColor, color, borderTopStyle } = getComputedStyle(el);
        const ramp = getComputedStyle(el.querySelector(".ramp")!).display;
        return { colors: { backgroundColor, color }, expected, borderTopStyle, ramp };
      });
      assert.deepEqual(
        { colors: card.colors, borderTopStyle: card.borderTopStyle, ramp: card.ramp },
        { colors: card.expected, borderTopStyle: "solid", ramp: "none" },
        `${run}: the card`,
      );
    }
    await page.mouse.move(0, 0);
    assert.equal(await openCard(), null, `${run}: the card stays open after the mouse leaves`);

    // The keyboard reaches each shaded header, and only those. The card opens on focus and closes on Escape.
    await page.setViewportSize({ width: 900, height: 400 });
    await page.keyboard.press("Tab");
    assert.equal(await focusedText(), "TH: Price");
    assert.match((await openCard()) ?? "", /^Price.*Lower is better/, `${run}: focus does not open the card`);
    await page.keyboard.press("Escape");
    assert.equal(await openCard(), null, `${run}: Escape does not close the card`);
    assert.equal(await focusedText(), "TH: Price", `${run}: Escape moved the focus`);
    await page.keyboard.press("Tab");
    assert.match((await openCard()) ?? "", /^Battery.*Higher is better/);
    // The next table is below the fold. Focus scrolls to its header, and the card stays with the header.
    await page.focus("#runtime thead th:nth-child(5)");
    await page.keyboard.press("Tab");
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const followed = await page.evaluate(() => {
      const header = document.activeElement!;
      const open = Array.from(document.querySelectorAll("[data-pd-card]"), (host) =>
        host.shadowRoot?.querySelector<HTMLElement>(".card.open"),
      ).find((card) => card != null);
      return {
        table: header.closest("table")?.id,
        scrolled: scrollY > 0,
        gap: open == null ? null : Math.round(parseFloat(open.style.top) - header.getBoundingClientRect().bottom),
      };
    });
    assert.deepEqual(followed, { table: "global", scrolled: true, gap: 8 }, `${run}: the card after a scroll`);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    assert.equal(await openCard(), null, `${run}: the card stays open after focus leaves`);

    // A screen reader gets the legend as the header's description. The text is not rendered.
    assert.deepEqual(await headerAttributes("runtime").then((all) => all.map(([tabindex]) => tabindex)), [
      null,
      "0",
      "0",
      "0",
      "0",
    ]);
    assert.deepEqual(await descriptions("runtime"), DESCRIPTIONS, `${run}: the header descriptions`);
    assert.equal(
      await page.$$eval("[data-pd-description]", (els) => els.filter((el) => el.getClientRects().length > 0).length),
      0,
      `${run}: a description takes space`,
    );
    const accessibility = await page.context().newCDPSession(page);
    const { nodes } = await accessibility.send("Accessibility.getFullAXTree");
    const announced = nodes
      .filter((node) => node.role?.value === "columnheader" && node.name?.value === "Price")
      .map((node) => node.description?.value ?? null);
    // The second table is shaded on the server, without the library's script.
    assert.deepEqual(
      announced,
      [DESCRIPTIONS[1], null, DESCRIPTIONS[1], DESCRIPTIONS[1]],
      `${run}: the computed descriptions`,
    );
    assert.ok(
      nodes.every((node) => node.ignored || !String(node.name?.value ?? "").startsWith("Shaded")),
      `${run}: a description is also read as content`,
    );

    // A header with a control in it, or with attributes of its own, keeps them.
    await page.evaluate(async () => {
      const header = (n: number) => document.querySelector<HTMLElement>(`#global thead th:nth-child(${n})`)!;
      window.PracticalData.unshade("#global");
      header(2).innerHTML = "<button>Price</button>";
      header(3).setAttribute("tabindex", "-1");
      header(4).setAttribute("aria-describedby", "note");
      await window.PracticalData.shade("#global", { endpoint: "/api/shade" });
    });
    const kept = await headerAttributes("global");
    assert.deepEqual(
      kept.map(([tabindex]) => tabindex),
      [null, null, "-1", "0", "0"],
      `${run}: tabindex with a control or an author's value`,
    );
    assert.match(kept[3]![1] ?? "", /^note pd-legend-\d+$/, `${run}: the author's description is not kept first`);
    await page.focus("#runtime thead th:nth-child(5)");
    await page.keyboard.press("Tab");
    assert.equal(await focusedText(), "BUTTON: Price");
    assert.match((await openCard()) ?? "", /^Price/, `${run}: focus on a sort button does not open the card`);
    // A header the author took out of the tab order is skipped.
    await page.keyboard.press("Tab");
    assert.match((await openCard()) ?? "", /^Weight/);

    // Unshading leaves no trace: no inline style, no marker, no attribute, no description, and the cells back to their own background.
    await page.evaluate(() => window.PracticalData.unshade("#global"));
    assert.equal(await page.locator("#global [style], #global[data-pd-shaded]").count(), 0, "unshade left a trace");
    // With forced colors a cell with no background reads as the system's, fully transparent.
    const unshaded = runtime[0]![0]!;
    assert.match(unshaded, forced ? /, 0\)$/ : /^rgba\(0, 0, 0, 0\)$/);
    assert.ok(
      (await fills("global")).every((row) => row.every((c) => c === unshaded)),
      `${run}: unshade left a background`,
    );
    assert.equal(await openCard(), null, `${run}: unshade left the card open`);
    assert.deepEqual(
      await headerAttributes("global"),
      [
        [null, null],
        [null, null],
        ["-1", null],
        [null, "note"],
        [null, null],
      ],
      `${run}: unshade left or lost a header attribute`,
    );
    /** The ids of the description elements on the page, and the ids that headers of the first and fourth tables refer to. */
    const left = () =>
      page.evaluate(() => ({
        descriptions: Array.from(document.querySelectorAll("[data-pd-description]"), (el) => el.id).sort(),
        referenced: Array.from(document.querySelectorAll(":is(#runtime, #hooks) [aria-describedby]"), (el) =>
          el.getAttribute("aria-describedby"),
        ).sort(),
      }));
    // The first and fourth tables are still shaded, and their four descriptions each are the only ones left.
    const afterGlobal = await left();
    assert.equal(afterGlobal.descriptions.length, 8, `${run}: unshade left a description`);
    assert.deepEqual(afterGlobal.descriptions, afterGlobal.referenced);

    // The fourth table: `data-pd` attributes in the markup.
    /** The columns of the fourth table that are also in the first: all but margin (2) and stock (6). */
    const KEPT = [0, 1, 3, 4, 5];
    const hooks = await fills("hooks");
    assert.equal(hooks.length, 6);
    if (!forced) {
      assert.ok(
        hooks.every((row) => row[2] === clear && row[6] === clear),
        `${run}: an excluded column is shaded`,
      );
      assert.ok(
        hooks[5]!.every((c) => c === clear),
        `${run}: the excluded row is shaded`,
      );
      assert.ok(
        hooks.slice(0, 5).every((row) => KEPT.slice(1).every((c) => row[c] !== clear)),
        `${run}: a measure beside an excluded column is not shaded`,
      );
      // The table names its own palette, so its colors are not the first table's.
      assert.notEqual(hooks[3]![1], runtime[3]![1], `${run}: data-pd-palette was ignored`);
    }
    // An excluded column's header and cells get nothing at all: no style, no tabindex, no description.
    assert.equal(
      await page
        .locator("#hooks :is(th, td):is(:nth-child(3), :nth-child(7)):is([style], [tabindex], [aria-describedby])")
        .count(),
      0,
      `${run}: an excluded column was touched`,
    );
    assert.equal(await page.locator("#hooks tr[data-pd] [style]").count(), 0, `${run}: the excluded row was touched`);
    // The four shaded headers carry the gradient bar. The one marked data-pd-legend="off" (weight)
    // is not in the tab order, but it keeps its description: the attribute turns off the card,
    // and the description is how a screen reader user learns that the column is shaded.
    assert.equal(await page.locator("#hooks thead th[style]").count(), 4);
    assert.deepEqual(
      (await headerAttributes("hooks")).map(([tabindex]) => tabindex),
      [null, "0", null, "0", null, "0", null],
      `${run}: the tab order of the fourth table`,
    );
    assert.deepEqual(
      await descriptions("hooks"),
      [null, DESCRIPTIONS[1], null, DESCRIPTIONS[2], DESCRIPTIONS[3], DESCRIPTIONS[4], null],
      `${run}: the header descriptions of the fourth table`,
    );
    // The keyboard goes from battery to camera score, past weight.
    await page.focus("#hooks thead th:nth-child(4)");
    await page.keyboard.press("Tab");
    assert.equal(await focusedText(), "TH: Camera score", `${run}: a header with no legend takes focus`);
    assert.match((await openCard()) ?? "", /^Camera score/);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    // The mouse opens a legend on battery and none on weight.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.hover("#hooks thead th:nth-child(4)");
    assert.match((await openCard()) ?? "", /^Battery/, `${run}: hover does not open the card`);
    await page.hover("#hooks thead th:nth-child(5)");
    assert.equal(await openCard(), null, `${run}: a legend opened under data-pd-legend="off"`);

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
    assert.equal(
      await page.locator("#hooks :is([style], [tabindex], [aria-describedby]), #hooks[data-pd-shaded]").count(),
      0,
      `${run}: unshade left a trace`,
    );
    assert.deepEqual(await authored(), [
      "table data-pd=",
      "table data-pd-palette=teal",
      "col data-pd=off",
      "th data-pd=off",
      "th data-pd-legend=off",
      "tr data-pd=off",
    ]);
    // The first table has no data-pd, so it is still shaded, and only its descriptions are left.
    assert.equal(await page.locator("#runtime[data-pd-shaded]").count(), 1, `${run}: unshade() cleared a table`);
    const afterHooks = await left();
    assert.equal(afterHooks.descriptions.length, 4, `${run}: unshade() left a description`);
    assert.deepEqual(afterHooks.descriptions, afterHooks.referenced);

    // With the default palette the kept cells have the first table's colors. So the judged
    // column indexes landed on the right columns, and the excluded row did not stretch a range.
    const again = await page.evaluate(async () => {
      document.querySelector("#hooks")!.removeAttribute("data-pd-palette");
      return (await window.PracticalData.shade("#hooks", { endpoint: "/api/shade" })).judgment;
    });
    if (!forced)
      assert.deepEqual(
        (await fills("hooks")).slice(0, 5).map((row) => KEPT.map((c) => row[c])),
        runtime,
        `${run}: the kept columns are not shaded as the same table without the excluded parts`,
      );

    // One excluded cell reads as blank and stays unpainted, also under a judgment made while it had a value.
    const cell = await page.evaluate(async (judgment) => {
      document.querySelector("#hooks tbody tr:nth-child(4) td:nth-child(2)")!.setAttribute("data-pd", "off");
      await window.PracticalData.shade("#hooks", { judgment });
      return window.PracticalData.snapshot("#hooks")[0]?.rows[3];
    }, again);
    assert.deepEqual(cell, ["Nothing 4", "", "33 h", "190 g", "128"]);
    assert.deepEqual(
      await page.$$eval("#hooks tbody tr:nth-child(-n + 5) td:nth-child(2)", (cells) =>
        cells.map((td) => td.hasAttribute("style")),
      ),
      [true, true, true, false, true],
      `${run}: an excluded cell is painted, or one beside it is not`,
    );

    // A legend writes its ends the way the cells write theirs: the same decimals, and the unit as close.
    await page.evaluate(async (judgment) => {
      for (const td of document.querySelectorAll("#hooks tbody td:nth-child(4)"))
        td.textContent = (td.textContent ?? "").replace(" h", ".0h");
      await window.PracticalData.shade("#hooks", { judgment });
    }, again);
    assert.equal(
      (await descriptions("hooks"))[3],
      "Shaded: higher is better, linear scale, from 24.0h to 33.0h.",
      `${run}: the ends of a legend are not written as the cells are`,
    );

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
    // No request of the whole run carried excluded text, the later reshades included.
    assert.equal(sent.length, 5);
    for (const body of sent) assert.doesNotMatch(body, EXCLUDED, `${run}: excluded text was sent to the endpoint`);
    assert.deepEqual(errors, [], `${run}: the page logged errors`);
    await page.close();
    console.log(`✓ ${run}`);
  }

  // The checks below run once, on a page of their own, with tables they add to it.
  const page = await browser.newPage({ viewport: { width: 900, height: 1100 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  /** The body of every request to an endpoint. */
  const sent: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) sent.push(request.postData() ?? "");
  });
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForFunction(() => {
    const d = document.documentElement.dataset;
    return d["runtime"] === "done" && d["global"] === "done" && d["hooks"] !== undefined;
  });
  sent.length = 0;
  const add = (html: string) =>
    page.evaluate((markup) => document.querySelector("main")!.insertAdjacentHTML("beforeend", markup), html);
  const cells = (tag: string, row: readonly string[]) => row.map((text) => `<${tag}>${text}</${tag}>`).join("");
  /** The phones table as markup, with an id of its own. */
  const phonesHtml = (id: string) =>
    `<table id="${id}"><caption>${phonesSent.title}</caption><thead><tr>${cells("th", phonesSent.headers)}</tr></thead>` +
    `<tbody>${phonesSent.rows.map((row) => `<tr>${cells("td", row)}</tr>`).join("")}</tbody></table>`;

  // Text is read as the author wrote it, whatever `text-transform` does to its case on screen.
  await add(
    `<style>
      :is(#cased, #quirks) :is(th, caption) { text-transform: uppercase; }
      :is(#cased, #quirks) td { text-transform: capitalize; }
      #quirks .narrow { display: none; }
    </style>` +
      phonesHtml("cased") +
      // What the extractor relies on `innerText` for: hidden sort keys, line breaks, blocks, and hidden cells.
      `<table id="quirks">
        <caption>Lines <span style="display: none">sorted </span>ridden</caption>
        <thead><tr>
          <th>Line<br />name</th>
          <th>Weekday riders<sup><a href="#note">[1]</a></sup></th>
          <th><button>Fare</button></th>
          <th class="narrow">Short name</th>
          <th>Straße <span style="visibility: hidden">▲</span></th>
        </tr></thead>
        <tbody>
          <tr>
            <td><div>north</div><div>line</div></td>
            <td><span style="display: none">0042</span>42 thousand</td>
            <td>$2<sup>a</sup></td>
            <td class="narrow">n</td>
            <td>hauptstraße</td>
          </tr>
          <tr>
            <td>east line</td>
            <td><span style="display: none">0007</span>7 thousand</td>
            <td>$3</td>
            <td class="narrow">e</td>
            <td>am ring</td>
          </tr>
          <tr>
            <td>iPhone line</td>
            <td><span style="display: none">0019</span>19 thousand</td>
            <td>$4</td>
            <td class="narrow">i</td>
            <td>o'neil-weg</td>
          </tr>
        </tbody>
      </table>`,
  );
  // The page does show the transformed text, so the check below is not vacuous.
  assert.equal(await page.locator("#cased thead th:nth-child(2)").innerText(), "PRICE");
  assert.equal(await page.locator("#cased tbody tr:nth-child(2) td:first-child").innerText(), "IPhone 18");
  const [cased, quirks] = await page.evaluate(() => window.PracticalData.snapshot("#cased, #quirks"));
  assert.deepEqual(cased, { ...phonesSent, id: "cased" }, "text-transform changed the text that is read");
  assert.deepEqual(
    quirks,
    {
      id: "quirks",
      title: "Lines ridden",
      headers: ["Line name", "Weekday riders", "Fare", "", "Straße"],
      rows: [
        ["north line", "42 thousand", "$2", "", "hauptstraße"],
        ["east line", "7 thousand", "$3", "", "am ring"],
        ["iPhone line", "19 thousand", "$4", "", "o'neil-weg"],
      ],
    },
    "hidden text, line breaks, footnote marks or hidden cells are read differently",
  );
  // The model is sent the authored text, so the recorded answers match, and the legend names the column as written.
  await page.evaluate(() => window.PracticalData.shade("#cased", { endpoint: "/api/shade" }));
  assert.deepEqual((JSON.parse(sent[0] ?? "{}") as { tables?: unknown[] }).tables, [{ ...phonesSent, id: "cased" }]);
  await page.locator("#cased").scrollIntoViewIfNeeded();
  await page.hover("#cased thead th:nth-child(2)");
  const legend = await page.waitForFunction(() =>
    Array.from(document.querySelectorAll("[data-pd-card]"), (host) => host.shadowRoot?.querySelector(".card.open"))
      .find((card) => card != null)
      ?.textContent?.trim(),
  );
  assert.match(
    String(await legend.jsonValue()),
    /^Price.*Lower is better/,
    "the legend does not name the column as its author wrote it",
  );
  await page.mouse.move(0, 0);
  console.log("✓ authored text");

  // A handle from `shade` undoes its own paint and no later one.
  await add(phonesHtml("twice"));
  const handles = await page.evaluate(async () => {
    const { shade, unshade } = window.PracticalData;
    const table = document.querySelector<HTMLTableElement>("#twice")!;
    const state = () =>
      `${table.dataset["pdShaded"] ?? "unshaded"}, ${table.querySelectorAll("[style]").length} styled`;
    const first = await shade(table, { endpoint: "/api/shade" });
    const second = await shade(table, { judgment: first.judgment });
    first.unshade();
    const afterStale = state();
    second.unshade();
    const afterOwn = state();
    // The function for a target still removes whatever is there, and a handle used after it does nothing.
    const third = await shade(table, { judgment: first.judgment });
    unshade("#twice");
    const afterGlobal = state();
    third.unshade();
    return { afterStale, afterOwn, afterGlobal, judgment: first.judgment };
  });
  // Four shaded headers and four shaded cells in each of five rows.
  assert.deepEqual(
    { ...handles, judgment: null },
    {
      afterStale: "columns, 24 styled",
      afterOwn: "unshaded, 0 styled",
      afterGlobal: "unshaded, 0 styled",
      judgment: null,
    },
    "a handle removed a later call's shading, or left its own",
  );

  // A call that is still waiting for its endpoint when a later call paints leaves that table to the later call.
  const late = await page.evaluate(async (judgment) => {
    const { shade } = window.PracticalData;
    const [twice, cased] = ["#twice", "#cased"].map((id) => document.querySelector<HTMLTableElement>(id)!);
    const fill = () => getComputedStyle(twice!.querySelector("tbody td:nth-child(2)")!).backgroundColor;
    // The endpoint here is a stand-in that answers when it is told to, with the first judgment for both tables.
    const { fetch } = window;
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const both = { ...judgment, tables: ["twice", "cased"].map((id) => ({ ...judgment.tables[0]!, id })) };
    window.fetch = async () => {
      await held;
      return Response.json(both);
    };
    const slow = shade([twice!, cased!], { endpoint: "/api/held", palette: "vivid" });
    const quick = await shade(twice!, { judgment });
    const before = fill();
    release();
    const answered = await slow;
    window.fetch = fetch;
    const after = fill();
    answered.unshade();
    return {
      kept: before === after,
      // The slow call asked about both tables, and painted the one that no later call took.
      judged: answered.judgment.tables.map((t) => t.id),
      painted: answered.tables.map((t) => t.id),
      twice: twice!.dataset["pdShaded"] ?? "unshaded",
      cased: cased!.dataset["pdShaded"] ?? "unshaded",
      quick: quick.tables.map((t) => t.id),
    };
  }, handles.judgment);
  assert.deepEqual(
    late,
    {
      kept: true,
      judged: ["twice", "cased"],
      painted: ["cased"],
      twice: "columns",
      cased: "unshaded",
      quick: ["twice"],
    },
    "a call that was answered late painted over a later call, or its handle removed the later call's shading",
  );
  console.log("✓ handles");

  // `repaint` paints a handle's tables again from the judgment it has, with the page's colors as they are now.
  /** The background of every body cell of the table the checks shade twice. */
  const fills = () =>
    page.$$eval("#twice tbody tr", (rows) =>
      rows.map((row) => Array.from(row.children, (cell) => getComputedStyle(cell).backgroundColor)),
    );
  const requests = sent.length;
  await page.evaluate(async (judgment) => {
    window.kept = await window.PracticalData.shade("#twice", { judgment });
  }, handles.judgment);
  assert.deepEqual(await fills(), phoneFills.light);
  await page.emulateMedia({ colorScheme: "dark" });
  const stale = await fills();
  await page.evaluate(() => window.kept!.repaint());
  assert.notDeepEqual(stale, phoneFills.dark, "the fills followed the theme without a repaint");
  assert.deepEqual(await fills(), phoneFills.dark, "a repaint did not read the page's new colors");
  // A palette given to `repaint` stays for the repaints after it. The table's own attribute is ahead of both.
  const palettes = await page.evaluate(() => {
    const table = document.querySelector<HTMLTableElement>("#twice")!;
    const fill = () => getComputedStyle(table.querySelector("tbody tr:nth-child(4) td:nth-child(2)")!).backgroundColor;
    const calm = fill();
    window.kept!.repaint({ palette: "vivid" });
    const vivid = fill();
    window.kept!.repaint();
    const kept = fill();
    table.dataset["pdPalette"] = "teal";
    window.kept!.repaint({ palette: "calm" });
    const teal = fill();
    delete table.dataset["pdPalette"];
    window.kept!.repaint();
    return {
      vivid: vivid !== calm,
      kept: kept === vivid,
      teal: teal !== calm && teal !== vivid,
      back: fill() === calm,
    };
  });
  assert.deepEqual(palettes, { vivid: true, kept: true, teal: true, back: true }, "the palette of a repaint");
  // The table is not read again. A repaint colors the cells that `shade` read by the values the judgment
  // has, so new text changes nothing, a new row stays plain, and a removed row is no error.
  const changed = await page.evaluate(() => {
    const body = document.querySelector<HTMLTableSectionElement>("#twice tbody")!;
    body.rows[3]!.cells[1]!.textContent = "$9,999";
    body.append(body.rows[0]!.cloneNode(true));
    body.rows[5]!.removeAttribute("style");
    for (const cell of body.rows[5]!.cells) cell.removeAttribute("style");
    const removed = body.rows[4]!;
    removed.remove();
    window.kept!.repaint();
    const added = body.rows[4]!;
    return {
      added: added.querySelectorAll("[style]").length,
      descriptions: document.querySelectorAll("#twice [aria-describedby]").length,
    };
  });
  assert.deepEqual(changed, { added: 0, descriptions: 4 });
  assert.deepEqual((await fills()).slice(0, 4), phoneFills.dark!.slice(0, 4), "a repaint read the table again");
  // A handle whose paint is gone does not repaint: after a later call shaded the table, and after its own unshade.
  const superseded = await page.evaluate(async (judgment) => {
    const table = document.querySelector<HTMLTableElement>("#twice")!;
    const fill = () => getComputedStyle(table.querySelector("tbody td:nth-child(2)")!).backgroundColor;
    const later = await window.PracticalData.shade(table, { judgment, palette: "vivid" });
    const before = fill();
    window.kept!.repaint({ palette: "teal" });
    const untouched = fill() === before;
    // A repaint is the handle's own paint, so its unshade still removes it.
    later.repaint({ palette: "earth" });
    const repainted = fill() !== before;
    later.unshade();
    const cleared = table.querySelectorAll("[style]").length;
    later.repaint();
    window.kept!.repaint();
    return { untouched, repainted, cleared, after: table.dataset["pdShaded"] ?? "unshaded" };
  }, handles.judgment);
  assert.deepEqual(
    superseded,
    { untouched: true, repainted: true, cleared: 0, after: "unshaded" },
    "a handle repainted a table it no longer shades",
  );
  assert.equal(sent.length, requests, "a repaint asked the endpoint");
  await page.emulateMedia({ colorScheme: "light" });
  console.log("✓ repaint");

  // The script-tag build lists the palettes and gives a picker their colors.
  const exported = await page.evaluate(() => {
    const { DEFAULT_PALETTE, PALETTES, isPaletteId, paletteStops } = window.PracticalData;
    return {
      ids: Object.keys(PALETTES),
      calm: PALETTES.calm,
      fallback: DEFAULT_PALETTE,
      known: [isPaletteId("teal"), isPaletteId("neon"), isPaletteId(undefined)],
      stops: paletteStops("calm"),
      dark: paletteStops("calm", "dark").length,
      // The bar on the header of the first table's battery column, where higher is better.
      bar: getComputedStyle(document.querySelector("#runtime thead th:nth-child(3)")!).backgroundImage,
    };
  });
  assert.deepEqual(
    { ...exported, stops: null, bar: null },
    {
      ids: ["brewer", "calm", "earth", "vivid", "teal", "colorblind"],
      calm: { label: "Calm", note: "Rose and green; middling values stay plain" },
      fallback: "calm",
      known: [true, false, false],
      stops: null,
      dark: 9,
      bar: null,
    },
    "the palettes on the global",
  );
  // A swatch drawn from `paletteStops` has the colors the page was painted with.
  assert.deepEqual(exported.stops, exported.bar.match(/rgb\(\d+, \d+, \d+\)/g), "a swatch differs from a header's bar");
  console.log("✓ palettes");

  // `root` limits a selector, and the default targets, to one part of the page.
  // A selector that finds no table warns once, because the call otherwise does nothing and says nothing.
  const scoped = await page.evaluate(async (judgment) => {
    const { shade, unshade } = window.PracticalData;
    const source = document.querySelector<HTMLTableElement>("#twice")!;
    unshade(source);
    const section = (id: string) => {
      const el = document.createElement("section");
      const table = source.cloneNode(true) as HTMLTableElement;
      table.id = id;
      table.setAttribute("data-pd", "");
      el.append(table);
      document.body.append(el);
      return el;
    };
    const [a, b] = [section("root-a"), section("root-b")];
    const judged = judgment.tables.find((t) => t.id === "twice")!;
    const both = {
      ...judgment,
      tables: [
        { ...judged, id: "root-a" },
        { ...judged, id: "root-b" },
      ],
    };
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.join(" "));
    const inA = await shade({ judgment: both, root: a });
    const state = (el: Element) => ("pdShaded" in el.querySelector("table")!.dataset ? "shaded" : "unshaded");
    const afterA = { tables: inA.tables.map((t) => t.id), a: state(a), b: state(b), warnings: warnings.length };
    unshade("table", b);
    const stillA = state(a);
    unshade(undefined, a);
    const empty = document.createElement("div");
    await shade({ judgment: both, root: empty });
    await shade("#no-such-table", { judgment: both });
    await shade([], { judgment: both });
    console.warn = warn;
    a.remove();
    b.remove();
    return { afterA, stillA, cleared: state(a), warnings };
  }, handles.judgment);
  assert.deepEqual(
    { ...scoped, warnings: scoped.warnings.length },
    {
      afterA: { tables: ["root-a"], a: "shaded", b: "unshaded", warnings: 0 },
      stillA: "shaded",
      cleared: "unshaded",
      warnings: 2,
    },
    "shade and unshade inside a root",
  );
  assert.match(scoped.warnings[0]!, /table\[data-pd\]/, "the warning names the default selector");
  assert.match(scoped.warnings[1]!, /#no-such-table/, "the warning names the selector");
  console.log("✓ root");

  // An endpoint that fails rejects `shade` with the status and the reason. The provider's message stays on the server.
  const before = errors.length;
  const rejected = await page.evaluate(async () => {
    const { shade, ShadeError, FAILURES } = window.PracticalData;
    const table = document.querySelector<HTMLTableElement>("#twice")!;
    const rejections: unknown[] = [];
    for (const endpoint of ["/api/no-key", "/api/no-credit", "/api/bug", "/api/small", "/api/nowhere"])
      await shade(table, { endpoint }).then(
        () => rejections.push("shaded"),
        (e: unknown) =>
          rejections.push(
            e instanceof ShadeError && e instanceof Error
              ? { name: e.name, status: e.status, reason: e.reason ?? null, message: e.message }
              : String(e),
          ),
      );
    return { rejections, reasons: Object.keys(FAILURES), state: table.dataset["pdShaded"] ?? "unshaded" };
  });
  const LOG = "The server's log has the details.";
  assert.deepEqual(rejected, {
    rejections: [
      {
        name: "ShadeError",
        status: 502,
        reason: "auth",
        message: `practical-data: /api/no-key answered 502. The model's key is missing, or the provider refused it. ${LOG}`,
      },
      {
        name: "ShadeError",
        status: 502,
        reason: "bad_request",
        message: `practical-data: /api/no-credit answered 502. The provider turned the request down. The model name may be wrong, or the account out of credit. ${LOG}`,
      },
      { name: "ShadeError", status: 500, reason: null, message: `practical-data: /api/bug answered 500. ${LOG}` },
      {
        name: "ShadeError",
        status: 413,
        reason: null,
        message: "practical-data: /api/small answered 413: tables[0]: more than 2 rows.",
      },
      { name: "ShadeError", status: 404, reason: null, message: "practical-data: /api/nowhere answered 404." },
    ],
    reasons: ["auth", "rate_limited", "overloaded", "bad_request", "network", "decode"],
    state: "unshaded",
  });
  assert.deepEqual(logged, [
    "practical-data: /api/no-key 502 auth: The jev provider needs apiKey, the TypeSafe API key.",
    'practical-data: /api/no-credit 502 bad_request: openrouter 402: {"error":{"message":"This account is out of credit","code":402}}',
    "practical-data: /api/bug 500 internal: TypeError: fetch failed",
  ]);
  // The browser logs each failed request itself. Those lines are expected here.
  assert.ok(errors.slice(before).every((line) => line.startsWith("Failed to load resource")));
  errors.length = before;
  console.log("✓ failures");

  assert.deepEqual(errors, [], "the page logged errors");
  await page.close();
} finally {
  await browser.close();
  server.kill();
}
