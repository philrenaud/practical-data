import { test } from "node:test";
import assert from "node:assert/strict";
import { providerProblem } from "../src/ext/problems.ts";
import { DEFAULT_SETTINGS } from "../src/ext/settings.ts";

const openrouter = { ...DEFAULT_SETTINGS, provider: "openrouter" as const, openrouterModel: "acme/decider-9" };

test("a rejected OpenRouter key says which service turned it down", () => {
  assert.equal(providerProblem("auth", openrouter), "OpenRouter didn't accept your key. Check it in Options.");
});

test("an OpenRouter account with no credit says where to add it", () => {
  assert.equal(
    providerProblem("out_of_credit", openrouter),
    "Your OpenRouter account is out of credit. Add credit at openrouter.ai, or pick another provider in Options.",
  );
});

test("a model id OpenRouter doesn't have is named back to the user", () => {
  assert.equal(
    providerProblem("unknown_model", openrouter),
    "OpenRouter has no decision model called acme/decider-9. Check the model id in Options.",
  );
});

test("an OpenRouter request the model turns down points at the question limit", () => {
  assert.equal(
    providerProblem("bad_request", openrouter),
    "The model turned the request down. If it takes fewer questions at a time, lower Questions per request in Options.",
  );
});

test("missing host access says how to grant it", () => {
  assert.equal(
    providerProblem("permission", openrouter),
    "Practical Data isn't allowed to reach openrouter.ai. Select Save in Options to allow it.",
  );
});

test("Jev and Clef name their own services", () => {
  assert.equal(
    providerProblem("auth", { ...DEFAULT_SETTINGS, provider: "jev" }),
    "TypeSafe didn't accept your key. Check it in Options.",
  );
  assert.equal(
    providerProblem("out_of_credit", { ...DEFAULT_SETTINGS, provider: "clef" }),
    "Your Cloudflare account is out of credit. Add credit at cloudflare.com, or pick another provider in Options.",
  );
});

test("reasons with no provider-specific sentence return null", () => {
  assert.equal(providerProblem("rate_limited", openrouter), null);
  assert.equal(providerProblem("bad_request", { ...DEFAULT_SETTINGS, provider: "jev" }), null);
  assert.equal(providerProblem("auth", DEFAULT_SETTINGS), null);
});
