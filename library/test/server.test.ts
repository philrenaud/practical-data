import { test } from "node:test";
import assert from "node:assert/strict";
import { DecisionError, type DecisionModel, type Judgment } from "../src/index.ts";
import { createHandler, memoryCache } from "../src/server.ts";
import { laptops, recordedModel } from "./helpers.ts";

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://example.test/api/shade", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

/** A model that must not be reached. */
const unreachable: DecisionModel = {
  name: "none",
  evaluate: async () => assert.fail("the model was called"),
};

test("the handler judges posted tables and returns the judgment", async () => {
  const handle = createHandler({ model: recordedModel() });
  const response = await handle(post({ tables: [laptops] }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  const judgment = (await response.json()) as Judgment;
  const price = judgment.tables[0]!.encodings.find((e) => e.header === "Price");
  assert.equal(price?.polarity, "lower_is_better");
});

test("the handler answers only POST", async () => {
  const handle = createHandler({ model: unreachable });
  const response = await handle(new Request("https://example.test/api/shade"));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST, OPTIONS");
});

test("a body that is not a list of tables is a 400 that says what is wrong", async () => {
  const handle = createHandler({ model: unreachable });
  for (const [body, error] of [
    ["{not json", "body is not JSON"],
    [{}, "tables: expected a list"],
    [{ tables: [{ headers: ["a"], rows: "x" }] }, "tables[0].rows: expected a list of rows"],
    [{ tables: [{ headers: ["a", 2], rows: [] }] }, "tables[0].headers: expected a list of strings"],
    [
      { tables: [{ headers: ["a", "b"], rows: [["x", {}]] }] },
      "tables[0].rows[0][1]: expected a string, a number or null",
    ],
  ] as const) {
    const response = await handle(post(body));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
  }
});

test("tables over the limits are a 413, and the model is not called", async () => {
  const handle = createHandler({ model: unreachable, limits: { tables: 1, rows: 3, columns: 5, cellLength: 10 } });
  const table = { headers: ["a", "b"], rows: [["x", 1]] };
  const cases = [
    { tables: [table, table] },
    { tables: [{ ...table, rows: [table.rows[0], table.rows[0], table.rows[0], table.rows[0]] }] },
    { tables: [{ headers: ["a", "b", "c", "d", "e", "f"], rows: [] }] },
    { tables: [{ ...table, rows: [["a cell longer than ten characters", 1]] }] },
  ];
  for (const body of cases) assert.equal((await handle(post(body))).status, 413);
});

test("a body larger than the byte limit is a 413", async () => {
  const handle = createHandler({ model: unreachable, limits: { bytes: 64 } });
  assert.equal((await handle(post({ tables: [laptops] }))).status, 413);
});

test("with allowOrigin, other origins are refused and the allowed one gets CORS headers", async () => {
  const handle = createHandler({ model: recordedModel(), allowOrigin: ["https://shop.example"] });
  const refused = await handle(post({ tables: [laptops] }, { Origin: "https://evil.example" }));
  assert.equal(refused.status, 403);
  const allowed = await handle(post({ tables: [laptops] }, { Origin: "https://shop.example" }));
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://shop.example");
  assert.equal(allowed.headers.get("vary"), "Origin");
  const preflight = await handle(
    new Request("https://example.test/api/shade", { method: "OPTIONS", headers: { Origin: "https://shop.example" } }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-methods"), "POST, OPTIONS");
});

test("a model failure is a 502 with the reason and without the provider's message", async () => {
  const failing: DecisionModel = {
    name: "failing",
    evaluate: async () => {
      throw new DecisionError({ reason: "auth", message: "jev 401: key sk-secret is not valid" });
    },
  };
  const response = await createHandler({ model: failing })(post({ tables: [laptops] }));
  assert.equal(response.status, 502);
  const text = await response.text();
  assert.deepEqual(JSON.parse(text), { error: "model", reason: "auth" });
  assert.ok(!text.includes("sk-secret"));
});

test("memoryCache keeps the newest entries up to its size", async () => {
  const cache = memoryCache(2);
  const value = { model: "m", answers: {}, usage: { input_tokens: 1 } };
  await cache.set("a", value);
  await cache.set("b", value);
  await cache.get("a");
  await cache.set("c", value);
  assert.equal(await cache.get("b"), undefined);
  assert.deepEqual(await cache.get("a"), value);
  assert.deepEqual(await cache.get("c"), value);
});
