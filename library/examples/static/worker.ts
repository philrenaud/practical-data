/**
 * The whole server side of the static example: one route that judges tables,
 * and static files for everything else.
 */
import { modelFromConfig } from "practical-data";
import { createHandler, memoryCache, type Handler } from "practical-data/server";

interface Env {
  /** "jev" or "clef". Set in wrangler.jsonc, or in .dev.vars for `wrangler dev`. */
  readonly PD_PROVIDER?: string;
  /** The provider's model name. Each provider has a default. */
  readonly PD_MODEL?: string;
  /** The Cloudflare account ID. Only clef needs it. */
  readonly PD_ACCOUNT_ID?: string;
  /** Set in .dev.vars for `wrangler dev`, or with `wrangler secret put` when deployed. */
  readonly PD_API_KEY?: string;
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
}

// A Worker gets its secrets with each request, so the handler is made on the
// first one. The cache then lasts as long as the isolate does. The handler
// makes the model itself, so a missing key is a 502 that says so and a line
// in the log, and not an exception here.
let handle: Handler | undefined;

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== "/api/shade") return env.ASSETS.fetch(request);
    handle ??= createHandler({
      model: () =>
        modelFromConfig(
          { provider: env.PD_PROVIDER, model: env.PD_MODEL, apiKey: env.PD_API_KEY, accountId: env.PD_ACCOUNT_ID },
          { cache: memoryCache() },
        ),
    });
    return handle(request);
  },
};
