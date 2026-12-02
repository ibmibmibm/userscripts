import { arr, artistCreditPhrase, isJson, luceneQuote, objects, parseMbRef, str, type Json } from "../../../lib/musicbrainz-json";
import { createRequestQueue, type RequestQueue } from "../../../lib/musicbrainz-queue";
import { mbGetJson } from "../../../lib/musicbrainz-request";
import { throwIfAborted } from "../../../lib/timeout-signal";
import { fitsSomeDisc } from "./mapping";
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
            trackCount: typeof m["track-count"] === "number" ? m["track-count"] : null,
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

/** True when a medium can take an ISRC: MusicBrainz gives its track count, and the count is above 0. */
export function isUsableMedium(medium: MbMedium): boolean {
  return medium.trackCount !== null && medium.trackCount > 0;
}

/**
 * True when a release has usable media: at least one medium that can take an ISRC. The release lookup and
 * the choice of a release use this one rule.
 */
export function hasUsableMedia(hit: MbReleaseHit): boolean {
  return hit.media.some(isUsableMedium);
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
 * with room for every ISRC of at least one disc (see `fitsSomeDisc`, which export's track check shares).
 * A barcode match with only a shorter medium thus does not hide a catalog match that fits. When no query
 * finds such a release, it gives the hits of every query, each release once, so the caller can offer the
 * ones with usable media or say that none has them. Aborting `signal` drops the request in flight and any
 * query that still waits in the queue; the search then rejects.
 */
export async function searchReleases(
  release: MincRelease,
  fetchFn: typeof fetch = fetch,
  schedule: RequestQueue = mbQueue,
  signal?: AbortSignal,
): Promise<MbReleaseHit[]> {
  const others: MbReleaseHit[] = [];
  for (const query of buildQueries(release)) {
    throwIfAborted(signal);
    let hits = await runQuery(query, fetchFn, schedule, signal);
    if (query.startsWith("barcode:") && release.barcode) {
      hits = hits.filter((h) => h.barcode === release.barcode);
    }
    if (hits.some((h) => fitsSomeDisc(release, h))) return hits;
    for (const h of hits) if (!others.some((o) => o.mbid === h.mbid)) others.push(h);
  }
  return others;
}

/** MBID from a bare MBID or a MusicBrainz release URL, lower-cased; null otherwise. See parseMbRef. */
export function parseReleaseRef(text: string): string | null {
  return parseMbRef(text, "release");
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
