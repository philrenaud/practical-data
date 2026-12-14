/**
 * The provider layer for the decision model. A decision model takes a state
 * and a set of typed questions about it, and returns a probability for each
 * answer. TypeSafe calls this request format System One. TypeSafe's Jev,
 * Cloudflare's Clef and the decision models on OpenRouter take the same
 * request and return the same answers. A provider is a `Transport` with a
 * per-request question limit. Code outside this file sees only decoded and
 * validated answers.
 */
import type { FailureReason } from "../types.ts";
import { mapConcurrent, sleep as timerSleep } from "./concurrency.ts";

// ── Request ─────────────────────────────────────────────────────────────────

/** Question text: a string, or JSON structure. See "Advanced: structure" in the TypeSafe docs. */
export type Prose = string | Readonly<Record<string, unknown>> | readonly unknown[];

/** One question in a System One request. */
export type Question =
  | {
      readonly type: "noul";
      readonly instructions: Prose;
      readonly criteria?: { readonly true?: Prose; readonly false?: Prose };
    }
  | {
      readonly type: "choice";
      readonly instructions: Prose;
      readonly criteria: Readonly<Record<string, Prose | null>>;
    }
  | { readonly type: "score"; readonly instructions: Prose; readonly criteria: readonly Prose[] };

/** The state, and the questions to ask about it, keyed by question id. */
export interface DecisionRequest {
  readonly state: unknown;
  readonly questions: Readonly<Record<string, Question>>;
}

// ── Response ────────────────────────────────────────────────────────────────

/** The answer to one question. */
export type Answer =
  | { readonly type: "noul"; readonly noul: number }
  | {
      readonly type: "choice";
      readonly choice: string;
      readonly probabilities: Readonly<Record<string, number>>;
      readonly confidence: number;
    }
  | {
      readonly type: "score";
      readonly score: number;
      readonly probabilities: Readonly<Record<string, number>>;
      readonly confidence: number;
    };

/** A System One response: the model version, the answers by question id, and the input tokens. */
export interface DecisionResponse {
  readonly model: string;
  readonly answers: Readonly<Record<string, Answer>>;
  readonly usage: { readonly input_tokens: number };
}

/** True for an object that is not null and not an array. */
const isRecord = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** Decodes a record of numbers. Returns null if a value is not a number. */
const decodeProbabilities = (x: unknown): Readonly<Record<string, number>> | null => {
  if (!isRecord(x)) return null;
  const entries = Object.entries(x);
  return entries.every(([, p]) => typeof p === "number")
    ? (Object.fromEntries(entries) as Record<string, number>)
    : null;
};

/** Decodes one answer. Returns null if its fields do not match its type. The result has only the known fields. */
const decodeAnswer = (x: unknown): Answer | null => {
  if (!isRecord(x)) return null;
  if (x["type"] === "noul") return typeof x["noul"] === "number" ? { type: "noul", noul: x["noul"] } : null;
  if (x["type"] !== "choice" && x["type"] !== "score") return null;
  const probabilities = decodeProbabilities(x["probabilities"]);
  const confidence = x["confidence"];
  if (probabilities === null || typeof confidence !== "number") return null;
  if (x["type"] === "choice")
    return typeof x["choice"] === "string" ? { type: "choice", choice: x["choice"], probabilities, confidence } : null;
  return typeof x["score"] === "number" ? { type: "score", score: x["score"], probabilities, confidence } : null;
};

/**
 * Decodes a System One response. Returns null if it does not have the
 * shape of `DecisionResponse`. The result has only the known fields.
 * `Object.fromEntries` keeps a key such as "__proto__" as data.
 */
export const decodeDecisionResponse = (x: unknown): DecisionResponse | null => {
  if (!isRecord(x) || typeof x["model"] !== "string" || !isRecord(x["answers"]) || !isRecord(x["usage"])) return null;
  const inputTokens = x["usage"]["input_tokens"];
  if (typeof inputTokens !== "number") return null;
  const answers: [string, Answer][] = [];
  for (const [id, raw] of Object.entries(x["answers"])) {
    const answer = decodeAnswer(raw);
    if (answer === null) return null;
    answers.push([id, answer]);
  }
  return { model: x["model"], answers: Object.fromEntries(answers), usage: { input_tokens: inputTokens } };
};

// ── Errors ──────────────────────────────────────────────────────────────────

