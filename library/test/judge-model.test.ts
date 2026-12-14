import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DecisionError,
  jev,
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

/** Replaces `fetch` while `run` runs, and returns the requests it received. */
const withFetch = async (respond: () => Response, run: () => Promise<void>): Promise<Request[]> => {
  const requests: Request[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return respond();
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
