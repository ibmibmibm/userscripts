import { arr, artistCreditPhrase, isJson, luceneQuote, MBID_PATTERN, objects, str, type Json } from "../../../lib/musicbrainz-json";
import { createRequestQueue, type RequestQueue } from "../../../lib/musicbrainz-queue";
import { mbGetJson } from "../../../lib/musicbrainz-request";
import { throwIfAborted } from "../../../lib/timeout-signal";
import type { MbMedium, MbReleaseHit, MincRelease } from "./types";

const WS = "https://musicbrainz.org/ws/2/release/";

/** The one queue for every MusicBrainz request of this script instance. */
export const mbQueue: RequestQueue = createRequestQueue();

export function catnoForQuery(catalogNumber: string): string {
  return catalogNumber.split("/")[0].trim();
}

export function buildQueries(release: MincRelease): string[] {
  const queries: string[] = [];
  if (release.barcode) queries.push(`barcode:${release.barcode}`);
  const catno = catnoForQuery(release.catalogNumber);
  if (catno.length > 0) queries.push(`catno:${luceneQuote(catno)}`);
  return queries;
}

export function toReleaseHit(json: unknown): MbReleaseHit {
  const j = (json ?? {}) as Json;
  const artist = artistCreditPhrase(j["artist-credit"]);
  const catalogNumbers = objects(j["label-info"])
    .map((li) => str(li["catalog-number"]))
    .filter((c): c is string => c !== null);
  // A medium without a position takes its place in the array, counted with the members that are not objects.
  const media: MbMedium[] = arr(j.media).flatMap((m, i) =>
    isJson(m)
      ? [
          {
            position: typeof m.position === "number" ? m.position : i + 1,
            format: str(m.format),
            trackCount: typeof m["track-count"] === "number" ? m["track-count"] : 0,
          },
        ]
      : [],
  );
  return {
    mbid: str(j.id) ?? "",
    title: str(j.title) ?? "",
    artist,
    date: str(j.date),
    country: str(j.country),
    catalogNumbers,
    barcode: str(j.barcode),
    media,
  };
}

async function runQuery(
  query: string,
  fetchFn: typeof fetch,
  schedule: RequestQueue,
  signal: AbortSignal | undefined,
): Promise<MbReleaseHit[]> {
  const url = `${WS}?fmt=json&limit=25&query=${encodeURIComponent(query)}`;
  const body = (await mbGetJson(url, { queue: schedule, fetchFn, signal })) as Json;
  return objects(body?.releases).map(toReleaseHit);
}

/**
 * Searches by barcode, then by catalog number, and gives the hits of the first query that finds a release
 * with usable media (at least one medium). When no query finds one, it gives the hits of every query,
 * each release once, so the caller can say that they have no usable media. Aborting `signal` drops the
 * request in flight and any query that still waits in the queue; the search then rejects.
 */
export async function searchReleases(
  release: MincRelease,
  fetchFn: typeof fetch = fetch,
  schedule: RequestQueue = mbQueue,
  signal?: AbortSignal,
): Promise<MbReleaseHit[]> {
  const unusable: MbReleaseHit[] = [];
  for (const query of buildQueries(release)) {
    throwIfAborted(signal);
    let hits = await runQuery(query, fetchFn, schedule, signal);
    if (query.startsWith("barcode:") && release.barcode) {
      hits = hits.filter((h) => h.barcode === release.barcode);
    }
    if (hits.some((h) => h.media.length > 0)) return hits;
    for (const h of hits) if (!unusable.some((u) => u.mbid === h.mbid)) unusable.push(h);
  }
  return unusable;
}

/**
 * MBID from a bare MBID or a MusicBrainz release URL, lower-cased; null otherwise. The URL must be http or
 * https on musicbrainz.org or one of its subdomains (beta., test., www.), and its path must start with
 * /release/<mbid>.
 */
export function parseReleaseRef(text: string): string | null {
  const t = text.trim();
  if (new RegExp(`^${MBID_PATTERN}$`, "i").test(t)) return t.toLowerCase();
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "musicbrainz.org" && !host.endsWith(".musicbrainz.org")) return null;
  const m = new RegExp(`^/release/(${MBID_PATTERN})(?:/|$)`, "i").exec(url.pathname);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Gets one release by its MBID. It rejects when MusicBrainz has no such release, when the request fails or
 * `signal` aborts, and when MusicBrainz answers with another release (for example after a merge, the old
 * MBID gives the new release, whose ID the user has not seen).
 */
export async function lookupRelease(
  mbid: string,
  fetchFn: typeof fetch = fetch,
  schedule: RequestQueue = mbQueue,
  signal?: AbortSignal,
): Promise<MbReleaseHit> {
  // A release lookup gives its media (with format and track count) only with inc=media.
  const url = `${WS}${encodeURIComponent(mbid)}?fmt=json&inc=artist-credits+labels+media`;
  const json = await mbGetJson(url, {
    queue: schedule,
    fetchFn,
    signal,
    notFound: () => new Error("no MusicBrainz release has this MBID"),
  });
  const id = isJson(json) ? str(json.id) : null;
  if (id === null || id.toLowerCase() !== mbid.toLowerCase()) {
    throw new Error(`MusicBrainz returned release ${id ?? "without an ID"} for ${mbid}`);
  }
  return toReleaseHit(json);
}

export function mbSearchUrl(catalogNumber: string): string {
  const q = `catno:${luceneQuote(catnoForQuery(catalogNumber))}`;
  return `https://musicbrainz.org/search?type=release&method=advanced&query=${encodeURIComponent(q)}`;
}
