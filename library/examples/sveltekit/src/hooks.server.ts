import { COOKIES } from "#lib/settings.ts";
import type { Handle } from "@sveltejs/kit/hooks";

/** Writes the saved theme into the first response, so the page does not flash the wrong one. */
export const handle: Handle = ({ event, resolve }) => {
  const saved = event.cookies.get(COOKIES.theme);
  const theme = saved === "light" || saved === "dark" ? saved : "auto";
  return resolve(event, { transformPageChunk: ({ html }) => html.replace("%tally.theme%", theme) });
};
