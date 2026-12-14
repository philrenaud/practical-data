import { test } from "node:test";
import assert from "node:assert/strict";
import { DecisionError, modelFromConfig, type DecisionModel, type Judgment } from "../src/index.ts";
import { createHandler, memoryCache, type HandlerFailure } from "../src/server.ts";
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

/** A model whose every request fails with `error`. */
const failing = (error: unknown): DecisionModel => ({
  name: "failing",
  evaluate: async () => {
    throw error;
  },
});

/** A model that fails for the table titled `title` and answers from the recordings for the others. */
const failingFor = (title: string, error: DecisionError): DecisionModel => {
  const recorded = recordedModel();
  return {
    name: recorded.name,
    evaluate: async (request, signal) => {
      if (JSON.stringify(request.state).includes(title)) throw error;
      return recorded.evaluate(request, signal);
    },
  };
};

/** Runs `run` with `console.error` replaced, and returns the lines it logged. */
const logged = async (run: () => Promise<unknown>): Promise<string[]> => {
  const lines: string[] = [];
  const { error } = console;
  console.error = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    await run();
  } finally {
    console.error = error;
  }
  return lines;
};

/** Collects what a handler passes to `onError`. */
const collector = () => {
  const failures: HandlerFailure[] = [];
  return { failures, onError: (failure: HandlerFailure) => void failures.push(failure) };
};

test("a model failure is a 502 with the reason and without the provider's message", async () => {
  const error = new DecisionError({ reason: "auth", message: "jev 401: key sk-secret is not valid" });
  const { failures, onError } = collector();
  const response = await createHandler({ model: failing(error), onError })(post({ tables: [laptops] }));
  assert.equal(response.status, 502);
  const text = await response.text();
  assert.deepEqual(JSON.parse(text), { error: "model", reason: "auth" });
  assert.ok(!text.includes("sk-secret"));
  assert.equal(failures.length, 1);
  const [failure] = failures;
  assert.equal(failure!.status, 502);
  assert.equal(failure!.reason, "auth");
  assert.equal(failure!.message, "jev 401: key sk-secret is not valid");
  assert.equal(failure!.table, undefined);
  assert.equal(failure!.error, error);
  assert.equal(failure!.request.url, "https://example.test/api/shade");
});

test("every kind of model failure is a 502 that names its reason, and is logged once", async () => {
  for (const [reason, message] of [
    ["auth", "openrouter 401: No auth credentials found"],
    ["bad_request", 'openrouter 402: {"error":{"message":"This account is out of credit","code":402}}'],
    ["bad_request", 'jev 422: {"detail":"questions must be an object of 1..16 questions"}'],
    ["rate_limited", "jev 429: slow down"],
    ["overloaded", "jev 529: overloaded"],
    ["network", "TypeError: fetch failed"],
    ["decode", "unexpected response shape"],
  ] as const) {
    let response: Response | undefined;
    const lines = await logged(async () => {
      response = await createHandler({ model: failing(new DecisionError({ reason, message })) })(
        post({ tables: [laptops] }),
      );
    });
    assert.equal(response!.status, 502);
    assert.deepEqual(await response!.json(), { error: "model", reason });
    assert.deepEqual(lines, [`practical-data: /api/shade 502 ${reason}: ${message}`]);
  }
});

test("with onError, the handler does not log", async () => {
  const error = new DecisionError({ reason: "overloaded", message: "jev 529" });
  const lines = await logged(() =>
    createHandler({ model: failing(error), onError: () => undefined })(post({ tables: [laptops] })),
  );
  assert.deepEqual(lines, []);
});

test("the logged message leaves out table text that the provider echoes, and is one short line", async () => {
  const table = {
    id: "staff",
    title: "Salaries by team",
    headers: ["Name", "Team", "Salary"],
    rows: [
      ["Ada Okafor", "Platform", "$184,000"],
      ["Bo Lindqvist", "Search", "$171,500"],
      ['Cy "Ace" Marsh', "Search", 99250],
    ],
  };
  const echo = JSON.stringify({ title: table.title, headers: table.headers, rows: table.rows });
  const error = new DecisionError({
    reason: "bad_request",
    message: `jev 422: state is not valid\nfor ADA OKAFOR: ${echo} ${"x".repeat(600)}`,
  });
  const { failures, onError } = collector();
  const handle = createHandler({ model: failing(error), onError });
  await handle(post({ tables: [table], title: "Payroll, March" }));
  const lines = await logged(() => createHandler({ model: failing(error) })(post({ tables: [table] })));
  assert.equal(lines.length, 1);
  for (const line of [failures[0]!.message, lines[0]!]) {
    assert.match(line, /jev 422: state is not valid for \[table text\]/);
    for (const secret of ["Okafor", "OKAFOR", "Lindqvist", "Ace", "Marsh", "184,000", "171,500", "99250", "Salar"])
      assert.ok(!line.includes(secret), `the line holds ${secret}`);
    assert.ok(!line.includes("\n"));
    assert.ok(line.length <= 400, `the line is ${line.length} characters`);
    assert.ok(line.endsWith("…"));
  }
  // The error itself is passed as it was thrown, for an operator who wants all of it.
  assert.equal(failures[0]!.error, error);
});

