import { lookupWork, searchByIswc, searchByTitle } from "./musicbrainz";
import { parseJwid, parseMinc } from "./parser";
import type { Site, WorkInfo } from "./types";
import { enhancePage, MARKER, type Panel, type UiDeps } from "./ui";

declare const __VERSION__: string;

export const VERSION: string = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

export function siteOf(hostname: string): Site | null {
  if (hostname === "www2.jasrac.or.jp") return "jwid";
  if (hostname === "www.minc.or.jp") return "minc";
  return null;
}

const warned = new WeakSet<Document>();

/** Which work this is. When it changes, the panel is built again and its selected target is dropped. */
function identityOf(info: WorkInfo): string {
  return JSON.stringify([info.site, info.sourceUrl, info.jasracCode, info.nextoneCode, info.iswc]);
}

/** The fields that the panel shows or that go into an edit. J-WID's domestic/foreign status is not one of them. */
function contentOf(info: WorkInfo): string {
  return JSON.stringify([info.title, info.titles, info.artists, info.credits]);
}

/** Wait after a page change before reading the work again, so a burst of changes costs one parse. */
export const RECHECK_DELAY_MS = 1000;

/**
 * Adds the panel now, then watches the page instead of polling. The host can fill the work in parts
 * (the title first, the credits later), so a page change does not end the watch: after a quiet
 * moment the work is parsed again. When the page still shows the same work (same codes and ISWC) and
 * only its titles or credits changed, the panel is updated in place and keeps its selected
 * MusicBrainz work. The panel is built again only when the work itself changed, or when the host
 * took the panel away. Fields that the panel does not use cause no change. Edits to existing text count as page
 * changes too. Changes inside the panel, and the insertion or removal of the panel by this function,
 * start no recheck. A panel that is rebuilt, that the host took away, or whose work is gone from the
 * page is disposed, so its lookup gives up its place in the request queue and Create or Update can
 * no longer use the old work.
 */
export function watch(doc: Document, site: Site, deps: UiDeps): MutationObserver {
  let pending = false;
  let panel: Panel | null = null;
  let disposePanel: AbortController | null = null;
  let shownWork = "";
  let shownContent = "";
  const dispose = () => {
    disposePanel?.abort();
    disposePanel = null;
    panel?.element.remove();
  };
  const check = () => {
    pending = false;
    if (panel && !panel.element.isConnected) dispose();
    const info = site === "jwid" ? parseJwid(doc) : parseMinc(doc);
    if (!info) {
      const hadPanel = panel?.element.isConnected ?? false;
      dispose();
      panel = null;
      shownWork = "";
      shownContent = "";
      if (!hadPanel && !warned.has(doc)) {
        warned.add(doc);
        console.warn(`[${MARKER}] no work found on this ${site} page`);
      }
      return;
    }
    const work = identityOf(info);
    const content = contentOf(info);
    if (panel?.element.isConnected && work === shownWork) {
      if (content !== shownContent) panel.update(info);
      shownContent = content;
      return;
    }
    dispose();
    disposePanel = new AbortController();
    panel = enhancePage(doc, info, deps, disposePanel.signal);
    shownWork = work;
    shownContent = content;
  };
  check();
  const observer = new doc.defaultView!.MutationObserver((records) => {
    if (pending || records.every((r) => panel !== null && panel.element.contains(r.target))) return;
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
