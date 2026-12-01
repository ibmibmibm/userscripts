import { searchReleases } from "./musicbrainz";
import { enhanceModalBody, type UiDeps } from "./ui";

declare const __VERSION__: string;

const PANEL = ".minc-isrc-mb-ui";
const MODAL = ".modal";
const MODAL_OPEN = ".modal.in";
/** The parts of a modal that parseProductModal reads: the title, the product details, and the track lists. */
const PARSED = ".modal-title, .detail_data, .table_wrapper";

/** Adds or rebuilds the panel in every open product modal. Returns how many panels it built. */
export function enhanceOpenModals(doc: Document, deps: UiDeps): number {
  let count = 0;
  // Every open body is checked, because MINC may reuse a marked body for new contents.
  // A body without track data still goes to enhanceModalBody, which then disables a stale panel.
  for (const body of Array.from(doc.querySelectorAll(".modal.in .modal-body"))) {
    if (enhanceModalBody(body, deps)) count += 1;
  }
  return count;
}

/** Adds or rebuilds the panel in the given modals, skipping the ones that are not open. Returns how many it built. */
export function enhanceModals(modals: Iterable<Element>, deps: UiDeps): number {
  let count = 0;
  for (const modal of modals) {
    if (!modal.matches(MODAL_OPEN)) continue;
    for (const body of Array.from(modal.querySelectorAll(".modal-body"))) {
      if (body.closest(MODAL) === modal && enhanceModalBody(body, deps)) count += 1;
    }
  }
  return count;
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

/**
 * Adds to `out` the modals whose parsed data a host page change may have changed. A modal counts when it
 * opens, when it is inserted, or when its title, product details, or track list changes. Changes elsewhere,
 * and changes the script's panel makes to itself, add nothing.
 */
function collectAffectedModals(record: MutationRecord, out: Set<Element>): void {
  if (record.type === "attributes") {
    // Only a modal opening or closing matters.
    const target = record.target as Element;
    if (target.matches(MODAL)) out.add(target);
    return;
  }
  if (isPanelNode(record.target)) return;
  const added = Array.from(record.addedNodes);
  const changed = [...added, ...Array.from(record.removedNodes)];
  // Adding or removing the panel itself.
  if (changed.length > 0 && changed.every((n) => n.nodeType === 1 && (n as Element).matches(PANEL))) return;
  // A modal inserted into the page.
  for (const n of added) addModalsIn(n, out);
  const modal = elementOf(record.target)?.closest(MODAL);
  if (!modal) return;
  if (isInParsedPart(record.target) || changed.some(holdsParsedPart)) out.add(modal);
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
    attributeFilter: ["class"],
  });
  return observer;
}

function start(): void {
  const deps: UiDeps = {
    version: typeof __VERSION__ === "string" ? __VERSION__ : "dev",
    search: (release) => searchReleases(release),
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
