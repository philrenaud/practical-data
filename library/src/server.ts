/**
 * A request handler that judges tables on the server, so the model's API key
 * never reaches the browser. It takes a web-standard `Request` and returns a
 * `Response`, which is what Cloudflare Workers, SvelteKit, Next.js route
 * handlers, Hono, Bun and Deno pass and expect.
 *
 *   const handle = createHandler({
 *     model: () => modelFromConfig({ apiKey: env.PD_API_KEY }, { cache: memoryCache() }),
 *   });
 *   export const POST = ({ request }) => handle(request);
 *
 * `shade(table, { endpoint })` from `practical-data/dom` posts to it.
 */
import { judge, type Cell, type JudgeFailure, type TableInput } from "./index.ts";
import { DecisionError, type AnswerCache, type DecisionModel, type DecisionResponse } from "./judge/model.ts";
import type { FailureReason } from "./types.ts";

/** The most that one request may hold. A request over any limit gets a 413 and the model is not called. */
export interface Limits {
  /** Bytes of request body. */
  readonly bytes: number;
  readonly tables: number;
  /** Rows in one table. */
  readonly rows: number;
  /** Columns in one table. */
  readonly columns: number;
  /** Characters in one cell, header or title. */
  readonly cellLength: number;
}

export const DEFAULT_LIMITS: Limits = { bytes: 2_000_000, tables: 20, rows: 1000, columns: 60, cellLength: 300 };

/** A failure the handler answered for, as `onError` gets it. */
export interface HandlerFailure {
  /**
   * The status of the response. 502 when the model failed and no table was
   * judged. 500 for an error that is not a `DecisionError`. 200 when the
   * judgment was sent without something: see `table`.
   */
  readonly status: 200 | 500 | 502;
  /** The kind of model failure, or "internal" for an error that is not a `DecisionError`. */
  readonly reason: FailureReason | "internal";
  /**
   * The error's message, made safe to log. It is one line of at most 300
   * characters, and text from the request's tables is replaced with
   * "[table text]", because a provider's error can quote the request.
   */
  readonly message: string;
  /**
   * With status 200, the id of the table that is missing from the judgment.
   * Not set with status 200 when the request for shared scales failed, so
   * each table kept its own scale. Never set with another status.
   */
  readonly table?: string;
  /** The error as it was thrown. Its message is whole, and can quote the tables. */
  readonly error: unknown;
  /** The request that failed. Its body has been read. */
  readonly request: Request;
}

export interface HandlerOptions {
  /**
   * The decision model, or a function that returns it. The handler calls the
   * function on the first request that needs the model and keeps the result.
   * A function that throws, such as `modelFromConfig` without a key, gives
   * that request a 502 and is called again on the next one.
   */
  readonly model: DecisionModel | (() => DecisionModel);
  /**
   * Origins that may call the handler from a browser. Requests with any
   * other `Origin` header get a 403. Leave it out when the handler is on the
   * same origin as the pages that call it.
   */
  readonly allowOrigin?: readonly string[];
  readonly limits?: Partial<Limits>;
  /**
   * Called for each failure that is not the caller's doing: a model call
   * that failed, a model that could not be made, a table left out of a
   * judgment, and an error that is not a `DecisionError`. The response never
   * carries the error's message, so this is where to read it. Without this
   * option, each failure is one `console.error` line: the path, the status,
   * the reason and `HandlerFailure.message`. Requests answered 400, 403,
   * 405 or 413 are not passed.
   */
  readonly onError?: (failure: HandlerFailure) => void;
}

/** The body the handler reads. `shade` sends it. */
export interface ShadeRequest {
  readonly tables: readonly TableInput[];
  /** The page's language ("de", "pt-BR"). */
  readonly lang?: string;
  /** The page's title, as context for the model. */
  readonly title?: string;
}

/** Takes a web-standard `Request` and resolves to a `Response`. It rejects only when `onError` throws. */
export type Handler = (request: Request) => Promise<Response>;

/** A request the handler turns down, with the HTTP status that says why. */
class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const isRecord = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const text = (x: unknown, limit: number): string | undefined => (typeof x === "string" ? x.slice(0, limit) : undefined);

