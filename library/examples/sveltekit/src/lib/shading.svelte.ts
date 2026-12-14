/**
 * A Svelte attachment that shades the tables inside an element.
 *
 *   <article {@attach shading(() => ({ on, palette, scheme }))}>
 *
 * It shades the tables that opted in with a `data-pd` attribute, in one
 * call, so that tables holding the same measure can share a scale. It
 * repaints when the palette or the color scheme changes and removes the
 * shading when the element leaves the page.
 *
 * `shade` with no target finds `table[data-pd]` in the whole document. The
 * attachment passes its element as `root`, so that it only touches the
 * tables inside it.
 */
import { shade, type Judgment, type PaletteId, type Shaded } from "practical-data/dom";
import type { Attachment } from "svelte/attachments";

export interface ShadingOptions {
  readonly on: boolean;
  readonly palette: PaletteId;
  /**
   * The color scheme on screen. The library does not take it. It is an
   * option so that a change of scheme repaints, because fills are blended
   * over the page's background at the moment they are painted.
   */
  readonly scheme: string;
  /** Called after each paint, with whether it followed a request to the endpoint or used a judgment it already had. */
  readonly onpaint?: (judgment: Judgment, from: "endpoint" | "memory") => void;
  readonly onerror?: (error: unknown) => void;
}

const ENDPOINT = "/api/shade";

/**
 * Judgments by the ids of the tables they cover. A judgment depends on the
 * tables' text and not on the palette or the scheme, so the endpoint is
 * asked once for each group of tables, also when shading is turned off and
 * on again or the reader comes back to a page.
 */
const judgments = new Map<string, Judgment>();

export const shading =
  (options: () => ShadingOptions): Attachment<HTMLElement> =>
  (container) => {
    /** The ids of the tables `shade` will find. They name the judgment to reuse. */
    const key = Array.from(container.querySelectorAll("table[data-pd]"), (table) => table.id).join(" ");
    /** Set while shading is on. Aborting it cancels a request that is still out. */
    let abort: AbortController | undefined;
    /** What `shade` returned, once it has. */
    let shaded: Shaded | undefined;
    /** The palette and the scheme the tables were last painted with. */
    let painted: Pick<ShadingOptions, "palette" | "scheme"> | undefined;

    const start = (asked: ShadingOptions): void => {
      const { signal } = (abort = new AbortController());
      const known = judgments.get(key);
      painted = asked;
      shade(
        known === undefined
          ? { endpoint: ENDPOINT, palette: asked.palette, root: container, signal }
          : { judgment: known, palette: asked.palette, root: container },
      )
        .then((handle) => {
          // Shading was turned off, or the element left the page, while the endpoint was answering.
          if (signal.aborted) return handle.unshade();
          shaded = handle;
          if (handle.judgment.failed.length === 0) judgments.set(key, handle.judgment);
          // A setting can change while the endpoint is answering.
          const now = options();
          follow(now);
          now.onpaint?.(handle.judgment, known === undefined ? "endpoint" : "memory");
        })
        .catch((error: unknown) => {
          if (!signal.aborted) asked.onerror?.(error);
        });
    };

    /**
     * Repaints when the palette or the scheme is not what is on the tables.
     * `repaint` paints from the judgment the handle has and reads the page's
     * colors as they are now, so the scheme itself is not passed to it.
     */
    const follow = (now: ShadingOptions): boolean => {
      if (shaded === undefined || (now.palette === painted?.palette && now.scheme === painted.scheme)) return false;
      painted = now;
      shaded.repaint({ palette: now.palette });
      return true;
    };

    const stop = (): void => {
      abort?.abort();
      shaded?.unshade();
      abort = shaded = undefined;
    };

    // Reading the options here makes Svelte run this again when one changes.
    // The attachment itself reads none, so the handle lasts as long as the element.
    $effect(() => {
      const now = options();
      if (!now.on) stop();
      else if (abort === undefined) start(now);
      else if (follow(now) && shaded !== undefined) now.onpaint?.(shaded.judgment, "memory");
    });
    return stop;
  };
