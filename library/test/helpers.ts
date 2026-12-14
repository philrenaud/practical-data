/**
 * A model for tests: Jev behind recorded answers in test/recordings. A
 * request with no recording calls Jev with TYPESAFE_API_KEY and records the
 * answer; without the key it fails, so a test never passes on a guess.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { jev, type AnswerCache, type DecisionResponse } from "../src/index.ts";

const DIR = "test/recordings";

const recordings: AnswerCache = {
  get: (key) =>
    readFile(`${DIR}/${key}.json`, "utf8").then(
      (s) => JSON.parse(s) as DecisionResponse,
      () => undefined,
    ),
  set: async (key, value) => {
    await mkdir(DIR, { recursive: true });
    await writeFile(`${DIR}/${key}.json`, JSON.stringify(value));
  },
};

/** A fixed model version, so a new Jev release does not invalidate the recordings. */
export const recordedModel = () =>
  jev(process.env["TYPESAFE_API_KEY"] ?? "", { model: "jev-1.14.0", cache: recordings });

/** The instant the tests treat as now. */
export const NOW = Date.UTC(2026, 11, 12);

/** Laptops: price is better low, battery is better high, SKU is an identifier. */
export const laptops = {
  title: "Laptops compared",
  headers: ["Model", "SKU", "Price", "Battery life", "Weight"],
  rows: [
    ["Aero 13", "A-1041", "$1,299", "18 h", "1.2 kg"],
    ["Brick 15", "B-2207", "$749", "7 h", "2.4 kg"],
    ["Cirrus 14", "C-3310", "$999", "12 h", "1.5 kg"],
    ["Dune 16", "D-4488", "$1,849", "10 h", "2.1 kg"],
    ["Ember 13", "E-5093", "$649", "9 h", "1.4 kg"],
  ],
};
