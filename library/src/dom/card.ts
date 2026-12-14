/**
 * The legend card: a tooltip over a shaded header that names the scale, its
 * ends, and its direction. One card serves the whole page. It sits in a
 * shadow root, so page CSS does not reach it and its CSS does not reach the
 * page.
 */
import type { Legend } from "../color/legend.ts";

const WIDTH_PX = 240;
const GAP_PX = 8;
/** A press held this long opens the card, so that a tap still sorts the table. */
const LONG_PRESS_MS = 450;

const CSS = `
:host { all: initial; }
.card {
  position: fixed; z-index: 2147483646; pointer-events: none; box-sizing: border-box;
  width: ${WIDTH_PX}px; padding: 12px 14px;
  border-radius: 12px; background: rgb(22 22 26 / 0.97); color: #f3f1ec;
  font: 13px/1.5 "Bricolage Grotesque", "IBM Plex Sans", ui-sans-serif, system-ui, sans-serif;
  box-shadow: 0 1px 0 rgb(255 255 255 / 0.06) inset, 0 14px 36px rgb(0 0 0 / 0.3);
  opacity: 0; transform: translateY(4px); transition: opacity 120ms ease-out, transform 120ms ease-out;
}
.card.open { opacity: 1; transform: none; }
@media (prefers-reduced-motion: reduce) { .card { transition: none; } }
.section + .section { margin-top: 14px; padding-top: 14px; border-top: 1px solid rgb(255 255 255 / 0.1); }
.title { font-weight: 650; font-size: 14px; }
.status { margin: 2px 0 10px; font-size: 12px; letter-spacing: 0.02em; color: #c9c3b8; }
.ramp { height: 8px; border-radius: 4px; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.14); }
.ends { display: flex; justify-content: space-between; gap: 12px; margin-top: 5px; font: 12px ui-monospace, "IBM Plex Mono", monospace; color: #e2ddd3; }
.fact { margin-top: 8px; font-size: 12px; color: #a7a196; }
.fact + .fact { margin-top: 2px; }
`;

/** A CSS gradient through `stops` at equal intervals. */
export const gradient = (stops: readonly string[], direction = "90deg"): string =>
  `linear-gradient(${direction}, ${stops.map((x, i) => `${x} ${(i / (stops.length - 1)) * 100}%`).join(", ")})`;

let card: HTMLDivElement | null = null;
/** The header whose card is open. */
let anchor: Element | null = null;

const ensureCard = (doc: Document): HTMLDivElement => {
  if (card?.isConnected === true) return card;
  const host = doc.createElement("span");
  host.setAttribute("data-pd-card", "");
  // A page rule that matches the host (`span { display: block }`) outranks
  // `:host`. An important inline declaration outranks the rule, so the host takes no space.
  host.style.setProperty("all", "initial", "important");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${CSS}</style><div class="card" role="tooltip"></div>`;
  doc.documentElement.append(host);
  card = root.querySelector<HTMLDivElement>(".card")!;
  return card;
};

const div = (doc: Document, className: string, text = ""): HTMLDivElement => {
  const el = doc.createElement("div");
  el.className = className;
  el.textContent = text;
  return el;
};

const section = (doc: Document, legend: Legend): HTMLDivElement => {
  const ramp = div(doc, "ramp");
  ramp.style.background = gradient(legend.stops);
  const ends = div(doc, "ends");
  ends.append(
    Object.assign(doc.createElement("span"), { textContent: legend.lo }),
    Object.assign(doc.createElement("span"), { textContent: legend.hi }),
  );
  const el = div(doc, "section");
  el.append(
    div(doc, "title", legend.title),
    div(doc, "status", legend.status),
    ramp,
    ends,
    ...legend.facts.map((fact) => div(doc, "fact", fact)),
  );
  return el;
};

const hide = (): void => {
  anchor = null;
  card?.classList.remove("open");
  removeEventListener("scroll", hide, true);
  removeEventListener("pointerdown", hideOnPressElsewhere, true);
};

// With touch nothing "leaves" the header, so a press anywhere else closes the card.
const hideOnPressElsewhere = (ev: PointerEvent): void => {
  if (anchor !== null && !ev.composedPath().includes(anchor)) hide();
};

/** Opens the card below `header`, or above it when there is no room below. */
const show = (header: Element, legends: readonly Legend[]): void => {
  const doc = header.ownerDocument;
  const el = ensureCard(doc);
  el.replaceChildren(...legends.map((legend) => section(doc, legend)));
  const box = header.getBoundingClientRect();
  const height = el.offsetHeight;
  const below = box.bottom + GAP_PX;
  const left = box.left + box.width / 2 - WIDTH_PX / 2;
  el.style.left = `${Math.min(Math.max(GAP_PX, left), innerWidth - WIDTH_PX - GAP_PX)}px`;
  el.style.top = `${below + height > innerHeight ? Math.max(GAP_PX, box.top - height - GAP_PX) : below}px`;
  el.classList.add("open");
  anchor = header;
  // A scroll moves the header away from the card.
  addEventListener("scroll", hide, { passive: true, capture: true });
  addEventListener("pointerdown", hideOnPressElsewhere, true);
};

/**
 * Opens a card with `legends` while the mouse is over `header`. With touch
 * or a pen, a press and hold opens it. A header that spans several shaded
 * columns takes one legend for each. Returns a function that detaches the
 * card from the header.
 */
export const attachCard = (header: HTMLElement, legends: readonly Legend[]): (() => void) => {
  let press: ReturnType<typeof setTimeout> | undefined;
  // Aborting the signal removes every listener.
  const listening = new AbortController();
  const { signal } = listening;
  const open = (): void => show(header, legends);
  const release = (): void => clearTimeout(press);
  header.addEventListener("pointerenter", (ev) => ev.pointerType === "mouse" && open(), { signal });
  header.addEventListener("pointerleave", (ev) => ev.pointerType === "mouse" && hide(), { signal });
  header.addEventListener(
    "pointerdown",
    (ev) => {
      if (ev.pointerType !== "mouse") press = setTimeout(open, LONG_PRESS_MS);
    },
    { signal },
  );
  header.addEventListener("pointerup", release, { signal });
  header.addEventListener("pointercancel", release, { signal });
  return () => {
    release();
    listening.abort();
    if (anchor === header) hide();
  };
};
