/**
 * The decision model, chosen by environment variables and made once for the
 * process. The endpoint and the server-rendered page share its cache.
 */
import { PD_ACCOUNT_ID, PD_API_KEY, PD_MAX_QUESTIONS, PD_MODEL, PD_PROVIDER, TYPESAFE_API_KEY } from "$app/env/private";
import { modelFromConfig, type DecisionModel } from "practical-data";
import { memoryCache } from "practical-data/server";

let made: DecisionModel | undefined;

/**
 * Returns the model. The first call makes it, so a missing key fails the
 * request that needs the model and not the start of the server. Throws a
 * `DecisionError` that names the value that is missing.
 */
export const model = (): DecisionModel =>
  (made ??= modelFromConfig(
    {
      provider: PD_PROVIDER,
      model: PD_MODEL,
      // TYPESAFE_API_KEY is Jev's key, so it stands in only when no provider is named. It is never sent to another provider.
      apiKey: PD_API_KEY || (PD_PROVIDER === "" ? TYPESAFE_API_KEY : ""),
      accountId: PD_ACCOUNT_ID,
      maxQuestions: PD_MAX_QUESTIONS,
    },
    { cache: memoryCache() },
  ));
