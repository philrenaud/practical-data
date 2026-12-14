/**
 * Builds dist/.
 *
 *  - ES modules and type declarations, one file for each source file, from
 *    the TypeScript compiler. Nothing is bundled, so the published code reads
 *    like the source and a bundler keeps only what an app imports.
 *  - dist/practical-data.global.js, the browser entry as one minified file
 *    for a <script> tag: `PracticalData.shade("table", { endpoint })`.
 *
 * Fails when the script-tag file is over its size budget.
 */
import { execFileSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

/** The most the script-tag file may weigh after gzip. Raise it only for a feature worth its bytes. */
const BUDGET_BYTES = 13_000;

await rm("dist", { recursive: true, force: true });
execFileSync("npx", ["--no", "--", "tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });

const file = "dist/practical-data.global.js";
await build({
  entryPoints: ["src/dom.ts"],
  outfile: file,
  bundle: true,
  format: "iife",
  globalName: "PracticalData",
  target: "es2022",
  minify: true,
  logLevel: "warning",
});

const size = gzipSync(await readFile(file)).byteLength;
console.log(`${file}: ${(size / 1000).toFixed(1)} kB gzipped, of a ${BUDGET_BYTES / 1000} kB budget`);
if (size > BUDGET_BYTES) {
  console.error("The script-tag build is over its size budget.");
  process.exit(1);
}
