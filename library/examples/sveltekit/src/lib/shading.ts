/**
 * A Svelte attachment that shades the tables inside an element.
 *
 *   <article {@attach shading(() => ({ on, palette, scheme }))}>
 *
 * It shades every `table[data-shade]` in one call, so that tables holding
 * the same measure can share a scale. It repaints when an option changes and
 * removes the shading when the element leaves the page.
 */
import { shade, unshade, type Judgment, type PaletteId } from "practical-data/dom";
import type { Attachment } from "svelte/attachments";

export interface ShadingOptions {
  readonly on: boolean;
  readonly palette: PaletteId;
  /**
   * The color scheme on screen. `shade` does not take it. It is an option so
   * that a change of scheme repaints, because fills are blended over the
   * page's background at the moment they are painted.
   */
  readonly scheme: string;
  /** Called after each paint, with whether the judgment came from the endpoint or from memory. */
  readonly onpaint?: (judgment: Judgment, from: "endpoint" | "memory") => void;
  readonly onerror?: (error: unknown) => void;
}

const ENDPOINT = "/api/shade";

/**
 * Judgments by the ids of the tables they cover. A judgment depends on the
 * tables' text and not on the palette or the scheme, so a repaint reuses it
 * and the endpoint is asked once for each group of tables.
 */
const judgments = new Map<string, Judgment>();

export const shading =
  (options: () => ShadingOptions): Attachment<HTMLElement> =>
  (container) => {
    // Reading the options here makes Svelte run the attachment again when one changes.
    const { on, palette, onpaint, onerror } = options();
    if (!on) return;
    const tables = Array.from(container.querySelectorAll<HTMLTableElement>("table[data-shade]"));
    const key = tables.map((table) => table.id).join(" ");
    const known = judgments.get(key);
    const abort = new AbortController();
    shade(
      tables,
      known === undefined ? { endpoint: ENDPOINT, palette, signal: abort.signal } : { judgment: known, palette },
    )
      .then(({ judgment }) => {
        if (judgment.failed.length === 0) judgments.set(key, judgment);
        onpaint?.(judgment, known === undefined ? "endpoint" : "memory");
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) onerror?.(error);
      });
    return () => {
      abort.abort();
      unshade(tables);
    };
  };
