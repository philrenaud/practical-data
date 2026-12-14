/**
 * Loads the example page in Chromium and checks that the three ways of
 * shading give the same colors. The model answers from test/recordings.
 * Screenshots go to artifacts/.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const PORT = 4174;
const server = spawn("node", ["examples/serve.ts"], {
  env: { ...process.env, PD_RECORDED: "1", PORT: String(PORT) },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise<void>((resolve, reject) => {
  server.stdout.once("data", () => resolve());
  server.once("exit", (code) => reject(new Error(`the example server exited with ${code}`)));
});

const browser = await chromium.launch();
try {
  await mkdir("artifacts", { recursive: true });
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 900, height: 1100 } });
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
    await page.evaluate(() =>
      (window as unknown as { PracticalData: { unshade: (target: string) => void } }).PracticalData.unshade("#global"),
    );
    assert.equal(await page.locator("#global [style], #global[data-pd-shaded]").count(), 0, "unshade left a trace");
    assert.ok((await fills("global")).every((row) => row.every((c) => c === clear)));
    assert.deepEqual(errors, [], `${colorScheme}: the page logged errors`);
    await page.close();
    console.log(`✓ ${colorScheme}`);
  }
} finally {
  await browser.close();
  server.kill();
}
