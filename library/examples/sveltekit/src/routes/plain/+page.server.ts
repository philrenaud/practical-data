/**
 * Judges a table and works out its colors on the server, so the page needs
 * no script. The judgment is the same whatever the palette, and the model
 * caches its answers, so a repeat visit does not call the provider.
 */
import { jackets } from "#lib/data/tables.ts";
import { model } from "#lib/server/model.ts";
import { PAGE_COLORS } from "#lib/settings.ts";
import { cellStyles, DecisionError, FAILURES, judge } from "practical-data";
import type { PageServerLoad } from "./$types";

/** This page ships no JavaScript at all. */
export const csr = false;

export const load: PageServerLoad = async ({ parent }) => {
  const { settings } = await parent();
  if (!settings.shading) return { styles: undefined, failed: null };
  try {
    const judgment = await judge(jackets, { model: model(), title: "Six rain jackets for riding" });
    const judged = judgment.tables[0];
    if (judged === undefined) return { styles: undefined, failed: "The table is too small to judge." };
    // The server cannot know which scheme the reader's screen is in, so it sends both.
    const styles = (scheme: "light" | "dark") =>
      cellStyles(jackets, judged, { ...PAGE_COLORS[scheme], palette: settings.palette });
    return { styles: { light: styles("light"), dark: styles("dark") }, failed: null };
  } catch (error) {
    // A failed model call, or a model that could not be made, leaves the table readable, only unshaded.
    // The page gets the kind of failure in a sentence. The provider's message stays here, in the log.
    console.error(`/plain: ${String(error)}`);
    const failed = error instanceof DecisionError ? FAILURES[error.reason] : "The server hit an error of its own.";
    return { styles: undefined, failed };
  }
};
