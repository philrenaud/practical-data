/**
 * Judges a table and works out its colors on the server, so the page needs
 * no script. The judgment is the same whatever the palette, and the model
 * caches its answers, so a repeat visit does not call the provider.
 */
import { jackets } from "#lib/data/tables.ts";
import { model } from "#lib/server/model.ts";
import { PAGE_COLORS } from "#lib/settings.ts";
import { cellStyles, judge } from "practical-data";
import type { PageServerLoad } from "./$types";

/** This page ships no JavaScript at all. */
export const csr = false;

export const load: PageServerLoad = async ({ parent }) => {
  const { settings } = await parent();
  if (!settings.shading) return { styles: undefined, failed: false };
  try {
    const judgment = await judge(jackets, { model: model(), title: "Six rain jackets for riding" });
    const judged = judgment.tables[0];
    if (judged === undefined) return { styles: undefined, failed: true };
    // The server cannot know which scheme the reader's screen is in, so it sends both.
    const styles = (scheme: "light" | "dark") =>
      cellStyles(jackets, judged, { ...PAGE_COLORS[scheme], palette: settings.palette });
    return { styles: { light: styles("light"), dark: styles("dark") }, failed: false };
  } catch {
    // A failed model call, or a model that could not be made, leaves the table readable, only unshaded.
    return { styles: undefined, failed: true };
  }
};
