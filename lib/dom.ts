/** A new element with `className` as its whole class attribute and `text` as its text; an empty value is not set. */
export function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/**
 * A status line that stays in the panel and that screen readers announce when its text changes,
 * without moving the focus: the results of requests arrive later than the click that started them.
 */
export function statusRegion(doc: Document, className: string): HTMLSpanElement {
  const e = el(doc, "span", className);
  e.setAttribute("role", "status");
  e.setAttribute("aria-live", "polite");
  return e;
}
