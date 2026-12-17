import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clef,
  DecisionError,
  jev,
  modelFromConfig,
  openrouter,
  PROVIDERS,
  validateAnswers,
  type DecisionResponse,
  type Question,
  type Sleep,
} from "../src/judge/model.ts";

const questions: Record<string, Question> = {
  role: { type: "choice", instructions: "?", criteria: { measure: null, identifier: null } },
  log: { type: "noul", instructions: "?" },
};
const ok = {
  model: "jev",
  usage: { input_tokens: 1 },
  answers: {
    role: {
      type: "choice" as const,
      choice: "measure",
      probabilities: { measure: 0.9, identifier: 0.1 },
      confidence: 0.8,
    },
    log: { type: "noul" as const, noul: 0.3 },
  },
};

/** Replaces `fetch` while `run` runs, and returns the requests it received. `respond` gets a copy of each request. */
const withFetch = async (
  respond: (request: Request) => Response | Promise<Response>,
  run: () => Promise<void>,
): Promise<Request[]> => {
  const requests: Request[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return respond(request.clone());
  };
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
  return requests;
};

test("accepts answers that match the questions asked", () => {
  assert.equal(validateAnswers(questions, ok), null);
});

test("rejects missing answers, wrong types, unknown options and out-of-range probabilities", () => {
  assert.equal(validateAnswers(questions, { ...ok, answers: { role: ok.answers.role } }), "missing answer for log");
  assert.equal(
    validateAnswers(questions, { ...ok, answers: { ...ok.answers, log: ok.answers.role } }),
    "log: expected noul, got choice",
  );
  assert.equal(
    validateAnswers(questions, {
      ...ok,
      answers: { ...ok.answers, role: { ...ok.answers.role, probabilities: { measure: 0.9, rank: 0.1 } } },
    }),
    "role: unexpected option rank",
  );
  assert.equal(
    validateAnswers(questions, { ...ok, answers: { ...ok.answers, log: { type: "noul", noul: 2 } } }),
    "log: noul 2 out of range",
  );
});

test("Jev gets the model, the state and the questions, with the key as a bearer token", async () => {
  const requests = await withFetch(
    () => Response.json(ok),
    async () => {
      const response = await jev("secret", { model: "jev-1.14.0" }).evaluate({ state: { n: 1 }, questions });
      assert.deepEqual(response.answers, ok.answers);
    },
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, "https://api.typesafe.ai/v1/systemone");
  assert.equal(requests[0]!.headers.get("authorization"), "Bearer secret");
  assert.deepEqual(await requests[0]!.json(), { model: "jev-1.14.0", state: { n: 1 }, questions });
});

test("an answer in the cache is not asked for again", async () => {
  const stored = new Map<string, DecisionResponse>();
  const cache = {
    get: async (key: string) => stored.get(key),
    set: async (key: string, value: DecisionResponse) => void stored.set(key, value),
  };
  const requests = await withFetch(
    () => Response.json(ok),
    async () => {
      await jev("secret", { cache }).evaluate({ state: { n: 1 }, questions });
      await jev("secret", { cache }).evaluate({ state: { n: 1 }, questions });
      await jev("secret", { cache }).evaluate({ state: { n: 2 }, questions });
    },
  );
  assert.equal(requests.length, 2);
});

test("a rejected key fails at once as auth, with no retry", async () => {
  const requests = await withFetch(
    () => new Response("bad key", { status: 401 }),
    async () => {
      await assert.rejects(
        jev("wrong").evaluate({ state: {}, questions }),
        (e: unknown) => e instanceof DecisionError && e.reason === "auth",
      );
    },
  );
  assert.equal(requests.length, 1);
});

test("an answer that does not match its question fails as decode", async () => {
  await withFetch(
    () => Response.json({ ...ok, answers: { role: ok.answers.role } }),
    async () => {
      await assert.rejects(
        jev("secret").evaluate({ state: {}, questions }),
        (e: unknown) => e instanceof DecisionError && e.reason === "decode",
      );
    },
  );
});