/** Reads one table from untrusted JSON. Throws a `Refusal` that names the first field that is wrong or too large. */
const readTable = (x: unknown, at: string, limits: Limits): TableInput => {
  if (!isRecord(x)) throw new Refusal(400, `${at}: expected a table`);
  const { headers, rows } = x;
  if (!Array.isArray(headers) || !headers.every((h) => typeof h === "string"))
    throw new Refusal(400, `${at}.headers: expected a list of strings`);
  if (!Array.isArray(rows)) throw new Refusal(400, `${at}.rows: expected a list of rows`);
  if (headers.length > limits.columns) throw new Refusal(413, `${at}: more than ${limits.columns} columns`);
  if (rows.length > limits.rows) throw new Refusal(413, `${at}: more than ${limits.rows} rows`);
  const tooLong = (s: string) => s.length > limits.cellLength;
  if ((headers as string[]).some(tooLong))
    throw new Refusal(413, `${at}.headers: a header is over ${limits.cellLength} characters`);
  const cells = rows.map((row: unknown, r): Cell[] => {
    if (!Array.isArray(row)) throw new Refusal(400, `${at}.rows[${r}]: expected a list of cells`);
    return row.slice(0, headers.length).map((cell: unknown, c): Cell => {
      if (cell === null || (typeof cell === "number" && Number.isFinite(cell))) return cell;
      if (typeof cell !== "string")
        throw new Refusal(400, `${at}.rows[${r}][${c}]: expected a string, a number or null`);
      if (tooLong(cell)) throw new Refusal(413, `${at}.rows[${r}][${c}]: over ${limits.cellLength} characters`);
      return cell;
    });
  });
  const id = text(x["id"], 64);
  return {
    ...(id === undefined ? {} : { id }),
    title: text(x["title"], limits.cellLength) ?? null,
    headers: headers as string[],
    rows: cells,
  };
};

/** Reads a request body from untrusted JSON. Throws a `Refusal`. */
const readBody = (raw: string, limits: Limits): ShadeRequest => {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Refusal(400, "body is not JSON");
  }
  if (!isRecord(json) || !Array.isArray(json["tables"])) throw new Refusal(400, "tables: expected a list");
  if (json["tables"].length > limits.tables) throw new Refusal(413, `more than ${limits.tables} tables`);
  const tables = json["tables"].map((t: unknown, i) => readTable(t, `tables[${i}]`, limits));
  const [lang, title] = [text(json["lang"], 35), text(json["title"], limits.cellLength)];
  return { tables, ...(lang === undefined ? {} : { lang }), ...(title === undefined ? {} : { title }) };
};

