/** The decision model, made once for the process. The endpoint and the server-rendered page share its cache. */
import { TYPESAFE_API_KEY } from "$app/env/private";
import { jev } from "practical-data";
import { memoryCache } from "practical-data/server";

export const model = jev(TYPESAFE_API_KEY, { cache: memoryCache() });