/** A failed request. Requests that fail with `rate_limited`, `overloaded`, or `network` are retried. */
export class DecisionError extends Error {
  readonly reason: FailureReason;
  constructor({ reason, message }: { readonly reason: FailureReason; readonly message: string }) {
    super(message);
    this.name = "DecisionError";
    this.reason = reason;
  }
}

const isTransient = (e: DecisionError): boolean =>
  e.reason === "rate_limited" || e.reason === "overloaded" || e.reason === "network";

const reasonForStatus = (status: number): FailureReason =>
  status === 401 || status === 403
    ? "auth"
    : status === 429
      ? "rate_limited"
      : status >= 500
        ? "overloaded"
        : "bad_request";

// ── Service ─────────────────────────────────────────────────────────────────

/** The decision model: one provider, with its cache. */
export interface DecisionModel {
  /** The provider's model name, such as "jev-latest" or "clef". */
  readonly name: string;
  /**
   * Asks every question in `request`. Splits them into requests of the
   * provider's maximum size. Rejects with a `DecisionError`. If `signal`
   * aborts, requests in flight stop and no retries start.
   */
  readonly evaluate: (request: DecisionRequest, signal?: AbortSignal) => Promise<DecisionResponse>;
}

/**
 * A cache of responses, keyed by `hashJson` of the request body. A table
 * judged twice sends the same bodies, so a cache in front of the provider
 * makes the second judgment free. `memoryCache` in `practical-data/server`
 * is one. Implement this over a key-value store for one that outlives the
 * process.
 */
export interface AnswerCache {
  readonly get: (key: string) => Promise<DecisionResponse | undefined>;
  readonly set: (key: string, value: DecisionResponse) => Promise<void>;
}

/** A cache that holds nothing. Providers use it when they get no cache. */
export const noCache: AnswerCache = {
  get: async () => undefined,
  set: async () => undefined,
};

