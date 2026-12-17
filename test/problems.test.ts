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

test("busy, unreachable and unreadable answers name the service", () => {
  assert.equal(
    providerProblem("rate_limited", openrouter),
    "OpenRouter is limiting requests right now. Try again in a minute.",
  );
  assert.equal(providerProblem("overloaded", openrouter), "OpenRouter is overloaded right now. Try again in a minute.");
  assert.equal(
    providerProblem("network", { ...DEFAULT_SETTINGS, provider: "clef" }),
    "Couldn't reach cloudflare.com. Check your connection and try again.",
  );
  assert.equal(
    providerProblem("decode", { ...DEFAULT_SETTINGS, provider: "jev" }),
    "TypeSafe sent back answers the extension couldn't read. Try again in a minute.",
  );
});

test("an OpenRouter model's unreadable answers suggest another model", () => {
  assert.equal(
    providerProblem("decode", openrouter),
    "acme/decider-9 sent back answers the extension couldn't read. Try again, or pick another model in Options.",
  );
});

test("on the options page, the sentences don't send the user to Options", () => {
  assert.equal(providerProblem("auth", openrouter, "options"), "OpenRouter didn't accept your key. Check it above.");
  assert.equal(
    providerProblem("unknown_model", openrouter, "options"),
    "OpenRouter has no decision model called acme/decider-9. Check the model above.",
  );
  assert.equal(
    providerProblem("permission", openrouter, "options"),
    "Practical Data isn't allowed to reach openrouter.ai. Select Save to allow it.",
  );
  assert.equal(
    providerProblem("out_of_credit", openrouter, "options"),
    "Your OpenRouter account is out of credit. Add credit at openrouter.ai, or pick another provider above.",
  );
  assert.equal(
    providerProblem("bad_request", openrouter, "options"),
    "The model turned the request down. If it takes fewer questions at a time, lower Questions per request.",
  );
  assert.equal(
    providerProblem("decode", openrouter, "options"),
    "acme/decider-9 sent back answers the extension couldn't read. Try again, or pick another model above.",
  );
});

test("reasons with no provider-specific sentence return null", () => {
  assert.equal(providerProblem("missing_config", openrouter), null);
  assert.equal(providerProblem("bad_request", { ...DEFAULT_SETTINGS, provider: "jev" }), null);
  assert.equal(providerProblem("auth", DEFAULT_SETTINGS), null);
});
