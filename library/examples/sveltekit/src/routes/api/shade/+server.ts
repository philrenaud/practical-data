/** The endpoint that `shade()` posts tables to. The key stays on the server. */
import { model } from "#lib/server/model.ts";
import { createHandler } from "practical-data/server";
import type { RequestHandler } from "./$types";

const handle = createHandler({ model });

export const POST: RequestHandler = ({ request }) => handle(request);