// ── Retries ─────────────────────────────────────────────────────────────────

/** Returns each response in turn, then repeats the last one. */
const inTurn = (...responses: (() => Response)[]): (() => Response) => {
  let next = 0;
  return () => responses[Math.min(next++, responses.length - 1)]!();
};

/** A `sleep` that returns at once and records each wait. It rejects on an aborted signal, as the default does. */
const fakeSleep = (): { readonly delays: number[]; readonly sleep: Sleep } => {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      delays.push(ms);
    },
  };
};

const status =
  (code: number, headers: Record<string, string> = {}) =>
  () =>
    new Response(`status ${code}`, { status: code, headers });

/** Runs one `evaluate` against `respond`, and returns its failure with the requests sent and the waits asked for. */
const failing = async (
  respond: () => Response,
): Promise<{ readonly reason: unknown; readonly requests: number; readonly delays: readonly number[] }> => {
  const { delays, sleep } = fakeSleep();
  let reason: unknown;
  const requests = await withFetch(respond, async () => {
    const error: unknown = await jev("secret", { sleep })
      .evaluate({ state: {}, questions })
      .then(
        () => assert.fail("evaluate resolved"),
        (e: unknown) => e,
      );
    reason = error instanceof DecisionError ? error.reason : error;
  });
  return { reason, requests: requests.length, delays };
};

test("a 503 is retried after 250 ms, and the second response is the answer", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const { delays, sleep } = fakeSleep();
  const requests = await withFetch(
    inTurn(status(503), () => Response.json(ok)),
    async () => {
      const response = await jev("secret", { sleep }).evaluate({ state: {}, questions });
      assert.deepEqual(response.answers, ok.answers);
    },
  );
  assert.equal(requests.length, 2);
  assert.deepEqual(delays, [250]);
});

test("each retry waits twice as long as the one before, within 20% either way", async (t) => {
  const random = t.mock.method(Math, "random", () => 0);
  assert.deepEqual((await failing(status(503))).delays, [200, 400, 800, 1600]);
  random.mock.mockImplementation(() => 1);
  assert.deepEqual((await failing(status(503))).delays, [300, 600, 1200, 2400]);
});

test("a 429 waits for Retry-After, then for the backoff", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const { delays, sleep } = fakeSleep();
  const requests = await withFetch(
    inTurn(status(429, { "Retry-After": "2" }), () => Response.json(ok)),
    async () => {
      const response = await jev("secret", { sleep }).evaluate({ state: {}, questions });
      assert.deepEqual(response.answers, ok.answers);
    },
  );
  assert.equal(requests.length, 2);
  assert.deepEqual(delays, [2000, 250]);
});

test("a Retry-After longer than 30 seconds is cut to 30 seconds", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const { delays, sleep } = fakeSleep();
  await withFetch(
    inTurn(status(429, { "Retry-After": "3600" }), () => Response.json(ok)),
    async () => {
      await jev("secret", { sleep }).evaluate({ state: {}, questions });
    },
  );
  assert.deepEqual(delays, [30_000, 250]);
});

test("a 503 on every attempt fails as overloaded after four retries", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  assert.deepEqual(await failing(status(503)), {
    reason: "overloaded",
    requests: 5,
    delays: [250, 500, 1000, 2000],
  });
});

test("a 429 on every attempt fails as rate_limited after four retries", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  assert.deepEqual(await failing(status(429)), {
    reason: "rate_limited",
    requests: 5,
    delays: [250, 500, 1000, 2000],
  });
});

test("a request that never gets a response fails as network after four retries", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  assert.deepEqual(
    await failing(() => {
      throw new TypeError("fetch failed");
    }),
    { reason: "network", requests: 5, delays: [250, 500, 1000, 2000] },
  );
});