test("a provider's word that is also a header is replaced, and a longer word that holds it is kept", async () => {
  const error = new DecisionError({ reason: "bad_request", message: "jev 404: model jev-9 is not one of the models" });
  const { failures, onError } = collector();
  await createHandler({ model: failing(error), onError })(post({ tables: [laptops] }));
  assert.equal(failures[0]!.message, "jev 404: [table text] jev-9 is not one of the models");
});

test("the log line has no request header and no key", async () => {
  const error = new DecisionError({ reason: "auth", message: "jev 401: unauthorized" });
  const lines = await logged(() =>
    createHandler({ model: failing(error) })(
      post({ tables: [laptops] }, { Authorization: "Bearer sk-visitor", Cookie: "session=abc123" }),
    ),
  );
  assert.deepEqual(lines, ["practical-data: /api/shade 502 auth: jev 401: unauthorized"]);
});

test("a model given as a function is made on the first request that needs it, and kept", async () => {
  let made = 0;
  const handle = createHandler({
    model: () => {
      made += 1;
      return recordedModel();
    },
  });
  assert.equal(made, 0);
  assert.equal((await handle(post({ tables: [laptops] }))).status, 200);
  assert.equal((await handle(post({ tables: [laptops] }))).status, 200);
  assert.equal(made, 1);
});

test("a model that cannot be made is a 502 with the reason, and is tried again on the next request", async () => {
  const env: { key?: string } = {};
  const { failures, onError } = collector();
  const handle = createHandler({
    // The key is checked here because the recordings answer whatever the key is.
    model: () => (modelFromConfig({ apiKey: env.key }), recordedModel()),
    onError,
  });
  const response = await handle(post({ tables: [laptops] }));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "model", reason: "auth" });
  assert.equal(failures[0]!.message, "The jev provider needs apiKey, the TypeSafe API key.");
  env.key = "set";
  assert.equal((await handle(post({ tables: [laptops] }))).status, 200);
  assert.equal(failures.length, 1);
});

test("an error that is not a DecisionError is a 500 that says nothing of it, and is reported", async () => {
  const error = new TypeError("fetch failed for https://models.example.com/?key=sk-secret");
  const { failures, onError } = collector();
  const response = await createHandler({ model: failing(error), onError })(post({ tables: [laptops] }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "internal" });
  assert.equal(failures.length, 1);
  assert.equal(failures[0]!.status, 500);
  assert.equal(failures[0]!.reason, "internal");
  assert.equal(failures[0]!.error, error);
  const lines = await logged(() => createHandler({ model: failing(error) })(post({ tables: [laptops] })));
  assert.deepEqual(lines, [
    "practical-data: /api/shade 500 internal: TypeError: fetch failed for https://models.example.com/?key=sk-secret",
  ]);
});

test("a table that fails while another is judged is reported, and the judgment carries no message", async () => {
  const error = new DecisionError({ reason: "overloaded", message: "jev 529: try again for Phones compared" });
  const phones = { ...laptops, id: "phones", title: "Phones compared" };
  const { failures, onError } = collector();
  const handle = createHandler({ model: failingFor("Phones compared", error), onError });
  const response = await handle(post({ tables: [{ ...laptops, id: "laptops" }, phones] }));
  assert.equal(response.status, 200);
  const text = await response.text();
  const judgment = JSON.parse(text) as Judgment;
  assert.deepEqual(
    judgment.tables.map((t) => t.id),
    ["laptops"],
  );
  assert.deepEqual(judgment.failed, [{ id: "phones", reason: "overloaded" }]);
  assert.ok(!text.includes("529"));
  assert.equal(failures.length, 1);
  assert.equal(failures[0]!.status, 200);
  assert.equal(failures[0]!.reason, "overloaded");
  assert.equal(failures[0]!.table, "phones");
  assert.equal(failures[0]!.error, error);
  const lines = await logged(() =>
    createHandler({ model: failingFor("Phones compared", error) })(
      post({ tables: [{ ...laptops, id: "laptops" }, phones] }),
    ),
  );
  assert.deepEqual(lines, [
    'practical-data: /api/shade 200 overloaded, table "phones": jev 529: try again for [table text]',
  ]);
});

test("a request the handler refuses is not reported", async () => {
  const { failures, onError } = collector();
  const handle = createHandler({ model: unreachable, onError, limits: { tables: 1 } });
  const lines = await logged(async () => {
    assert.equal((await handle(post("{not json"))).status, 400);
    assert.equal((await handle(post({ tables: [laptops, laptops] }))).status, 413);
    assert.equal((await handle(new Request("https://example.test/api/shade"))).status, 405);
  });
  assert.deepEqual(lines, []);
  assert.deepEqual(failures, []);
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
