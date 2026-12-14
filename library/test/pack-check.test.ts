import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPack, type PackedFile } from "../scripts/pack-check.ts";

const EXPORTS = {
  ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
  "./dom": { types: "./dist/dom.d.ts", default: "./dist/dom.js" },
};
const SOUND: readonly PackedFile[] = [
  { path: "LICENSE", text: "" },
  { path: "NOTICE.md", text: "" },
  { path: "README.md", text: "" },
  { path: "package.json", text: "{}" },
  { path: "dist/index.js", text: `export { read } from "./read/parse.js";` },
  { path: "dist/index.d.ts", text: `export { read } from "./read/parse.ts";` },
  { path: "dist/dom.js", text: `import { read } from "./read/parse.js";` },
  { path: "dist/dom.d.ts", text: `import type { Table } from "./index.js";` },
  { path: "dist/read/parse.js", text: "export const read = () => 1;" },
  { path: "dist/read/parse.d.ts", text: "export declare const read: () => number;" },
  { path: "dist/practical-data.global.js", text: "var PracticalData = {};" },
];
const without = (...paths: string[]) => SOUND.filter((file) => !paths.includes(file.path));
const withFile = (path: string, text = "") => [...SOUND, { path, text }];

test("a sound package has no problems", () => {
  assert.deepEqual(checkPack(EXPORTS, SOUND), []);
});

test("every file an export names has to be packed", () => {
  assert.deepEqual(checkPack(EXPORTS, without("dist/dom.js")), [
    `exports["./dom"].default names ./dist/dom.js, which is not in the package`,
  ]);
});

test("every export needs its type declarations", () => {
  assert.deepEqual(checkPack(EXPORTS, without("dist/dom.d.ts")), [
    `exports["./dom"].types names ./dist/dom.d.ts, which is not in the package`,
  ]);
  assert.deepEqual(checkPack({ ".": { default: "./dist/index.js" } }, SOUND), [
    `exports["."] has no "types" condition`,
  ]);
  assert.deepEqual(checkPack({ ".": "./dist/index.js" }, SOUND), [`exports["."] has no "types" condition`]);
  assert.deepEqual(checkPack({ ".": { default: "./dist/index.js", types: "./dist/index.d.ts" } }, SOUND), [
    `exports["."] has to list "types" first, or TypeScript ignores it`,
  ]);
  assert.deepEqual(checkPack({ ".": { types: "./dist/index.js", default: "./dist/index.js" } }, SOUND), [
    `exports["."].types names ./dist/index.js, which is not a .d.ts file`,
  ]);
});

test("a package with no exports is a problem", () => {
  assert.deepEqual(checkPack(undefined, SOUND), ["package.json has no exports"]);
});

test("tests, scripts, examples, recordings and sources stay out", () => {
  for (const path of [
    "test/index.test.ts",
    "test/recordings/abc.json",
    "scripts/build.ts",
    "examples/index.html",
    "dist/read/parse.test.js",
    "src/index.ts",
    "practical-data-0.1.0.tgz",
    "tsconfig.json",
  ]) {
    assert.deepEqual(checkPack(EXPORTS, withFile(path)), [`${path} should not be published`], path);
  }
});

test("the license, the notice and the README go in", () => {
  assert.deepEqual(checkPack(EXPORTS, without("LICENSE", "NOTICE.md")), [
    "LICENSE is not in the package",
    "NOTICE.md is not in the package",
  ]);
});

test("a relative import has to name a packed file", () => {
  assert.deepEqual(checkPack(EXPORTS, without("dist/read/parse.js")), [
    `dist/index.js imports "./read/parse.js", which is not in the package`,
    `dist/dom.js imports "./read/parse.js", which is not in the package`,
  ]);
  assert.deepEqual(checkPack(EXPORTS, without("dist/read/parse.d.ts")), [
    `dist/index.d.ts imports "./read/parse.ts", which has no .d.ts in the package`,
  ]);
  assert.deepEqual(checkPack(EXPORTS, withFile("dist/extra.js", `import "./read/parse.ts";`)), [
    `dist/extra.js imports "./read/parse.ts", which is not in the package`,
  ]);
});
