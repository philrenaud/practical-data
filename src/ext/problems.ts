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
 * to the provider.
 */
export const providerProblem = (reason: string, s: Settings): string | null => {
  if (s.provider === "hosted") return null;
  const { name, site } = SERVICES[s.provider];
  if (reason === "auth") return `${name} didn't accept your key. Check it in Options.`;
  if (reason === "out_of_credit")
    return `Your ${name} account is out of credit. Add credit at ${site}, or pick another provider in Options.`;
  if (reason === "permission")
    return `Practical Data isn't allowed to reach ${site}. Select Save in Options to allow it.`;
  if (s.provider !== "openrouter") return null;
  if (reason === "unknown_model")
    return `OpenRouter has no decision model called ${s.openrouterModel || DEFAULT_OPENROUTER_MODEL}. Check the model id in Options.`;
  if (reason === "bad_request")
    return "The model turned the request down. If it takes fewer questions at a time, lower Questions per request in Options.";
  return null;
};
