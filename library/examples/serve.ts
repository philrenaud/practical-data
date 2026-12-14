/**
 * Serves the example page at http://localhost:4173, four ways to shade one
 * table: in the browser through an endpoint, on the server with no script,
 * with a script tag, and with `data-pd` attributes in the markup.
 *
 *   npm run build && TYPESAFE_API_KEY=... npm run example
 *
 * With PD_RECORDED=1 the model answers from test/recordings, which is how
 * scripts/e2e.ts runs it without a key.
 */
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import {
  cellStyles,
  DecisionError,
  jev,
  judge,
  modelFromConfig,
  type DecisionModel,
  type TableInput,
} from "../src/index.ts";
import { createHandler, memoryCache, type Handler } from "../src/server.ts";
import { recordedModel } from "../test/helpers.ts";

const PORT = Number(process.env["PORT"] ?? 4173);
const model =
  process.env["PD_RECORDED"] === "1"
    ? recordedModel()
    : jev(process.env["TYPESAFE_API_KEY"] ?? "", { cache: memoryCache() });
const handle = createHandler({ model });

/** A model whose every request fails with `error`. */
const failing = (error: unknown): DecisionModel => ({
  name: "failing",
  evaluate: async () => {
    throw error;
  },
});

/**
 * Endpoints that each fail in one way. The page does not use them.
 * scripts/e2e.ts posts to them to check what `shade` rejects with and what
 * the handler logs.
 */
const BROKEN: Readonly<Record<string, Handler>> = {
  "/api/no-key": createHandler({ model: () => modelFromConfig({}) }),
  "/api/no-credit": createHandler({
    model: failing(
      new DecisionError({
        reason: "bad_request",
        message: 'openrouter 402: {"error":{"message":"This account is out of credit","code":402}}',
      }),
    ),
  }),
  "/api/bug": createHandler({ model: failing(new TypeError("fetch failed")) }),
  "/api/small": createHandler({ model, limits: { rows: 2 } }),
};

const phones: TableInput = {
  id: "phones",
  title: "Phones compared",
  headers: ["Phone", "Price", "Battery", "Weight", "Camera score"],
  rows: [
    ["Pixel 11", "$799", "31 h", "198 g", 154],
    ["iPhone 18", "$899", "27 h", "172 g", 151],
    ["Galaxy S27", "$859", "29 h", "168 g", 149],
    ["Nothing 4", "$549", "33 h", "190 g", 128],
    ["Fairphone 6", "$629", "24 h", "212 g", 117],
  ],
};

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

type Styles = ReturnType<typeof cellStyles>;

/**
 * The table as HTML. With `styles`, each shaded cell carries its colors
 * inline, as `light-dark()` pairs so that one response serves both color
 * schemes.
 */
const tableHtml = (table: TableInput, attrs: string, styles?: { light: Styles; dark: Styles }) =>
  `<table ${attrs}><caption>${escape(table.title ?? "")}</caption><thead><tr>${table.headers
    .map((h) => `<th>${escape(h)}</th>`)
    .join("")}</tr></thead><tbody>${table.rows
    .map(
      (row, r) =>
        `<tr>${row
          .map((cell, c) => {
            const [light, dark] = [styles?.light[r]?.[c], styles?.dark[r]?.[c]];
            const pair = (l: string | undefined, d: string | undefined) =>
              `light-dark(${l ?? "inherit"}, ${d ?? "inherit"})`;
            const style =
              light == null || dark == null
                ? ""
                : ` style="background:${pair(light.background, dark.background)}${
                    light.color || dark.color ? `;color:${pair(light.color, dark.color)}` : ""
                  }"`;
            return `<td${style}>${escape(String(cell ?? ""))}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("")}</tbody></table>`;

/** The page's colors in each scheme, as examples/index.html sets them. The server cannot read them from the browser. */
const LIGHT = { background: "#fbfaf7", text: "#1d1c1a" };
const DARK = { background: "#14161a", text: "#e9e7e2" };

const page = async () => {
  const judgment = await judge(phones, { model });
  const judged = judgment.tables[0];
  const template = await readFile(new URL("./index.html", import.meta.url), "utf8");
  return template
    .replace("<!--runtime-->", tableHtml(phones, 'id="runtime"'))
    .replace(
      "<!--server-->",
      tableHtml(
        phones,
        'id="server"',
        judged && { light: cellStyles(phones, judged, LIGHT), dark: cellStyles(phones, judged, DARK) },
      ),
    )
    .replace("<!--global-->", tableHtml(phones, 'id="global"'));
};

const TYPES: Record<string, string> = { js: "text/javascript", html: "text/html; charset=utf-8" };

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const send = (status: number, type: string, body: string | Uint8Array) => {
    res.writeHead(status, { "Content-Type": type });
    res.end(body);
  };
  try {
    const endpoint = url.pathname === "/api/shade" ? handle : BROKEN[url.pathname];
    if (endpoint !== undefined) {
      // Node's http module predates Request and Response, so convert in and out.
      const request = new Request(url, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(req.method === "POST" ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}),
      } as RequestInit);
      const response = await endpoint(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(new Uint8Array(await response.arrayBuffer()));
    } else if (url.pathname === "/") {
      send(200, TYPES["html"]!, await page());
    } else if (/^\/dist\/[\w./-]+\.js$/.test(url.pathname) && !url.pathname.includes("..")) {
      send(200, TYPES["js"]!, await readFile(new URL(`..${url.pathname}`, import.meta.url)));
    } else {
      send(404, "text/plain", "not found");
    }
  } catch (e) {
    send(500, "text/plain", String(e));
  }
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
