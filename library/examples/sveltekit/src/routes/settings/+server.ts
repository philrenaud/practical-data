/**
 * Saves one setting from a form post, then sends the reader back. Only a
 * page without JavaScript posts here. Everywhere else the controls change
 * the setting in the browser.
 */
import { COOKIES, readSettings, toCookies, withSetting, type SettingName } from "#lib/settings.ts";
import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

const YEAR_S = 60 * 60 * 24 * 365;

export const POST: RequestHandler = async ({ request, cookies }) => {
  const form = await request.formData();
  let settings = readSettings((name) => cookies.get(name));
  for (const [name, value] of form) if (typeof value === "string") settings = withSetting(settings, name, value);
  for (const [name, value] of Object.entries(toCookies(settings)))
    cookies.set(COOKIES[name as SettingName], value, { path: "/", maxAge: YEAR_S, httpOnly: false, sameSite: "lax" });
  // Only the path of the referring page is used, so the redirect cannot leave the site.
  const from = request.headers.get("referer");
  redirect(303, from === null ? "/" : new URL(from).pathname);
};
