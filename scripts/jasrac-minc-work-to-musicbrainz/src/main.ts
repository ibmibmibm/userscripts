import { lookupWork, searchByIswc, searchByTitle } from "./musicbrainz";
import { parseJwid, parseMinc } from "./parser";
import type { Site } from "./types";
import { enhancePage, MARKER, type UiDeps } from "./ui";

declare const __VERSION__: string;

export const VERSION: string = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

export function siteOf(hostname: string): Site | null {
  if (hostname === "www2.jasrac.or.jp") return "jwid";
  if (hostname === "www.minc.or.jp") return "minc";
  return null;
}

const warned = new WeakSet<Document>();

export function enhance(doc: Document, site: Site, deps: UiDeps): "added" | "present" | "none" {
  if (doc.querySelector(`.${MARKER}`)) return "present";
  const info = site === "jwid" ? parseJwid(doc) : parseMinc(doc);
  if (!info) {
    if (!warned.has(doc)) {
      warned.add(doc);
      console.warn(`[${MARKER}] no work found on this ${site} page`);
    }
    return "none";
  }
  enhancePage(doc, info, deps);
  return "added";
}

/** Wait after a page change before reading the work again, so a burst of changes costs one parse. */
export const RECHECK_DELAY_MS = 1000;

/**
 * Adds the panel now, then watches the page instead of polling. The host can fill the work in parts
 * (the title first, the credits later), so a page change does not end the watch: after a quiet
 * moment the work is parsed again, and the panel is built again only when the parsed work differs
 * from the one it shows, or when the host took the panel away. Edits to existing text count as page
 * changes too. Changes inside the panel, and the insertion or removal of the panel by this function,
 * start no recheck. A panel that is rebuilt, that the host took away, or whose work is gone from the
 * page is disposed, so its lookup gives up its place in the request queue and Create or Update can
 * no longer use the old work.
 */
export function watch(doc: Document, site: Site, deps: UiDeps): MutationObserver {
  let pending = false;
  let panel: HTMLElement | null = null;
  let disposePanel: AbortController | null = null;
  let shown = "";
  const dispose = () => {
    disposePanel?.abort();
    disposePanel = null;
    panel?.remove();
  };
  const check = () => {
    pending = false;
    if (panel && !panel.isConnected) dispose();
    const info = site === "jwid" ? parseJwid(doc) : parseMinc(doc);
    if (!info) {
      const hadPanel = panel?.isConnected ?? false;
      dispose();
      panel = null;
      shown = "";
      if (!hadPanel && !warned.has(doc)) {
        warned.add(doc);
        console.warn(`[${MARKER}] no work found on this ${site} page`);
      }
      return;
    }
    const key = JSON.stringify(info);
    if (panel?.isConnected && key === shown) return;
    dispose();
    disposePanel = new AbortController();
    panel = enhancePage(doc, info, deps, disposePanel.signal);
    shown = key;
  };
  check();
  const observer = new doc.defaultView!.MutationObserver((records) => {
    if (pending || records.every((r) => panel !== null && panel.contains(r.target))) return;
    pending = true;
    setTimeout(() => {
      check();
      // Drop the records of the panel this check added or removed.
      observer.takeRecords();
    }, RECHECK_DELAY_MS);
  });
  observer.observe(doc.body, { childList: true, characterData: true, subtree: true });
  return observer;
}

/** The dependencies of the panel on a real page: the MusicBrainz requests and window.open. */
export function productionDeps(): UiDeps {
  return {
    version: VERSION,
    searchByIswc: (iswc, signal) => searchByIswc(iswc, { signal }),
    searchByTitle: (title, signal) => searchByTitle(title, { signal }),
    lookupWork: (mbid, signal) => lookupWork(mbid, { signal }),
    // Contract: returns null only when the browser blocked the popup.
    open: (url) => {
      const w = window.open(url, "_blank");
      if (w) w.opener = null;
      return w;
    },
  };
}

function start(site: Site): void {
  watch(document, site, productionDeps());
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  const site = siteOf(window.location.hostname);
  if (site) start(site);
}
