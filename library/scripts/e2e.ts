/**
 * Loads the example page in Chromium and checks that the three ways of
 * shading give the same colors, that a legend opens from the mouse and from
 * the keyboard, that each shaded header has its legend as a description, and
 * that unshading leaves no trace. Runs again with forced colors, where the
 * browser drops the shading. The model answers from test/recordings.
 * Screenshots go to artifacts/.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

declare global {
  interface Window {
    /** The script-tag build. */
    readonly PracticalData: {
      readonly shade: (target: string, options: { readonly endpoint: string }) => Promise<unknown>;
      readonly unshade: (target: string) => void;
    };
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

const DESCRIPTIONS = [
  null,
  "Shaded: lower is better, linear scale, from $549 to $899.",
  "Shaded: higher is better, linear scale, from 24 h to 33 h.",
  "Shaded: lower is better, linear scale, from 168 g to 212 g.",
  "Shaded: higher is better, linear scale, from 117 to 154.",
];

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
    await page.goto(`http://localhost:${PORT}/`);
    await page.waitForFunction(() => {
      const d = document.documentElement.dataset;
      return d["runtime"] === "done" && d["global"] === "done";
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
    const clear = "rgba(0, 0, 0, 0)";
    const runtime = await fills("runtime");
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
      const card = await page.evaluate(() => {
        const el = document.querySelector("[data-pd-card]")!.shadowRoot!.querySelector(".card")!;
        const { backgroundColor, color, borderTopStyle } = getComputedStyle(el);
        const ramp = getComputedStyle(el.querySelector(".ramp")!).display;
        const page = getComputedStyle(document.body);
        return { readable: backgroundColor === page.backgroundColor && color === page.color, borderTopStyle, ramp };
      });
      assert.deepEqual(card, { readable: true, borderTopStyle: "solid", ramp: "none" }, `${run}: the card`);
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
    const described = await page.$$eval("#runtime thead th", (headers) =>
      headers.map((th) => {
        const id = th.getAttribute("aria-describedby");
        return id === null ? null : (document.getElementById(id)?.textContent ?? "");
      }),
    );
    assert.deepEqual(described, DESCRIPTIONS, `${run}: the header descriptions`);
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
    assert.deepEqual(announced, [DESCRIPTIONS[1], null, DESCRIPTIONS[1]], `${run}: the computed descriptions`);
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
    // The first table is still shaded, and its four descriptions are the only ones left.
    const left = await page.evaluate(() => ({
      descriptions: Array.from(document.querySelectorAll("[data-pd-description]"), (el) => el.id).sort(),
      referenced: Array.from(document.querySelectorAll("#runtime [aria-describedby]"), (el) =>
        el.getAttribute("aria-describedby"),
      ).sort(),
    }));
    assert.equal(left.descriptions.length, 4, `${run}: unshade left a description`);
    assert.deepEqual(left.descriptions, left.referenced);
    assert.deepEqual(errors, [], `${run}: the page logged errors`);
    await page.close();
    console.log(`✓ ${run}`);
  }
} finally {
  await browser.close();
  server.kill();
}
