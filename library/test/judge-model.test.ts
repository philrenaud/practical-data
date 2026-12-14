import { test } from "node:test";
import assert from "node:assert/strict";
import { DecisionError, jev, validateAnswers, type DecisionResponse, type Question } from "../src/judge/model.ts";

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