/** Returns the hex SHA-256 of `JSON.stringify(value)`. */
export const hashJson = async (value: unknown): Promise<string> => {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const chunk = <A>(xs: readonly A[], size: number): A[][] => {
  const out: A[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
};

/**
 * Waits `ms` milliseconds before a retry. Rejects with the signal's reason
 * if `signal` aborts first.
 */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** How one provider sends a request body and returns System One JSON. */
interface Transport {
  readonly name: string;
  /** The most questions in one request. Larger requests are split. */
  readonly maxQuestions: number;
  readonly send: (body: unknown, signal: AbortSignal) => Promise<Response>;
  /** Removes the provider's envelope. Workers AI puts the answer under `result`. */
  readonly unwrap: (json: unknown) => unknown;
  /** Waits for Retry-After and for the backoff between retries. */
  readonly sleep: Sleep;
}

const postJson = (url: string, token: string, body: unknown, signal: AbortSignal) =>
  fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

/** The time limit for one HTTP request. A request that times out fails as a network error and is retried. */
const REQUEST_TIMEOUT_MS = 20_000;
/** The longest wait that a Retry-After header can cause. Longer values are cut to this. */
const MAX_RETRY_AFTER_MS = 30_000;

/**
 * Limits the requests in flight per provider, across every judgment in the
 * process. Without it, one call can send a request per table, per label
 * column, and per chunk at once, and exceed the provider's rate limit.
 */
const limiter = (max: number) => {
  let active = 0;
  const waiting: (() => void)[] = [];
  const acquire = () =>
    new Promise<void>((resolve) => {
      if (active < max) {
        active++;
        resolve();
      } else {
        waiting.push(() => {
          active++;
          resolve();
        });
      }
    });
  const release = () => {
    active--;
    waiting.shift()?.();
  };
  return { acquire, release };
};
const limiters = new Map<string, ReturnType<typeof limiter>>();
const MAX_IN_FLIGHT = 8;

const retryAfterMs = (response: Response): number | null => {
  const header = response.headers.get("retry-after");
  if (header === null) return null;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : null;
};

const inUnit = (p: number) => Number.isFinite(p) && p >= 0 && p <= 1;

/**
 * Checks a response against the questions asked. Returns null when every
 * question has an answer of the right type, with options from its criteria
 * and probabilities in [0, 1]. Otherwise returns the first problem found.
 * The schema checks the response's shape, not that it matches the request.
 */
export const validateAnswers = (
  questions: Readonly<Record<string, Question>>,
  response: DecisionResponse,
): string | null => {
  for (const [id, q] of Object.entries(questions)) {
    const a = response.answers[id];
    if (a === undefined) return `missing answer for ${id}`;
    if (a.type !== q.type) return `${id}: expected ${q.type}, got ${a.type}`;
    if (a.type === "noul") {
      if (!inUnit(a.noul)) return `${id}: noul ${a.noul} out of range`;
      continue;
    }
    const allowed =
      q.type === "choice" ? Object.keys(q.criteria) : q.type === "score" ? q.criteria.map((_, i) => String(i)) : [];
    for (const [k, p] of Object.entries(a.probabilities)) {
      if (!allowed.includes(k)) return `${id}: unexpected option ${k}`;
      if (!inUnit(p)) return `${id}: probability ${p} out of range`;
    }
  }
  return null;
};

/** Retries after a transient error. */
const MAX_RETRIES = 4;
/** The wait before the first retry. Each later retry waits twice as long, with ±20% jitter. */
const RETRY_BASE_MS = 250;

/** Starts the message for a 402, which providers send when the account has no credit left. */
const OUT_OF_CREDIT = "the provider reports that the account is out of credit. ";

/** Sends one request body and decodes the response. Does not retry. */
const sendOnce = async (transport: Transport, body: unknown, signal?: AbortSignal): Promise<DecisionResponse> => {
  const gate = limiters.get(transport.name) ?? limiter(MAX_IN_FLIGHT);
  limiters.set(transport.name, gate);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    await gate.acquire();
    try {
      response = await transport.send(body, signal === undefined ? timeout : AbortSignal.any([signal, timeout]));
    } finally {
      gate.release();
    }
  } catch (e) {
    throw new DecisionError({ reason: "network", message: String(e) });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    // Wait for Retry-After before the retry backoff adds its own wait.
    const wait = response.status === 429 || response.status === 529 ? retryAfterMs(response) : null;
    if (wait !== null) await transport.sleep(wait, signal);
    // The message keeps the provider's text, which names a limit that the request broke.
    throw new DecisionError({
      reason: reasonForStatus(response.status),
      message: `${transport.name} ${response.status}: ${response.status === 402 ? OUT_OF_CREDIT : ""}${text.slice(0, 500)}`,
    });
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch (e) {
    throw new DecisionError({ reason: "decode", message: String(e) });
  }
  const decoded = decodeDecisionResponse(transport.unwrap(json));
  if (decoded === null) throw new DecisionError({ reason: "decode", message: "unexpected response shape" });
  return decoded;
};

/**
 * Sends one request body and retries transient errors up to `MAX_RETRIES`
 * times, with exponential backoff. After `signal` aborts, it does not retry.
 */
const send = async (transport: Transport, body: unknown, signal?: AbortSignal): Promise<DecisionResponse> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await sendOnce(transport, body, signal);
    } catch (e) {
      if (!(e instanceof DecisionError) || signal?.aborted === true) throw e;
      if (!isTransient(e) || attempt > MAX_RETRIES) throw e;
      const delay = RETRY_BASE_MS * 2 ** (attempt - 1);
      const random = Math.random();
      await transport.sleep(delay * 0.8 * (1 - random) + delay * 1.2 * random, signal);
    }
  }
};

const makeModel = (transport: Transport, cache: AnswerCache = noCache): DecisionModel => ({
  name: transport.name,
  evaluate: async (request, signal) => {
    const parts = chunk(Object.entries(request.questions), transport.maxQuestions);
    const responses = await mapConcurrent(
      parts,
      4,
      async (entries, partSignal) => {
        const body = { model: transport.name, state: request.state, questions: Object.fromEntries(entries) };
        const key = await hashJson(body);
        const questions = Object.fromEntries(entries);
        // Check cached answers again, because storage can hold entries from older code.
        const raw = await cache.get(key);
        partSignal.throwIfAborted();
        const hit = raw === undefined ? null : decodeDecisionResponse(raw);
        if (hit !== null && validateAnswers(questions, hit) === null) return hit;
        const fresh = await send(transport, body, partSignal);
        const invalid = validateAnswers(questions, fresh);
        if (invalid !== null) throw new DecisionError({ reason: "decode", message: invalid });
        await cache.set(key, fresh);
        return fresh;
      },
      signal,
    );
    return {
      model: responses[0]?.model ?? transport.name,
      answers: Object.assign({}, ...responses.map((r) => r.answers)),
      usage: { input_tokens: responses.reduce((n, r) => n + r.usage.input_tokens, 0) },
    } satisfies DecisionResponse;
  },
});

