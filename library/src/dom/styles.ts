/**
 * Inline styles that can be taken back. `setStyle` remembers the value a
 * property had before the first write, and `restoreStyles` puts every
 * remembered value back. Only the properties that were set are restored, not
 * the whole style attribute, so a change the page made in the meantime, such
 * as a sticky column's `left`, is kept.
 */

interface Original {
  /** The style attribute before the first write. Null when there was none, or it was empty. */
  readonly attribute: string | null;
  /** The value and priority each property had before it was set. */
  readonly properties: Map<string, readonly [value: string, priority: string]>;
}

const originals = new WeakMap<HTMLElement, Original>();

/** Sets one inline property as `!important`, so that a page rule does not override it. */
export const setStyle = (el: HTMLElement, property: string, value: string): void => {
  let original = originals.get(el);
  if (original === undefined) {
    const attribute = el.getAttribute("style");
    original = { attribute: attribute === null || attribute.trim() === "" ? null : attribute, properties: new Map() };
    originals.set(el, original);
  }
  if (!original.properties.has(property))
    original.properties.set(property, [el.style.getPropertyValue(property), el.style.getPropertyPriority(property)]);
  el.style.setProperty(property, value, "important");
};

/** The declarations of `style` other than `skip` and their longhands, as sorted "name:value!priority" strings. */
const declarations = (style: CSSStyleDeclaration, skip: ReadonlySet<string>): string => {
  const out: string[] = [];
  for (const name of style) {
    if ([...skip].some((p) => name === p || name.startsWith(`${p}-`))) continue;
    out.push(`${name}:${style.getPropertyValue(name)}!${style.getPropertyPriority(name)}`);
  }
  return out.sort().join(";");
};

let probe: HTMLElement | null = null;

/** Puts back the inline styles of `el` as they were before `setStyle` changed them. */
export const restoreStyles = (el: HTMLElement): void => {
  const original = originals.get(el);
  if (original === undefined) return;
  originals.delete(el);
  // If the page changed nothing else in the meantime, put the original
  // attribute back in one step. After writes through `el.style`, Chrome
  // copies the declarations into the attribute lazily, so removing
  // properties or the attribute alone can leave style="". Setting the
  // attribute first prevents that.
  probe ??= el.ownerDocument.createElement("div");
  probe.setAttribute("style", original.attribute ?? "");
  const ours = new Set(original.properties.keys());
  if (declarations(el.style, ours) === declarations(probe.style, ours)) {
    el.setAttribute("style", original.attribute ?? "");
    if (original.attribute === null) el.removeAttribute("style");
    return;
  }
  for (const [property, [value, priority]] of original.properties) {
    if (value === "") el.style.removeProperty(property);
    else el.style.setProperty(property, value, priority);
  }
  if (original.attribute === null && el.style.length === 0) {
    el.setAttribute("style", "");
    el.removeAttribute("style");
  }
};
