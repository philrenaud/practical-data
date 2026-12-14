/**
 * Makes a shaded header's legend available without a pointer: the header
 * takes keyboard focus, and a screen reader announces the legend as the
 * header's description. Each function returns a function that undoes it.
 */

/**
 * Sets an attribute. The returned function puts the earlier value back,
 * unless the page has changed the attribute in the meantime.
 */
const setAttribute = (el: Element, name: string, value: string): (() => void) => {
  const before = el.getAttribute(name);
  el.setAttribute(name, value);
  return () => {
    if (el.getAttribute(name) !== value) return;
    if (before === null) el.removeAttribute(name);
    else el.setAttribute(name, before);
  };
};

/**
 * Puts `header` in the tab order. A header that has a `tabindex` of its
 * own, or that contains a control in the tab order such as a sort button, is
 * left as it is: focus on the control counts as focus on the header.
 */
export const makeFocusable = (header: HTMLElement): (() => void) =>
  header.hasAttribute("tabindex") ||
  Array.from(header.querySelectorAll<HTMLElement | SVGElement>("*")).some(
    (el) => el.tabIndex >= 0 && !el.matches(":disabled"),
  )
    ? () => {}
    : setAttribute(header, "tabindex", "0");

let nextId = 0;

/**
 * Gives `header` the accessible description `text`, after any description
 * the page gave it. `aria-describedby` takes an id in the header's own tree,
 * so the text cannot go in the card's shadow root. It goes in an element
 * outside the body, or at the end of the shadow root that holds the table.
 * The element is not rendered, so it takes no space, page CSS for the body
 * does not match it, and a screen reader does not also read it as content.
 */
export const describe = (header: HTMLElement, text: string): (() => void) => {
  const doc = header.ownerDocument;
  const root = header.getRootNode();
  const scope = root instanceof ShadowRoot ? root : doc;
  const el = doc.createElement("span");
  // A page can load the library twice, so a counter alone can repeat an id.
  do el.id = `pd-legend-${nextId++}`;
  while (scope.getElementById(el.id) !== null);
  el.setAttribute("data-pd-description", "");
  // A page rule such as `span { display: block }` does not outrank an important inline declaration.
  el.style.setProperty("display", "none", "important");
  el.textContent = text;
  (root instanceof ShadowRoot ? root : doc.documentElement).append(el);
  const ids = [header.getAttribute("aria-describedby") ?? "", el.id].join(" ").trim();
  const undo = setAttribute(header, "aria-describedby", ids);
  return () => {
    undo();
    el.remove();
  };
};
