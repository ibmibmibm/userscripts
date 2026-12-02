import { lookupWork, searchByIswc, searchByTitle, searchEntities } from "./musicbrainz";
import { PARSED_PARTS, parseJwid, parseMinc, type ParsedParts } from "./parser";
import { cleanup, clearAll, createMatchStore, inMemoryStore, syncRecent, type Store } from "./store";
import type { Site, WorkInfo } from "./types";
import { enhancePage, MARKER, type Panel, type UiDeps } from "./ui";

declare const __VERSION__: string;
declare function GM_getValue<T>(key: string, fallback: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_registerMenuCommand(label: string, onClick: () => void): unknown;

export const VERSION: string = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

export function siteOf(hostname: string): Site | null {
  if (hostname === "www2.jasrac.or.jp") return "jwid";
  if (hostname === "www.minc.or.jp") return "minc";
  return null;
}

/** The MusicBrainz sites whose recent list the script copies. */
export function isMusicBrainz(hostname: string): boolean {
  return hostname === "musicbrainz.org" || hostname === "beta.musicbrainz.org";
}

const RECENT_KEY = "recentAutocompleteEntities";

/**
 * Copies the MusicBrainz recent artists and labels into `store` now, and again when the page is hidden
 * or left, so the picks made on this page are kept. It only reads the page's localStorage.
 */
export function watchRecent(win: Window, store: Store, now: () => number): void {
  const copy = () => {
    let raw: string | null = null;
    try {
      raw = win.localStorage.getItem(RECENT_KEY);
    } catch {
      return;
    }
    syncRecent(store, raw, now());
  };
  copy();
  win.addEventListener("pagehide", copy);
  win.document.addEventListener("visibilitychange", () => {
    if (win.document.visibilityState === "hidden") copy();
  });
}

/** GM storage, or null where the GM functions are not there (tests, or a manager without them). */
export function productionStore(): Store | null {
  if (typeof GM_getValue !== "function" || typeof GM_setValue !== "function") return null;
  return { get: (key, fallback) => GM_getValue(key, fallback), set: (key, value) => GM_setValue(key, value) };
}

const warned = new WeakSet<Document>();

/** Which work this is. When it changes, the panel is built again and its selected target is dropped. */
function identityOf(info: WorkInfo): string {
  return JSON.stringify([info.site, info.sourceUrl, info.jasracCode, info.nextoneCode, info.iswc]);
}

/** The fields that the panel shows or that go into an edit. */
function contentOf(info: WorkInfo): string {
  return JSON.stringify([info.title, info.titles, info.artists, info.credits]);
}

function hasToken(value: string | null, tokens: string[]): boolean {
  return (value ?? "").split(/\s+/).some((t) => tokens.includes(t));
}

/**
 * Whether a page change can change the work that the parser reads, or took the panel away. Changes
 * inside the panel never count. A text or child change counts when it is inside one of the parsed
 * regions, or adds or removes such a region or the panel. A class, id or data-role change counts when
 * the old or the new value has one of the names in the parser selectors, so an element that starts or
 * stops matching them is seen.
 */
export function isRelevantChange(r: MutationRecord, parts: ParsedParts, panel: Element | null): boolean {
  if (panel?.contains(r.target)) return false;
  if (r.type === "attributes") {
    const el = r.target as Element;
    const name = r.attributeName ?? "";
    const tokens = name === "class" ? parts.classes : name === "id" ? parts.ids : name === "data-role" ? parts.dataRoles : [];
    return hasToken(r.oldValue, tokens) || hasToken(el.getAttribute(name), tokens);
  }
  const target = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement;
  if (target?.closest(parts.regions)) return true;
  for (const node of [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)]) {
    if (node.nodeType !== 1) continue;
    const e = node as Element;
    if (panel && e.contains(panel)) return true;
    if (e.matches(parts.regions) || e.querySelector(parts.regions)) return true;
  }
  return false;
}

/** Wait after a page change before reading the work again, so a burst of changes costs one parse. */
export const RECHECK_DELAY_MS = 1000;

/**
 * Adds the panel now, then watches the page instead of polling. The host can fill the work in parts
 * (the title first, the credits later), so a page change does not end the watch: after a quiet
 * moment the work is parsed again. When the page still shows the same work (same codes and ISWC) and
 * only its titles or credits changed, the panel is updated in place and keeps its selected
 * MusicBrainz work. The panel is built again only when the work itself changed, or when the host
 * took the panel away. Fields that the panel does not use cause no change. Only changes to the parts
 * of the page that the parser reads start a recheck (see isRelevantChange); edits to existing text
 * and class, id or data-role changes count too. From such a change until the recheck, the panel
 * disables Create and Update, so they cannot open a form with the old work. Changes inside the panel,
 * and the insertion or removal of the panel by this function, start no recheck. A panel that is
 * rebuilt, that the host took away, or whose work is gone from the page is disposed, so its lookup
 * and search give up their place in the request queue and Create or Update can no longer use the old
 * work.
 */
export function watch(doc: Document, site: Site, deps: UiDeps): MutationObserver {
  const parts = PARSED_PARTS[site];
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
      panel.setPageChanged(false);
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
    if (!records.some((r) => isRelevantChange(r, parts, panel?.element ?? null))) return;
    if (panel?.element.isConnected) panel.setPageChanged(true);
    if (pending) return;
    pending = true;
    setTimeout(() => {
      check();
      // Drop the records of the panel this check added or removed.
      observer.takeRecords();
    }, RECHECK_DELAY_MS);
  });
  observer.observe(doc.body, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "id", "data-role"],
    attributeOldValue: true,
  });
  return observer;
}

/** The dependencies of the panel on a real page: the MusicBrainz requests and window.open. */
export function productionDeps(store: Store = inMemoryStore()): UiDeps {
  return {
    version: VERSION,
    searchByIswc: (iswc, signal) => searchByIswc(iswc, { signal }),
    searchByTitle: (title, signal) => searchByTitle(title, { signal }),
    lookupWork: (mbid, signal) => lookupWork(mbid, { signal }),
    searchEntities: (type, name, signal) => searchEntities(type, name, { signal }),
    matches: createMatchStore(store, Date.now),
    // Contract: returns null only when the browser blocked the popup.
    open: (url) => {
      const w = window.open(url, "_blank");
      if (w) w.opener = null;
      return w;
    },
  };
}

/**
 * On every matched site: the daily cleanup and the menu command. On MusicBrainz only the recent list is
 * copied; on J-WID and MINC the panel starts. Without GM storage, matches are kept for the page only.
 */
function start(hostname: string): void {
  const gm = productionStore();
  if (gm) {
    cleanup(gm, Date.now());
    if (typeof GM_registerMenuCommand === "function") GM_registerMenuCommand("Clear MusicBrainz match cache", () => clearAll(gm));
  }
  if (isMusicBrainz(hostname)) {
    if (gm) watchRecent(window, gm, Date.now);
    return;
  }
  const site = siteOf(hostname);
  if (site) watch(document, site, productionDeps(gm ?? inMemoryStore()));
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  start(window.location.hostname);
}