// ── Providers ───────────────────────────────────────────────────────────────

export interface ModelOptions {
  /**
   * The provider's model name. Defaults to "jev-latest" for Jev and "clef"
   * for Clef. Pin a version ("jev-1.14.0") for stable judgments. `openrouter`
   * takes its model as an argument and ignores this.
   */
  readonly model?: string;
  /**
   * The most questions in one request. Larger requests are split. Defaults
   * to 200 for Jev and 64 for Clef and OpenRouter. Set it for a model that
   * accepts fewer. Clef accepts at most 64, so a larger value is cut to 64.
   * Each provider throws a `bad_request` error for a value that is not a
   * whole number of 1 or more.
   */
  readonly maxQuestions?: number;
  /** Checked before each request, and given each new response. */
  readonly cache?: AnswerCache;
  /**
   * Waits before each retry. Defaults to a timer. Replace it in tests to
   * retry without the wait. It must reject when the signal aborts.
   * Otherwise one more request is sent after the abort.
   */
  readonly sleep?: Sleep;
}

/**
 * Returns the question limit for one provider: `requested`, or `fallback`
 * when it is not set, and never more than `cap`. Throws a `bad_request`
 * error for a `requested` that is not a whole number of 1 or more.
 */
const questionLimit = (requested: number | undefined, fallback: number, cap = Infinity): number => {
  if (requested === undefined) return Math.min(fallback, cap);
  if (!Number.isInteger(requested) || requested < 1)
    throw new DecisionError({
      reason: "bad_request",
      message: `maxQuestions must be a whole number of 1 or more, and ${requested} is not.`,
    });
  return Math.min(requested, cap);
};

/**
 * TypeSafe's Jev (typesafe.ai). Requests are split into chunks of 200
 * questions unless `options.maxQuestions` is set. The TypeSafe API reference
 * states no question limit, and a body limit of 32 MiB.
 */
export const jev = (apiKey: string, options: ModelOptions = {}): DecisionModel =>
  makeModel(
    {
      name: options.model ?? "jev-latest",
      maxQuestions: questionLimit(options.maxQuestions, 200),
      send: (body, signal) => postJson("https://api.typesafe.ai/v1/systemone", apiKey, body, signal),
      unwrap: (json) => json,
      sleep: options.sleep ?? timerSleep,
    },
    options.cache,
  );

/** The most questions that Workers AI accepts in one Clef request. */
const CLEF_MAX_QUESTIONS = 64;

/**
 * Cloudflare's Clef on Workers AI. `apiToken` is a Cloudflare API token that
 * can run Workers AI for the account. The API caps a request at 64
 * questions. The model is a Clef model name on Workers AI, such as "clef",
 * "clef-flash" or "clef-2".
 */
