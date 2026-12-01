import { gmFetchText, type GmDetails } from "./fetch";
import { addLink, hasLink } from "./links";
import { createRequestQueue } from "../../../lib/musicbrainz-queue";
import { fetchJson, lookupWorkPeople, mbidFromUrl } from "./musicbrainz";
import { SITES } from "./sites";
import type { PageInfo } from "./types";
import { enhancePage, MARKER, type UiDeps } from "./ui";

declare const __VERSION__: string;
declare function GM_xmlhttpRequest(details: GmDetails): void;

export const VERSION: string = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

const NAME_INPUT = "#id-edit-work\\.name";

/** What the current page is; null when it is not a work edit or create page. */
export function pageInfo(doc: Document, href: string): PageInfo | null {
  let path: string;
  try {
    path = new URL(href).pathname;
  } catch {
    return null;
  }
  const title = doc.querySelector<HTMLInputElement>(NAME_INPUT)?.value ?? "";
  const mbid = mbidFromUrl(href);
  if (mbid) return { kind: "edit", mbid, title };
  if (path === "/work/create") return { kind: "create", mbid: null, title };
  return null;
}

export function enhance(doc: Document, deps: UiDeps): "added" | "present" | "none" {
  if (doc.querySelector(`.${MARKER}`)) return "present";
  const info = pageInfo(doc, doc.location.href);
  if (!info) return "none";
  return enhancePage(doc, info, deps) ? "added" : "none";
}

/** Seconds to wait for the external links editor; a page without it, like an error page, never gets one. */
export const MOUNT_ATTEMPTS = 60;

/**
 * The external links editor mounts after the page loads; poll once a second until it is there. The
 * panel sits outside the editor and finds the editor again on every Add, so polling stops once it is
 * in, and gives up after `attempts` tries.
 */
export function mountWhenReady(doc: Document, deps: UiDeps, attempts = MOUNT_ATTEMPTS): void {
  let tries = 0;
  const timer = setInterval(() => {
    if (enhance(doc, deps) !== "none" || ++tries >= attempts) clearInterval(timer);
  }, 1000);
}

function start(): void {
  const schedule = createRequestQueue();
  const deps: UiDeps = {
    version: VERSION,
    sites: SITES,
    fetchText: (url, charset, emptyStatus) => gmFetchText(url, charset, GM_xmlhttpRequest, emptyStatus),
    lookupPeople: (mbid) => lookupWorkPeople(mbid, (url) => fetchJson(url, { schedule })),
    hasLink: (url) => hasLink(document, url),
    addLink: (url) => addLink(document, url),
  };
  mountWhenReady(document, deps);
}

if (typeof window !== "undefined" && typeof document !== "undefined" && /(^|\.)musicbrainz\.org$/.test(window.location.hostname)) {
  start();
}