/** Reads at most `limit` bytes of the body as text. Throws a 413 `Refusal` for a longer body. */
const readText = async (request: Request, limit: number): Promise<string> => {
  if (Number(request.headers.get("content-length") ?? 0) > limit) throw new Refusal(413, `body over ${limit} bytes`);
  const reader = request.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Refusal(413, `body over ${limit} bytes`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
};

/** The most characters of an error's message that `HandlerFailure.message` keeps. */
const MESSAGE_LIMIT = 300;
/** The shortest table text that is removed from a message. Shorter text, such as "7", is too often the provider's own. */
const MIN_REDACTED = 3;
const REDACTED = "[table text]";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Returns `message` as one line of at most `MESSAGE_LIMIT` characters, with
 * the text of `body` removed. Every title, header and cell of
 * `MIN_REDACTED` characters or more is replaced where it stands as whole
 * words, in any letter case, as it was sent and as JSON writes it. A word
 * of the provider's own that is also a header, such as "model", goes too.
 */
const safeMessage = (message: string, body: ShadeRequest | undefined): string => {
  const lower = message.toLowerCase();
  const found = new Set<string>();
  const look = (value: Cell | undefined) => {
    const written = String(value ?? "").trim();
    for (const form of [written, JSON.stringify(written).slice(1, -1)])
      if (form.length >= MIN_REDACTED && lower.includes(form.toLowerCase())) found.add(form);
  };
  look(body?.title);
  for (const table of body?.tables ?? []) {
    look(table.title);
    table.headers.forEach(look);
    for (const row of table.rows) row.forEach(look);
  }
  // Longer text first, so that a cell is replaced whole where a shorter cell is part of it.
  const texts = [...found].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const echoed = new RegExp(`(?<![\\p{L}\\p{N}])(?:${texts.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const redacted = texts.length === 0 ? message : message.replace(echoed, REDACTED);
  const line = redacted.replace(/\s+/g, " ").trim();
  return line.length > MESSAGE_LIMIT ? `${line.slice(0, MESSAGE_LIMIT)}…` : line;
};

/** Logs one line for a failure. The path has no query string, and the table's id is quoted because the caller chose it. */
const logFailure = ({ status, reason, message, table, request }: HandlerFailure): void => {
  const what = status !== 200 ? "" : table === undefined ? ", shared scales" : `, table ${JSON.stringify(table)}`;
  console.error(`practical-data: ${new URL(request.url).pathname} ${status} ${reason}${what}: ${message}`);
};

/**
 * Returns a handler for POST requests that carry a `ShadeRequest`. It
 * answers 200 with the judgment, 400 for a malformed body, 403 for an origin
 * that `allowOrigin` does not list, 405 for other methods, 413 for a body
 * over the limits, 502 when the model fails or cannot be made, and 500 for
 * any other error. A 502 names the failure's kind and never the provider's
 * message, which can quote the request or name the account. The message
 * goes to `onError`, or to `console.error` without it.
 */
export const createHandler = (options: HandlerOptions): Handler => {
  const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits };
  const report = options.onError ?? logFailure;
  let made: DecisionModel | undefined;
  return async (request) => {
    const origin = request.headers.get("origin");
    const allowed = options.allowOrigin === undefined || origin === null || options.allowOrigin.includes(origin);
    const cors: Record<string, string> =
      options.allowOrigin !== undefined && origin !== null && allowed
        ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
        : {};
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      new Response(body === null ? null : JSON.stringify(body), {
        status,
        headers: { ...(body === null ? {} : { "Content-Type": "application/json" }), ...cors, ...headers },
      });
    if (!allowed) return reply(403, { error: "origin not allowed" });
    if (request.method === "OPTIONS")
      return reply(204, null, {
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      });
    if (request.method !== "POST") return reply(405, { error: "method not allowed" }, { Allow: "POST, OPTIONS" });
    let body: ShadeRequest | undefined;
    const fail = (status: HandlerFailure["status"], error: unknown, table?: string): void => {
      const known = error instanceof DecisionError;
      report({
        status,
        reason: known ? error.reason : "internal",
        message: safeMessage(known ? error.message : String(error), body),
        ...(table === undefined ? {} : { table }),
        error,
        request,
      });
    };
    try {
      body = readBody(await readText(request, limits.bytes), limits);
      const { tables, ...context } = body;
      const model = (made ??= typeof options.model === "function" ? options.model() : options.model);
      const onFailure = ({ table, error }: JudgeFailure) => fail(200, error, table ?? undefined);
      return reply(200, await judge(tables, { model, ...context, onFailure }));
    } catch (e) {
      if (e instanceof Refusal) return reply(e.status, { error: e.message });
      if (e instanceof DecisionError) {
        fail(502, e);
        return reply(502, { error: "model", reason: e.reason });
      }
      fail(500, e);
      return reply(500, { error: "internal" });
    }
  };
};

/**
 * An in-memory `AnswerCache` that keeps the `size` most recently used
 * answers. Pass it to a model so that a table judged once is not sent to the
 * provider again while the process lives. For a cache that outlives the
 * process, implement `AnswerCache` over a key-value store.
 */
export const memoryCache = (size = 500): AnswerCache => {
  const entries = new Map<string, DecisionResponse>();
  return {
    get: async (key) => {
      const hit = entries.get(key);
      if (hit === undefined) return undefined;
      // A Map iterates in insertion order, so moving a hit to the end makes the first key the least recently used.
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    },
    set: async (key, value) => {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > size) entries.delete(entries.keys().next().value!);
    },
  };
};
