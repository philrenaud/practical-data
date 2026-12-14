import { defineEnvVars } from "@sveltejs/kit/env";

/** Reads a variable that may be absent. A missing one becomes an empty one, so the site still starts and the pages can say what is wrong. */
const optional = (value: string | undefined): string => value ?? "";

/**
 * The environment variables the app reads. All of them choose the decision
 * model, and are read when the server starts. A private one can only be
 * imported by server code.
 */
export const variables = defineEnvVars({
  PD_PROVIDER: {
    description: 'The decision model\'s provider: "jev", "clef" or "openrouter". Defaults to "jev".',
    schema: optional,
  },
  PD_MODEL: {
    description: "The provider's model name. jev and clef have a default, and openrouter needs one.",
    schema: optional,
  },
  PD_API_KEY: {
    description: "The TypeSafe key for jev, the Cloudflare API token for clef, or the OpenRouter key for openrouter.",
    schema: optional,
  },
  PD_ACCOUNT_ID: {
    description: "The Cloudflare account ID. Only clef needs it.",
    schema: optional,
  },
  PD_MAX_QUESTIONS: {
    description: "The most questions in one request, for a model that accepts fewer than the provider's default.",
    schema: optional,
  },
  TYPESAFE_API_KEY: {
    description: "The older name for Jev's key. It is used only when PD_API_KEY and PD_PROVIDER are not set.",
    schema: optional,
  },
});
