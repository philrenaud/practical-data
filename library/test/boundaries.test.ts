import { test } from "node:test";
import assert from "node:assert/strict";
import { check, findImports, type Exception, type SourceFile } from "../scripts/boundaries.ts";

const file = (path: string, ...imports: string[]): SourceFile => ({
  path,
  text: imports.map((specifier) => `import "${specifier}";`).join("\n"),
});
/** The rule each violation broke, in order. */
const rules = (files: readonly SourceFile[], exceptions: readonly Exception[] = []) =>
  check(files, exceptions).map((violation) => violation.rule);

test("finds imports, type imports, re-exports and dynamic imports", () => {
  const text = `
    import { a } from "./a.ts";
    import type { B } from "../b.ts";
    import {
      c,
      type D,
    } from "./c.ts";
    import "./side-effect.ts";
    export { e } from "./e.ts";
    export type { F } from "./f.ts";
    export * from "./g.ts";
    const h = await import("./h.ts");
    import { readFile } from "node:fs/promises";
    // import { no } from "./line-comment.ts";
    /* import { no } from "./block-comment.ts"; */
    export const important = "./not-an-import.ts";
  `;
  assert.deepEqual(findImports(text), [
    "./a.ts",
    "../b.ts",
    "./c.ts",
    "./side-effect.ts",
    "./e.ts",
    "./f.ts",
    "./g.ts",
    "./h.ts",
    "node:fs/promises",
  ]);
});

test("the layout the README describes passes", () => {
  assert.deepEqual(
    check([
      file("types.ts"),
      file("read/parse.ts", "../types.ts"),
      file("judge/judge.ts", "../read/parse.ts", "../types.ts", "./model.ts"),
      file("judge/model.ts"),
      file("color/scale.ts", "../read/parse.ts", "../judge/model.ts"),
      file("dom/paint.ts", "../color/scale.ts", "../read/parse.ts"),
      file("index.ts", "./judge/judge.ts", "./color/scale.ts"),
      file("server.ts", "./index.ts"),
      file("dom.ts", "./dom/paint.ts", "./index.ts"),
    ]),
    [],
  );
});

test("a folder cannot import from a later step", () => {
  const [violation, ...rest] = check([file("read/parse.ts", "../judge/model.ts"), file("judge/model.ts")]);
  assert.deepEqual(rest, []);
  assert.deepEqual(violation, {
    file: "read/parse.ts",
    specifier: "../judge/model.ts",
    rule: "later-step",
    message: "read/ comes before judge/, so it cannot import from it",
  });
  assert.deepEqual(rules([file("judge/judge.ts", "../color/scale.ts"), file("color/scale.ts")]), ["later-step"]);
  assert.deepEqual(rules([file("types.ts", "./read/parse.ts"), file("read/parse.ts")]), ["later-step"]);
});

test("a folder cannot import an entry point", () => {
  assert.deepEqual(rules([file("dom/paint.ts", "../index.ts"), file("index.ts")]), ["entry-point"]);
  assert.deepEqual(rules([file("read/parse.ts", "../dom.ts"), file("dom.ts")]), ["dom-only", "entry-point"]);
});

test("read, judge and color cannot import DOM code", () => {
  assert.deepEqual(rules([file("color/legend.ts", "../dom/card.ts"), file("dom/card.ts")]), ["dom-only", "later-step"]);
});

test("the entry points that run without a browser cannot reach DOM code", () => {
  const [violation, ...rest] = check([
    file("server.ts", "./index.ts"),
    file("index.ts", "./color/legend.ts"),
    file("color/legend.ts", "./helper.ts"),
    file("color/helper.ts", "../dom/card.ts"),
    file("dom/card.ts"),
  ]).filter((found) => found.rule === "reaches-dom");
  assert.equal(violation?.file, "index.ts");
  assert.equal(
    violation?.message,
    "index.ts runs without a browser but reaches DOM code: index.ts → color/legend.ts → color/helper.ts → dom/card.ts",
  );
  assert.equal(rest[0]?.file, "server.ts");
  assert.equal(rest.length, 1);
});

test("an import has to stay inside src and name a file that exists", () => {
  assert.deepEqual(rules([file("read/parse.ts", "../../scripts/build.ts")]), ["outside-src"]);
  assert.deepEqual(rules([file("read/parse.ts", "./missing.ts")]), ["missing"]);
});

test("a file outside the four folders has to be a known one", () => {
  assert.deepEqual(rules([file("util.ts")]), ["unplaced"]);
  assert.deepEqual(rules([file("paint/brush.ts")]), ["unplaced"]);
});

test("an exception allows one import and nothing else", () => {
  const files = [
    file("read/parse.ts", "../judge/model.ts", "../judge/order.ts"),
    file("judge/model.ts"),
    file("judge/order.ts"),
  ];
  const allowed = [{ file: "read/parse.ts", imports: "judge/model.ts", why: "A test." }];
  assert.deepEqual(
    check(files, allowed).map((violation) => violation.specifier),
    ["../judge/order.ts"],
  );
});

test("an exception that no longer applies is a violation", () => {
  const allowed = [{ file: "read/parse.ts", imports: "judge/model.ts", why: "A test." }];
  assert.deepEqual(rules([file("read/parse.ts"), file("judge/model.ts")], allowed), ["stale-exception"]);
});
