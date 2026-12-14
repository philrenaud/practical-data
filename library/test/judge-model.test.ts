import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clef,
  DecisionError,
  jev,
  modelFromConfig,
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

test("the providers are jev and clef", () => {
  assert.deepEqual(PROVIDERS, ["jev", "clef"]);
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
    'Unknown provider "openai". The providers are jev and clef.',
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
