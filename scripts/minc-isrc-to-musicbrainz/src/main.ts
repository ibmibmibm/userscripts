import { lookupRelease, searchReleases } from "./musicbrainz";
import { CELL_ATTRIBUTE, CLASS, MODAL, MODAL_BODY, MODAL_OPEN, PANEL, PARSED, PARSED_CELL } from "./selectors";
import { enhanceModalBody, retireStrayPanels, type UiDeps } from "./ui";

declare const __VERSION__: string;

/** The attributes that the selectors in selectors.ts read. */
const WATCHED_ATTRIBUTES = ["class", CELL_ATTRIBUTE];
/** The classes those selectors read. An element that gains or loses one can change what the parser finds. */
const WATCHED_CLASSES: string[] = Object.values(CLASS);

/**
 * Adds or rebuilds the panel in the given modals, skipping the ones that are not open, and disables the
 * panels that are no longer in their modal body. A body belongs to the nearest modal around it. Every
 * body of an open modal is checked, because MINC may reuse a body that holds a panel for new contents; a
 * body without track data still goes to enhanceModalBody, which then disables a stale panel. Returns how
 * many panels it built.
 */
export function enhanceModals(modals: Iterable<Element>, deps: UiDeps): number {
  let count = 0;
  for (const modal of modals) {
    retireStrayPanels(modal);
    if (!modal.matches(MODAL_OPEN)) continue;
    for (const body of Array.from(modal.querySelectorAll(MODAL_BODY))) {
      if (body.closest(MODAL) === modal && enhanceModalBody(body, deps)) count += 1;
    }
  }
  return count;
}

/** Adds or rebuilds the panel in every open product modal, by the same rules as enhanceModals. */
export function enhanceOpenModals(doc: Document, deps: UiDeps): number {
  return enhanceModals(Array.from(doc.querySelectorAll(MODAL)), deps);
}

function elementOf(node: Node): Element | null {
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

function isPanelNode(node: Node): boolean {
  const e = elementOf(node);
  return e !== null && e.closest(PANEL) !== null;
}

/** True when the node is inside a part of the modal the parser reads. */
function isInParsedPart(node: Node): boolean {
  const e = elementOf(node);
  return e !== null && e.closest(PARSED) !== null;
}

/**
 * True when a change of the node's children or text can change the parsed data: the node is in a parsed
 * part, and when it is in a track cell, that cell is in a column the parser reads.
 */
function isParsedContent(node: Node): boolean {
  const e = elementOf(node);
  if (e === null || e.closest(PARSED) === null) return false;
  const td = e.closest("td");
  return td === null || td.matches(PARSED_CELL);
}

/** True when an added or removed node is, or holds, a part the parser reads; a removed node keeps its subtree. */
function holdsParsedPart(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const e = node as Element;
  return e.matches(PARSED) || e.querySelector(PARSED) !== null;
}

/** Adds every modal in or at the node to `out`. */
function addModalsIn(node: Node, out: Set<Element>): void {
  if (node.nodeType !== 1) return;
  const e = node as Element;
  if (e.matches(MODAL)) out.add(e);
  for (const m of Array.from(e.querySelectorAll(MODAL))) out.add(m);
}

/** The watched classes in a class attribute value, sorted, so that two values can be compared. */
function watchedClasses(value: string | null, watched: readonly string[]): string {
  return (value ?? "")
    .split(/\s+/)
    .filter((c) => watched.includes(c))
    .sort()
    .join(" ");
}

/**
 * Adds to `out` the modal whose parsed data an attribute change may have changed: a modal that opens or
 * closes, an element that gains or loses a class the selectors read, or a `data-th` change in a parsed
 * part. The old class value shows an element that matched a selector before the change but no longer
 * does. Other class changes, such as a hover class on a table row, add nothing.
 */
function collectAttributeChange(record: MutationRecord, out: Set<Element>): void {
  const target = record.target as Element;
  if (isPanelNode(target)) return;
  const modal = target.matches(MODAL) ? target : target.closest(MODAL);
  if (!modal) return;
  if (record.attributeName === "class") {
    // The open class matters only on the modal itself, where it means open.
    const watched = modal === target ? WATCHED_CLASSES : WATCHED_CLASSES.filter((c) => c !== CLASS.open);
    const before = watchedClasses(record.oldValue, watched);
    if (before !== watchedClasses(target.getAttribute("class"), watched)) out.add(modal);
    return;
  }
  if (isInParsedPart(target) || holdsParsedPart(target)) out.add(modal);
}

/**
 * Adds to `out` the open modal that a panel was removed from, when that modal body now holds no panel.
 * The script itself removes a panel only to put a new one in its place, and its own insertions add
 * nothing, so this cannot start a loop.
 */
function collectLostPanel(target: Node, out: Set<Element>): void {
  const e = elementOf(target);
  const modal = e?.closest(MODAL);
  if (!e || !modal || !modal.matches(MODAL_OPEN)) return;
  const body = e.closest(MODAL_BODY) ?? modal;
  if (body.querySelector(PANEL) === null) out.add(modal);
}

/**
 * Adds to `out` the modals whose parsed data a host page change may have changed. A modal counts when it
 * opens, when it is inserted, when its title, product details, or track list changes, or when its panel is
 * removed and not replaced. Changes elsewhere, text changes in track cells of columns the parser does not
 * read, and changes the script's panel makes to itself, add nothing.
 */
function collectAffectedModals(record: MutationRecord, out: Set<Element>): void {
  if (record.type === "attributes") {
    collectAttributeChange(record, out);
    return;
  }
  if (isPanelNode(record.target)) return;
  const added = Array.from(record.addedNodes);
  const removed = Array.from(record.removedNodes);
  const changed = [...added, ...removed];
  // Adding or removing the panel itself.
  if (changed.length > 0 && changed.every((n) => n.nodeType === 1 && (n as Element).matches(PANEL))) {
    if (removed.length > 0) collectLostPanel(record.target, out);
    return;
  }
  // A modal inserted into the page.
  for (const n of added) addModalsIn(n, out);
  const modal = elementOf(record.target)?.closest(MODAL);
  if (!modal) return;
  if (isParsedContent(record.target) || changed.some(holdsParsedPart)) out.add(modal);
}

/**
 * Calls `run` after each batch of host page changes with the modals the batch affected; batches that
 * affect no modal, and changes inside the script's panel, are ignored.
 */
export function observeHostPage(doc: Document, run: (modals: Element[]) => void): MutationObserver {
  const view = doc.defaultView!;
  const observer = new view.MutationObserver((records) => {
    const modals = new Set<Element>();
    for (const record of records) collectAffectedModals(record, modals);
    if (modals.size > 0) run([...modals]);
  });
  observer.observe(doc.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: WATCHED_ATTRIBUTES,
  });
  return observer;
}

function start(): void {
  const deps: UiDeps = {
    version: typeof __VERSION__ === "string" ? __VERSION__ : "dev",
    search: (release, signal) => searchReleases(release, fetch, undefined, signal),
    lookup: (mbid, signal) => lookupRelease(mbid, fetch, undefined, signal),
    open: (url) => {
      window.open(url, "_blank", "noopener");
    },
  };
  observeHostPage(document, (modals) => enhanceModals(modals, deps));
  enhanceOpenModals(document, deps);
}

if (typeof window !== "undefined" && typeof document !== "undefined" && /minc\.or\.jp$/.test(window.location.hostname)) {
  start();
}
