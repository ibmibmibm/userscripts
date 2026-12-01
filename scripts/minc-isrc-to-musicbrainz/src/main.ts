import { searchReleases } from "./musicbrainz";
import { enhanceModalBody, type UiDeps } from "./ui";

declare const __VERSION__: string;

const PANEL = ".minc-isrc-mb-ui";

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

function isPanelNode(node: Node): boolean {
  const e = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return e !== null && e.closest(PANEL) !== null;
}

/** True when the record comes from the host page, not from the script's own panel. */
function isHostMutation(record: MutationRecord): boolean {
  if (record.type === "attributes") {
    // Only a modal opening or closing matters.
    return (record.target as Element).classList.contains("modal");
  }
  if (isPanelNode(record.target)) return false;
  if (record.type === "childList") {
    const changed = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
    // Adding or removing the panel itself.
    if (changed.length > 0 && changed.every((n) => n.nodeType === 1 && (n as Element).matches(PANEL))) return false;
  }
  return true;
}

/** Calls `run` after each batch of host page changes; changes inside the script's panel are ignored. */
export function observeHostPage(doc: Document, run: () => void): MutationObserver {
  const view = doc.defaultView!;
  const observer = new view.MutationObserver((records) => {
    if (records.some(isHostMutation)) run();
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
  observeHostPage(document, () => enhanceOpenModals(document, deps));
  enhanceOpenModals(document, deps);
}

if (typeof window !== "undefined" && typeof document !== "undefined" && /minc\.or\.jp$/.test(window.location.hostname)) {
  start();
}