export const clef = (accountId: string, apiToken: string, options: ModelOptions = {}): DecisionModel => {
  const model = options.model ?? "clef";
  // Account IDs are 32 hex characters. Encode anything else so that it cannot change the URL path.
  const account = /^[0-9a-f]{32}$/i.test(accountId) ? accountId : encodeURIComponent(accountId);
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/cloudflare/${encodeURIComponent(model)}`;
  return makeModel(
    {
      name: model,
      maxQuestions: questionLimit(options.maxQuestions, CLEF_MAX_QUESTIONS, CLEF_MAX_QUESTIONS),
      send: (body, signal) => postJson(url, apiToken, body, signal),
      unwrap: (json) => (isRecord(json) && "result" in json ? json["result"] : json),
      sleep: options.sleep ?? timerSleep,
    },
    options.cache,
  );
};

/**
 * Fills in what OpenRouter's schema leaves optional on one answer. A choice
 * or score answer with no probabilities gets probability 1 on its own
 * answer, and one with no confidence gets its highest probability. Throws a
 * `decode` error for a question that the provider refused. Other values pass
 * through for `decodeDecisionResponse` to check.
 */
const completeAnswer = (id: string, answer: unknown): unknown => {
  if (!isRecord(answer)) return answer;
  if (answer["type"] === "refusal") throw new DecisionError({ reason: "decode", message: `${id}: refused` });
  if (answer["type"] !== "choice" && answer["type"] !== "score") return answer;
  const own = answer["type"] === "choice" ? answer["choice"] : answer["score"];
  const key = typeof own === "number" ? String(Math.round(own)) : typeof own === "string" ? own : null;
  if (key === null) return answer;
  const probabilities = decodeProbabilities(answer["probabilities"]) ?? { [key]: 1 };
  const confidence =
    typeof answer["confidence"] === "number" ? answer["confidence"] : Math.max(0, ...Object.values(probabilities));
  return { ...answer, probabilities, confidence };
};

/**
 * Google's Decisions API allows only letters, digits, `_` and `-` in a
 * question key. `encodeKey` writes every other character, and `-` itself, as
 * `-` and two hex digits of its code, so "c0.relation" becomes
 * "c0-2Erelation". `decodeKey` reverses it. Characters above U+00FF are not
 * supported; the judge's ids are ASCII.
 */
const encodeKey = (id: string): string =>
  id.replace(/[^A-Za-z0-9_]/g, (c) => `-${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
const decodeKey = (key: string): string =>
  key.replace(/-([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

const mapKeys = (record: Readonly<Record<string, unknown>>, f: (key: string) => string) =>
  Object.fromEntries(Object.entries(record).map(([k, v]) => [f(k), v]));

/**
 * A decision model through OpenRouter's alpha Decisions API
 * (openrouter.ai). `model` is an OpenRouter model id, such as
 * "perplexity/pplx-decider-v1.2". The API states no question limit and says
 * that limits depend on the model's provider, so requests carry 64 questions
 * unless `options.maxQuestions` is set. A model that accepts fewer answers
 * a larger request with a 4xx, and the `DecisionError` message has its text.
 * OpenRouter passes question keys to the provider as they are, so keys for a
 * `google/` model are encoded on the way out and decoded on the way back.
 */
export const openrouter = (apiKey: string, model: string, options: Omit<ModelOptions, "model"> = {}): DecisionModel => {
  const safeKeys = model.startsWith("google/");
  return makeModel(
    {
      name: model,
      maxQuestions: questionLimit(options.maxQuestions, 64),
      send: (body, signal) =>
        postJson(
          "https://openrouter.ai/api/alpha/decisions",
          apiKey,
          safeKeys && isRecord(body) && isRecord(body["questions"])
            ? { ...body, questions: mapKeys(body["questions"], encodeKey) }
            : body,
          signal,
        ),
      unwrap: (json) =>
        isRecord(json) && isRecord(json["answers"])
          ? {
              ...json,
              answers: Object.fromEntries(
                Object.entries(json["answers"]).map(([key, answer]) => {
                  const id = safeKeys ? decodeKey(key) : key;
                  return [id, completeAnswer(id, answer)];
                }),
              ),
            }
          : json,
      sleep: options.sleep ?? timerSleep,
    },
    options.cache,
  );
};

// ── A model from config ─────────────────────────────────────────────────────

/**
 * The values that select a provider and its credentials. They are loose
 * strings because they come from environment variables and secrets.
 * `modelFromConfig` trims each one and treats an empty one as not set.
 */
export interface ModelConfig {
  /** "jev", "clef" or "openrouter", in any case. Defaults to "jev". */
  readonly provider?: string | undefined;
  /**
   * The provider's model name. jev and clef have a default. openrouter needs
   * an OpenRouter model id, such as "perplexity/pplx-decider-v1.2".
   */
  readonly model?: string | undefined;
  /** The TypeSafe key for jev. The Cloudflare API token for clef. The OpenRouter key for openrouter. */
  readonly apiKey?: string | undefined;
  /** The Cloudflare account ID. Only clef needs it. */
  readonly accountId?: string | undefined;
  /**
   * The most questions in one request, as digits: "16". Each provider has a
   * default. See `ModelOptions.maxQuestions`.
   */
  readonly maxQuestions?: string | undefined;
}

/** A `ModelConfig` value that holds a credential. */
type Credential = "apiKey" | "accountId";

/** Makes one provider's model from config values that are trimmed and not empty. */
type Provider = (config: ModelConfig, options: ModelOptions) => DecisionModel;

/**
 * Returns a `Provider` that needs the credentials in `needs`. Each entry
 * maps a credential to the words that name it in an error. `make` gets
 * those credentials. The provider throws an `auth` error for the first one
 * that is not set.
 */
const provider =
  <K extends Credential>(
    name: string,
    needs: Readonly<Record<K, string>>,
    make: (credentials: Readonly<Record<K, string>>, options: ModelOptions) => DecisionModel,
  ): Provider =>
  (config, options) => {
    const credentials = Object.fromEntries(
      (Object.entries(needs) as [K, string][]).map(([key, words]) => {
        const value = config[key];
        if (value === undefined)
          throw new DecisionError({ reason: "auth", message: `The ${name} provider needs ${key}, ${words}.` });
        return [key, value];
      }),
    ) as Record<K, string>;
    return make(credentials, options);
  };

/** The providers `modelFromConfig` can make, by name. To add a provider, add an entry. */
const PROVIDER_TABLE = {
  jev: provider("jev", { apiKey: "the TypeSafe API key" }, ({ apiKey }, options) => jev(apiKey, options)),
  clef: provider(
    "clef",
    { apiKey: "the Cloudflare API token", accountId: "the Cloudflare account ID" },
    ({ apiKey, accountId }, options) => clef(accountId, apiKey, options),
  ),
  openrouter: provider("openrouter", { apiKey: "the OpenRouter API key" }, ({ apiKey }, options) => {
    // OpenRouter serves many decision models and none of them is the usual choice, so there is no default.
    if (options.model === undefined)
      throw new DecisionError({
        reason: "bad_request",
        message: 'The openrouter provider needs model, an OpenRouter model id such as "perplexity/pplx-decider-v1.2".',
      });
    return openrouter(apiKey, options.model, options);
  }),
} as const satisfies Record<string, Provider>;

/** The name of a provider that `modelFromConfig` can make. */
export type ProviderName = keyof typeof PROVIDER_TABLE;

/** The provider names that `ModelConfig.provider` accepts. The first is the default. */
export const PROVIDERS = Object.keys(PROVIDER_TABLE) as readonly ProviderName[];

const isProviderName = (name: string): name is ProviderName => Object.hasOwn(PROVIDER_TABLE, name);

/** Trims `value`. Returns undefined for a value that is missing or blank. */
const setting = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

/** Writes `names` as an English list: "jev, clef and openrouter". */
const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * Reads `config.maxQuestions`. Returns undefined when it is not set. Throws
 * a `bad_request` error for a value that is not a whole number of 1 or more.
 */
const questionLimitSetting = (value: string | undefined): number | undefined => {
  const text = setting(value);
  if (text === undefined) return undefined;
  const limit = /^\d+$/.test(text) ? Number(text) : 0;
  if (limit < 1)
    throw new DecisionError({
      reason: "bad_request",
      message: `maxQuestions must be a whole number of 1 or more, and ${JSON.stringify(text)} is not.`,
    });
  return limit;
};

/**
 * Returns the `DecisionModel` that `config` describes, so that an app can
 * choose its provider with environment variables. `options.cache` and
 * `options.sleep` go to the provider. `config.model` and
 * `config.maxQuestions` are used in place of the same options.
 *
 * Throws a `DecisionError` at once, before any request: `bad_request` for a
 * provider that is not in `PROVIDERS`, for an openrouter config with no
 * model, and for a `maxQuestions` that is not a whole number of 1 or more,
 * and `auth` for a credential that the provider needs and `config` does not
 * set. The message names the value.
 */
export const modelFromConfig = (
  config: ModelConfig,
  options: Pick<ModelOptions, "cache" | "sleep"> = {},
): DecisionModel => {
  const name = setting(config.provider)?.toLowerCase() ?? "jev";
  if (!isProviderName(name))
    throw new DecisionError({
      reason: "bad_request",
      message: `Unknown provider ${JSON.stringify(name)}. The providers are ${listed(PROVIDERS)}.`,
    });
  const model = setting(config.model);
  const maxQuestions = questionLimitSetting(config.maxQuestions);
  return PROVIDER_TABLE[name](
    { apiKey: setting(config.apiKey), accountId: setting(config.accountId) },
    {
      ...options,
      ...(model === undefined ? {} : { model }),
      ...(maxQuestions === undefined ? {} : { maxQuestions }),
    },
  );
};
