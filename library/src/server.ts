/**
 * A request handler that judges tables on the server, so the model's API key
 * never reaches the browser. It takes a web-standard `Request` and returns a
 * `Response`, which is what Cloudflare Workers, SvelteKit, Next.js route
 * handlers, Hono, Bun and Deno pass and expect.
 *
 *   const model = modelFromConfig({ apiKey: env.PD_API_KEY }, { cache: memoryCache() });
 *   const handle = createHandler({ model });
 *   export const POST = ({ request }) => handle(request);
 *
 * `shade(table, { endpoint })` from `practical-data/dom` posts to it.
 */
import { judge, type Cell, type TableInput } from "./index.ts";
import { DecisionError, type AnswerCache, type DecisionModel, type DecisionResponse } from "./judge/model.ts";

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

export interface HandlerOptions {
  readonly model: DecisionModel;
  /**
   * Origins that may call the handler from a browser. Requests with any
   * other `Origin` header get a 403. Leave it out when the handler is on the
   * same origin as the pages that call it.
   */
  readonly allowOrigin?: readonly string[];
  readonly limits?: Partial<Limits>;
}

/** The body the handler reads. `shade` sends it. */
export interface ShadeRequest {
  readonly tables: readonly TableInput[];
  /** The page's language ("de", "pt-BR"). */
  readonly lang?: string;
  /** The page's title, as context for the model. */
  readonly title?: string;
}

/** Takes a web-standard `Request` and resolves to a `Response`. It rejects only on a bug. */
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

/**
 * Returns a handler for POST requests that carry a `ShadeRequest`. It
 * answers 200 with the judgment, 400 for a malformed body, 403 for an origin
 * that `allowOrigin` does not list, 405 for other methods, 413 for a body
 * over the limits, and 502 when the model fails. A 502 names the failure's
 * kind and never the provider's message, which can quote the request.
 */
export const createHandler = (options: HandlerOptions): Handler => {
  const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits };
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
    try {
      const body = readBody(await readText(request, limits.bytes), limits);
      const { tables, ...context } = body;
      return reply(200, await judge(tables, { model: options.model, ...context }));
    } catch (e) {
      if (e instanceof Refusal) return reply(e.status, { error: e.message });
      if (e instanceof DecisionError) return reply(502, { error: "model", reason: e.reason });
      throw e;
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
