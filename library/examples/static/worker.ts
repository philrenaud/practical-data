/**
 * The whole server side of the static example: one route that judges tables,
 * and static files for everything else.
 */
import { jev } from "practical-data";
import { createHandler, memoryCache, type Handler } from "practical-data/server";

interface Env {
  /** Set in .dev.vars for `wrangler dev`, or with `wrangler secret put` when deployed. */
  readonly TYPESAFE_API_KEY?: string;
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
}

// A Worker gets its secrets with each request, so the handler is made on the
// first one. The cache then lasts as long as the isolate does.
let handle: Handler | undefined;

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== "/api/shade") return env.ASSETS.fetch(request);
    handle ??= createHandler({ model: jev(env.TYPESAFE_API_KEY ?? "", { cache: memoryCache() }) });
    return handle(request);
  },
};
