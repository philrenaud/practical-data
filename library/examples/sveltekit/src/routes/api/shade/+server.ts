/** The endpoint that `shade()` posts tables to. The key stays on the server. */
import { model } from "#lib/server/model.ts";
import { createHandler, type Handler } from "practical-data/server";
import type { RequestHandler } from "./$types";

let handle: Handler | undefined;

export const POST: RequestHandler = ({ request }) => {
  handle ??= createHandler({ model: model() });
  return handle(request);
};