for (const [code, reason] of [
  [400, "bad_request"],
  [401, "auth"],
  [403, "auth"],
  [404, "bad_request"],
] as const) {
  test(`a ${code} fails at once as ${reason}, with no wait and no retry`, async () => {
    assert.deepEqual(await failing(status(code)), { reason, requests: 1, delays: [] });
  });
}

test("a signal that aborts during a request stops the retries before any wait", async () => {
  const controller = new AbortController();
  const { delays, sleep } = fakeSleep();
  const requests = await withFetch(
    () => {
      controller.abort(new Error("stop"));
      return status(503)();
    },
    async () => {
      await assert.rejects(
        jev("secret", { sleep }).evaluate({ state: {}, questions }, controller.signal),
        (e: unknown) => e instanceof DecisionError && e.reason === "overloaded",
      );
    },
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(delays, []);
});

test("a signal that aborts during a wait ends the wait, and no retry is sent", async () => {
  const controller = new AbortController();
  const stop = new Error("stop");
  const delays: number[] = [];
  /** Waits until the signal aborts, as a long timer would. */
  const sleep: Sleep = (ms, signal) =>
    new Promise((_, reject) => {
      delays.push(ms);
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      controller.abort(stop);
    });
  const requests = await withFetch(status(503), async () => {
    await assert.rejects(
      jev("secret", { sleep }).evaluate({ state: {}, questions }, controller.signal),
      (e: unknown) => e === stop,
    );
  });
  assert.equal(requests.length, 1);
  assert.equal(delays.length, 1);
});

// ── Clef ────────────────────────────────────────────────────────────────────

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const CLEF_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/cloudflare`;

/** Answers as Workers AI does: the System One response sits under `result`. */
const enveloped = () => Response.json({ result: ok, success: true, errors: [], messages: [] });

/** Answers every noul question in the request with 0.5, under `result`. */
const answerAll = async (request: Request): Promise<Response> => {
  const body = (await request.json()) as { readonly model: string; readonly questions: Record<string, unknown> };
  const answers = Object.fromEntries(Object.keys(body.questions).map((id) => [id, { type: "noul", noul: 0.5 }]));
  return Response.json({ result: { model: body.model, usage: { input_tokens: 1 }, answers } });
};

test("Clef gets the request at the account's Workers AI URL, with the token as a bearer token", async () => {
  const requests = await withFetch(enveloped, async () => {
    const model = clef(ACCOUNT, "token");
    assert.equal(model.name, "clef");
    const response = await model.evaluate({ state: { n: 1 }, questions });
    assert.deepEqual(response.answers, ok.answers);
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, `${CLEF_URL}/clef`);
  assert.equal(requests[0]!.method, "POST");
  assert.equal(requests[0]!.headers.get("authorization"), "Bearer token");
  assert.deepEqual(await requests[0]!.json(), { model: "clef", state: { n: 1 }, questions });
});

test("Clef's model option names the model in the URL and in the body", async () => {
  const requests = await withFetch(enveloped, async () => {
    await clef(ACCOUNT, "token", { model: "clef-flash" }).evaluate({ state: {}, questions });
  });
  assert.equal(requests[0]!.url, `${CLEF_URL}/clef-flash`);
  assert.equal(((await requests[0]!.json()) as { model: string }).model, "clef-flash");
});

test("an account ID that is not 32 hex characters cannot change the URL path", async () => {
  const requests = await withFetch(enveloped, async () => {
    await clef("../../user/tokens?x=", "token").evaluate({ state: {}, questions });
  });
  assert.equal(
    requests[0]!.url,
    "https://api.cloudflare.com/client/v4/accounts/..%2F..%2Fuser%2Ftokens%3Fx%3D/ai/run/@cf/cloudflare/clef",
  );
});

test("Clef is asked 64 questions at a time, and the answers come back as one response", async () => {
  const many: Record<string, Question> = Object.fromEntries(
    Array.from({ length: 130 }, (_, i) => [`q${i}`, { type: "noul", instructions: "?" }]),
  );
  let response: DecisionResponse | undefined;
  const requests = await withFetch(answerAll, async () => {
    response = await clef(ACCOUNT, "token").evaluate({ state: { many: true }, questions: many });
  });
  const sizes = await Promise.all(
    requests.map(async (r) => Object.keys(((await r.json()) as { questions: object }).questions).length),
  );
  assert.deepEqual(
    sizes.sort((a, b) => b - a),
    [64, 64, 2],
  );
  assert.equal(Object.keys(response!.answers).length, 130);
  assert.equal(response!.usage.input_tokens, 3);
});

test("a Clef response with no System One answer under result fails as decode", async () => {
  await withFetch(
    () => Response.json({ result: { response: "hello" }, success: true }),
    async () => {
      await assert.rejects(
        clef(ACCOUNT, "token").evaluate({ state: {}, questions }),
        (e: unknown) => e instanceof DecisionError && e.reason === "decode",
      );
    },
  );
});

test("Clef retries a 503 with the sleep it was given", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const { delays, sleep } = fakeSleep();
  const requests = await withFetch(inTurn(status(503), enveloped), async () => {
    await clef(ACCOUNT, "token", { sleep }).evaluate({ state: { retried: true }, questions });
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(delays, [250]);
});

// ── A model from config ─────────────────────────────────────────────────────

/** Runs one `evaluate` on the model for `config`, and returns the request it sent. */
const requestFor = async (config: Parameters<typeof modelFromConfig>[0], state: unknown): Promise<Request> => {
  const requests = await withFetch(
    (request) => (request.url.includes("cloudflare") ? enveloped() : Response.json(ok)),
    async () => {
      const response = await modelFromConfig(config).evaluate({ state, questions });
      assert.deepEqual(response.answers, ok.answers);
    },
  );
  assert.equal(requests.length, 1);
  return requests[0]!;
};

test("the providers are jev, clef and openrouter", () => {
  assert.deepEqual(PROVIDERS, ["jev", "clef", "openrouter"]);
});

test("a config with only a key is Jev at jev-latest", async () => {
  const model = modelFromConfig({ apiKey: "secret" });
  assert.equal(model.name, "jev-latest");
  const request = await requestFor({ apiKey: "secret" }, { config: 1 });
  assert.equal(request.url, "https://api.typesafe.ai/v1/systemone");
  assert.equal(request.headers.get("authorization"), "Bearer secret");
  assert.equal(((await request.json()) as { model: string }).model, "jev-latest");
});

test("a config's model replaces the provider's default", async () => {
  const request = await requestFor({ provider: "jev", model: "jev-1.14.0", apiKey: "secret" }, { config: 2 });
  assert.equal(((await request.json()) as { model: string }).model, "jev-1.14.0");
});

test("a clef config is Clef, with apiKey as the token", async () => {
  const config = { provider: "clef", apiKey: "token", accountId: ACCOUNT };
  assert.equal(modelFromConfig(config).name, "clef");
  const request = await requestFor(config, { config: 3 });
  assert.equal(request.url, `${CLEF_URL}/clef`);
  assert.equal(request.headers.get("authorization"), "Bearer token");
  const flash = await requestFor({ ...config, model: "clef-flash" }, { config: 4 });
  assert.equal(flash.url, `${CLEF_URL}/clef-flash`);
});

test("config values are trimmed, an empty one counts as not set, and the provider's case is ignored", async () => {
  const request = await requestFor(
    { provider: " Clef\n", model: "  ", apiKey: " token ", accountId: ` ${ACCOUNT} ` },
    { config: 5 },
  );
  assert.equal(request.url, `${CLEF_URL}/clef`);
  assert.equal(request.headers.get("authorization"), "Bearer token");
  assert.equal(modelFromConfig({ provider: "", model: "", apiKey: "secret" }).name, "jev-latest");
  assert.equal(modelFromConfig({ provider: "JEV", apiKey: "secret" }).name, "jev-latest");
});

test("a model from config uses the cache and the sleep it was given", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const stored = new Map<string, DecisionResponse>();
  const cache = {
    get: async (key: string) => stored.get(key),
    set: async (key: string, value: DecisionResponse) => void stored.set(key, value),
  };
  const { delays, sleep } = fakeSleep();
  const requests = await withFetch(
    inTurn(status(503), () => Response.json(ok)),
    async () => {
      const model = modelFromConfig({ apiKey: "secret" }, { cache, sleep });
      await model.evaluate({ state: { config: 6 }, questions });
      await model.evaluate({ state: { config: 6 }, questions });
    },
  );
  assert.equal(requests.length, 2);
  assert.deepEqual(delays, [250]);
  assert.equal(stored.size, 1);
});

for (const [name, config, reason, message] of [
  [
    "an unknown provider",
    { provider: "openai", apiKey: "k" },
    "bad_request",
    'Unknown provider "openai". The providers are jev, clef and openrouter.',
  ],
  ["no key for Jev", {}, "auth", "The jev provider needs apiKey, the TypeSafe API key."],
  [
    "an empty key for Jev",
    { provider: "jev", apiKey: "  " },
    "auth",
    "The jev provider needs apiKey, the TypeSafe API key.",
  ],
  [
    "no token for Clef",
    { provider: "clef", accountId: ACCOUNT },
    "auth",
    "The clef provider needs apiKey, the Cloudflare API token.",
  ],
  [
    "no account ID for Clef",
    { provider: "clef", apiKey: "token" },
    "auth",
    "The clef provider needs accountId, the Cloudflare account ID.",
  ],
  [
    "no key for OpenRouter",
    { provider: "openrouter", model: "perplexity/pplx-decider-v1.2" },
    "auth",
    "The openrouter provider needs apiKey, the OpenRouter API key.",
  ],
  [
    "no model for OpenRouter",
    { provider: "openrouter", apiKey: "sk-or-test", model: " " },
    "bad_request",
    'The openrouter provider needs model, an OpenRouter model id such as "perplexity/pplx-decider-v1.2".',
  ],
  [
    "a question limit that is not a number",
    { apiKey: "secret", maxQuestions: "sixteen" },
    "bad_request",
    'maxQuestions must be a whole number of 1 or more, and "sixteen" is not.',
  ],
  [
    "a question limit of zero",
    { provider: "openrouter", apiKey: "sk-or-test", model: "nace-ai/drex-max", maxQuestions: "0" },
    "bad_request",
    'maxQuestions must be a whole number of 1 or more, and "0" is not.',
  ],
  [
    "a question limit with a fraction",
    { apiKey: "secret", maxQuestions: "1.5" },
    "bad_request",
    'maxQuestions must be a whole number of 1 or more, and "1.5" is not.',
  ],
] as const) {
  test(`${name} throws when the model is made, before any request`, async () => {
    const requests = await withFetch(
      () => Response.json(ok),
      async () => {
        assert.throws(
          () => modelFromConfig(config),
          (e: unknown) => e instanceof DecisionError && e.reason === reason && e.message === message,
        );
      },
    );
    assert.equal(requests.length, 0);
  });
}

// ── OpenRouter ──────────────────────────────────────────────────────────────

const OPENROUTER_URL = "https://openrouter.ai/api/alpha/decisions";

/** The question keys of each request, in the order the requests were sent. */
const keysSent = (requests: readonly Request[]): Promise<string[][]> =>
  Promise.all(requests.map(async (r) => Object.keys(((await r.json()) as { questions: object }).questions)));

/** The number of questions in each request, largest first. */
const sizesSent = async (requests: readonly Request[]): Promise<number[]> =>
  (await keysSent(requests)).map((keys) => keys.length).sort((a, b) => b - a);

/** Answers every noul question in the request with 0.5, as a provider with no envelope does. */
const answerNouls = async (request: Request): Promise<Response> => {
  const body = (await request.json()) as { readonly model: string; readonly questions: Record<string, unknown> };
  const answers = Object.fromEntries(Object.keys(body.questions).map((id) => [id, { type: "noul", noul: 0.5 }]));
  return Response.json({ model: body.model, usage: { input_tokens: 1 }, answers });
};

/** Returns `count` noul questions, keyed "q0", "q1", and so on. */
const nouls = (count: number): Record<string, Question> =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`q${i}`, { type: "noul", instructions: "?" }]));

/** The `DecisionError` that `promise` rejects with. Fails the test if it resolves or rejects with anything else. */
const rejection = (promise: Promise<unknown>): Promise<DecisionError> =>
  promise.then(
    () => assert.fail("expected a DecisionError"),
    (e: unknown) => {
      assert.ok(e instanceof DecisionError, String(e));
      return e;
    },
  );

test("OpenRouter gets the System One body at its decisions endpoint, with the model id and a bearer key", async () => {
  const requests = await withFetch(
    () => Response.json({ ...ok, id: "gen-dec-1", provider: "Perplexity", model: "perplexity/pplx-decider-v1.2-1201" }),
    async () => {
      const model = openrouter("sk-or-test", "perplexity/pplx-decider-v1.2");
      assert.equal(model.name, "perplexity/pplx-decider-v1.2");
      const response = await model.evaluate({ state: { table: 1 }, questions });
      assert.equal(response.model, "perplexity/pplx-decider-v1.2-1201");
      assert.deepEqual(response.answers, ok.answers);
    },
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, OPENROUTER_URL);
  assert.equal(requests[0]!.method, "POST");
  assert.equal(requests[0]!.headers.get("authorization"), "Bearer sk-or-test");
  assert.deepEqual(await requests[0]!.json(), {
    model: "perplexity/pplx-decider-v1.2",
    state: { table: 1 },
    questions,
  });
});

test("OpenRouter answers without probabilities or confidence get them from the answer itself", async () => {
  const asked: Record<string, Question> = {
    role: questions["role"]!,
    order: { type: "score", instructions: "?", criteria: ["low", "mid", "high"] },
    keep: { type: "choice", instructions: "?", criteria: { yes: null, no: null } },
  };
  await withFetch(
    () =>
      Response.json({
        model: "m",
        usage: { input_tokens: 3, output_tokens: 0 },
        answers: {
          role: { type: "choice", choice: "measure" },
          order: { type: "score", score: 1.6, legend: { "0": "low", "1": "mid", "2": "high" } },
          keep: { type: "choice", choice: "yes", probabilities: { yes: 0.7, no: 0.3 } },
        },
      }),
    async () => {
      const { answers, usage } = await openrouter("k", "m").evaluate({ state: { fill: 1 }, questions: asked });
      assert.deepEqual(answers["role"], {
        type: "choice",
        choice: "measure",
        probabilities: { measure: 1 },
        confidence: 1,
      });
      assert.deepEqual(answers["order"], { type: "score", score: 1.6, probabilities: { "2": 1 }, confidence: 1 });
      assert.deepEqual(answers["keep"], {
        type: "choice",
        choice: "yes",
        probabilities: { yes: 0.7, no: 0.3 },
        confidence: 0.7,
      });
      assert.deepEqual(usage, { input_tokens: 3 });
    },
  );
});

test("a question that OpenRouter's provider refuses fails the request and names the question", async () => {
  const requests = await withFetch(
    () => Response.json({ ...ok, answers: { role: ok.answers.role, log: { type: "refusal" } } }),
    async () => {
      const error = await rejection(openrouter("k", "m").evaluate({ state: { refused: 1 }, questions }));
      assert.equal(error.reason, "decode");
      assert.equal(error.message, "log: refused");
    },
  );
  assert.equal(requests.length, 1);
});

test("Google models on OpenRouter get question keys without dots, and the answers come back under the original ids", async () => {
  const asked = {
    "c0.relation": questions["log"]!,
    "table.orientation": questions["role"]!,
    "a-b c": questions["log"]!,
    plain_1: questions["log"]!,
  };
  const requests = await withFetch(
    async (request) => {
      const body = (await request.json()) as { questions: Record<string, Question> };
      return Response.json({
        model: "google/gemini-decision-1",
        usage: { input_tokens: 1 },
        answers: Object.fromEntries(
          Object.entries(body.questions).map(([id, q]) => [id, q.type === "noul" ? ok.answers.log : ok.answers.role]),
        ),
      });
    },
    async () => {
      const { answers } = await openrouter("k", "google/gemini-decision-1").evaluate({ state: {}, questions: asked });
      assert.deepEqual(Object.keys(answers).sort(), ["a-b c", "c0.relation", "plain_1", "table.orientation"]);
      assert.deepEqual(answers["table.orientation"], ok.answers.role);
      assert.deepEqual(answers["a-b c"], ok.answers.log);
    },
  );
  const [sent] = await keysSent(requests);
  assert.deepEqual(sent, ["c0-2Erelation", "table-2Eorientation", "a-2Db-20c", "plain_1"]);
});

test("other OpenRouter models get the question ids unchanged", async () => {
  const requests = await withFetch(
    () => Response.json({ model: "m", usage: { input_tokens: 1 }, answers: { "c0.relation": ok.answers.log } }),
    async () => {
      await openrouter("k", "typesafe/jev-1.14").evaluate({
        state: {},
        questions: { "c0.relation": questions["log"]! },
      });
    },
  );
  assert.deepEqual(await keysSent(requests), [["c0.relation"]]);
});

test("OpenRouter is asked 64 questions at a time unless you say otherwise", async () => {
  let response: DecisionResponse | undefined;
  const requests = await withFetch(answerNouls, async () => {
    response = await openrouter("k", "m").evaluate({ state: { many: 1 }, questions: nouls(150) });
  });
  assert.deepEqual(await sizesSent(requests), [64, 64, 22]);
  assert.equal(Object.keys(response!.answers).length, 150);
  assert.equal(response!.usage.input_tokens, 3);
});

test("maxQuestions: 16 sends OpenRouter 16 questions at a time", async () => {
  let response: DecisionResponse | undefined;
  const requests = await withFetch(answerNouls, async () => {
    response = await openrouter("k", "nace-ai/drex-max", { maxQuestions: 16 }).evaluate({
      state: { many: 2 },
      questions: nouls(40),
    });
  });
  assert.deepEqual(await sizesSent(requests), [16, 16, 8]);
  assert.equal(Object.keys(response!.answers).length, 40);
});

test("maxQuestions can raise OpenRouter's 64, which is a default and not the provider's limit", async () => {
  const requests = await withFetch(answerNouls, async () => {
    await openrouter("k", "typesafe/jev-1.14", { maxQuestions: 100 }).evaluate({
      state: { many: 3 },
      questions: nouls(150),
    });
  });
  assert.deepEqual(await sizesSent(requests), [100, 50]);
});

test("maxQuestions applies to Jev too", async () => {
  const requests = await withFetch(answerNouls, async () => {
    await jev("secret", { maxQuestions: 16 }).evaluate({ state: { many: 4 }, questions: nouls(40) });
  });
  assert.deepEqual(await sizesSent(requests), [16, 16, 8]);
});

test("a maxQuestions above Clef's limit of 64 is cut to 64, and one below it is used", async () => {
  const over = await withFetch(answerAll, async () => {
    await clef(ACCOUNT, "token", { maxQuestions: 200 }).evaluate({ state: { many: 5 }, questions: nouls(130) });
  });
  assert.deepEqual(await sizesSent(over), [64, 64, 2]);
  const under = await withFetch(answerAll, async () => {
    await clef(ACCOUNT, "token", { maxQuestions: 50 }).evaluate({ state: { many: 6 }, questions: nouls(130) });
  });
  assert.deepEqual(await sizesSent(under), [50, 50, 30]);
});

for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
  test(`maxQuestions: ${value} throws when the model is made`, () => {
    for (const make of [
      () => jev("secret", { maxQuestions: value }),
      () => clef(ACCOUNT, "token", { maxQuestions: value }),
      () => openrouter("k", "m", { maxQuestions: value }),
    ])
      assert.throws(
        make,
        (e: unknown) =>
          e instanceof DecisionError &&
          e.reason === "bad_request" &&
          e.message === `maxQuestions must be a whole number of 1 or more, and ${value} is not.`,
      );
  });
}

test("an openrouter config is OpenRouter at the model it names, with apiKey as the key", async () => {
  const config = { provider: "OpenRouter", model: " perplexity/pplx-decider-v1.2 ", apiKey: " sk-or-test " };
  assert.equal(modelFromConfig(config).name, "perplexity/pplx-decider-v1.2");
  const request = await requestFor(config, { config: 7 });
  assert.equal(request.url, OPENROUTER_URL);
  assert.equal(request.headers.get("authorization"), "Bearer sk-or-test");
  assert.equal(((await request.json()) as { model: string }).model, "perplexity/pplx-decider-v1.2");
});

test("a config's maxQuestions is read as a number, for any provider", async () => {
  const drex = await withFetch(answerNouls, async () => {
    await modelFromConfig({
      provider: "openrouter",
      model: "nace-ai/drex-max",
      apiKey: "sk-or-test",
      maxQuestions: " 16 ",
    }).evaluate({ state: { config: 8 }, questions: nouls(40) });
  });
  assert.deepEqual(await sizesSent(drex), [16, 16, 8]);
  const viaJev = await withFetch(answerNouls, async () => {
    await modelFromConfig({ apiKey: "secret", maxQuestions: "10" }).evaluate({
      state: { config: 9 },
      questions: nouls(25),
    });
  });
  assert.deepEqual(await sizesSent(viaJev), [10, 10, 5]);
  const unset = await withFetch(answerNouls, async () => {
    await modelFromConfig({ apiKey: "secret", maxQuestions: "" }).evaluate({
      state: { config: 10 },
      questions: nouls(25),
    });
  });
  assert.deepEqual(await sizesSent(unset), [25]);
});

// ── Messages for failures you can fix ───────────────────────────────────────

test("a 402 fails at once as bad_request, and the message says the account is out of credit", async () => {
  const { delays, sleep } = fakeSleep();
  const requests = await withFetch(
    () => Response.json({ error: { message: "Insufficient credits", code: 402 } }, { status: 402 }),
    async () => {
      const error = await rejection(
        openrouter("k", "perplexity/pplx-decider-v1.2", { sleep }).evaluate({ state: { paid: 0 }, questions }),
      );
      assert.equal(error.reason, "bad_request");
      assert.equal(
        error.message,
        'perplexity/pplx-decider-v1.2 402: the provider reports that the account is out of credit. {"error":{"message":"Insufficient credits","code":402}}',
      );
    },
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(delays, []);
});

test("a 422 for too many questions fails at once, and the message keeps the provider's text with its limit", async () => {
  const { delays, sleep } = fakeSleep();
  const requests = await withFetch(
    () => Response.json({ detail: "questions must be an object of 1..16 questions" }, { status: 422 }),
    async () => {
      const error = await rejection(
        openrouter("k", "nace-ai/drex-max", { sleep }).evaluate({ state: { many: 7 }, questions: nouls(20) }),
      );
      assert.equal(error.reason, "bad_request");
      assert.equal(error.message, 'nace-ai/drex-max 422: {"detail":"questions must be an object of 1..16 questions"}');
    },
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(delays, []);
});
