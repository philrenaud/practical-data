import { defineEnvVars } from "@sveltejs/kit/env";

/** The environment variables the app reads. A private one can only be imported by server code. */
export const variables = defineEnvVars({
  TYPESAFE_API_KEY: {
    description: "The key for TypeSafe's decision model. It is read when the server starts.",
    // A missing key becomes an empty one, so the site still starts and the pages can say what is wrong.
    schema: (value) => value ?? "",
  },
});
