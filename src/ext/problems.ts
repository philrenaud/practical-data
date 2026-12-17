/** The sentences that the popup and the options page show for a provider's errors. */
import { DEFAULT_OPENROUTER_MODEL, type Settings } from "./settings.ts";

/** The company behind each provider that takes the user's own key, and the site where its account is managed. */
const SERVICES = {
  jev: { name: "TypeSafe", site: "typesafe.ai" },
  clef: { name: "Cloudflare", site: "cloudflare.com" },
  openrouter: { name: "OpenRouter", site: "openrouter.ai" },
} as const;

/**
 * Returns a sentence the user can act on for a failed judgment, or null when
 * the reason has no provider-specific sentence. `reason` is a
 * `DecisionErrorReason`, or "permission" when the extension lacks host access
 * to the provider. On the options page the sentences point at the fields
 * above the status line instead of at Options.
 */
export const providerProblem = (reason: string, s: Settings, place: "popup" | "options" = "popup"): string | null => {
  if (s.provider === "hosted") return null;
  const { name, site } = SERVICES[s.provider];
  const popup = place === "popup";
  const where = popup ? " in Options" : " above";
  if (reason === "auth") return `${name} didn't accept your key. Check it${where}.`;
  if (reason === "out_of_credit")
    return `Your ${name} account is out of credit. Add credit at ${site}, or pick another provider${where}.`;
  if (reason === "permission")
    return `Practical Data isn't allowed to reach ${site}. Select Save${popup ? " in Options" : ""} to allow it.`;
  if (reason === "rate_limited") return `${name} is limiting requests right now. Try again in a minute.`;
  if (reason === "overloaded") return `${name} is overloaded right now. Try again in a minute.`;
  if (reason === "network") return `Couldn't reach ${site}. Check your connection and try again.`;
  const model = s.openrouterModel || DEFAULT_OPENROUTER_MODEL;
  if (reason === "decode")
    return s.provider === "openrouter"
      ? `${model} sent back answers the extension couldn't read. Try again, or pick another model${where}.`
      : `${name} sent back answers the extension couldn't read. Try again in a minute.`;
  if (s.provider !== "openrouter") return null;
  if (reason === "unknown_model")
    return `OpenRouter has no decision model called ${model}. Check the ${popup ? "model id in Options" : "model above"}.`;
  if (reason === "bad_request")
    return `The model turned the request down. If it takes fewer questions at a time, lower Questions per request${popup ? " in Options" : ""}.`;
  return null;
};
