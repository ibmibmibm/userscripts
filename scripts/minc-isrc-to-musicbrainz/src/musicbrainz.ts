import type { MbMedium, MbReleaseHit, MincRelease } from "./types";

const WS = "https://musicbrainz.org/ws/2/release/";

/** Minimum time between the starts of two MusicBrainz requests, after its one-request-per-second limit. */
export const MB_REQUEST_SPACING_MS = 1000;

/** Runs a request task when its turn comes. */
export type RequestScheduler = <T>(task: () => Promise<T>) => Promise<T>;

/**
 * Makes a scheduler that starts tasks one at a time, at least `spacingMs` apart.
 * It only spaces requests of this script instance; it cannot enforce the per-IP limit across tabs or other apps.
 */
export function createScheduler(spacingMs: number = MB_REQUEST_SPACING_MS): RequestScheduler {
  let nextStart = 0;
  let gate: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const turn = gate.then(async () => {
      // performance.now() is an elapsed-time clock, so a change of the system clock cannot shorten or stretch the gap.
      // The wait is measured again after each timer, in case a timer fires early.
      for (let wait = nextStart - performance.now(); wait > 0; wait = nextStart - performance.now()) {
        await new Promise((r) => setTimeout(r, wait));
      }
      nextStart = performance.now() + spacingMs;
    });
    gate = turn;
    return turn.then(task);
  };
}

/** The one scheduler for every MusicBrainz request of this script instance. */
export const mbScheduler: RequestScheduler = createScheduler();

export function catnoForQuery(catalogNumber: string): string {
  return catalogNumber.split("/")[0].trim();
}

function luceneQuote(s: string): string {
  return '"' + s.replace(/(["\\])/g, "\\$1") + '"';
}

export function buildQueries(release: MincRelease): string[] {
  const queries: string[] = [];
  if (release.barcode) queries.push(`barcode:${release.barcode}`);
  const catno = catnoForQuery(release.catalogNumber);
  if (catno.length > 0) queries.push(`catno:${luceneQuote(catno)}`);
  return queries;
}

type Json = Record<string, unknown>;

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function toReleaseHit(json: unknown): MbReleaseHit {
  const j = (json ?? {}) as Json;
  const credits = Array.isArray(j["artist-credit"]) ? (j["artist-credit"] as Json[]) : [];
  const artist = credits.map((c) => `${str(c.name) ?? ""}${str(c.joinphrase) ?? ""}`).join("");
  const labelInfo = Array.isArray(j["label-info"]) ? (j["label-info"] as Json[]) : [];
  const catalogNumbers = labelInfo.map((li) => str(li["catalog-number"])).filter((c): c is string => c !== null);
  const mediaJson = Array.isArray(j.media) ? (j.media as Json[]) : [];
  const media: MbMedium[] = mediaJson.map((m, i) => ({
    position: typeof m.position === "number" ? m.position : i + 1,
    format: str(m.format),
    trackCount: typeof m["track-count"] === "number" ? (m["track-count"] as number) : 0,
  }));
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

async function runQuery(query: string, fetchFn: typeof fetch, schedule: RequestScheduler): Promise<MbReleaseHit[]> {
  const url = `${WS}?fmt=json&limit=25&query=${encodeURIComponent(query)}`;
  const res = await schedule(() =>
    fetchFn(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) }),
  );
  if (!res.ok) throw new Error(`MusicBrainz responded with HTTP ${res.status}`);
  const body = (await res.json()) as Json;
  const releases = Array.isArray(body.releases) ? (body.releases as unknown[]) : [];
  return releases.map(toReleaseHit);
}

export async function searchReleases(
  release: MincRelease,
  fetchFn: typeof fetch = fetch,
  schedule: RequestScheduler = mbScheduler,
): Promise<MbReleaseHit[]> {
  for (const query of buildQueries(release)) {
    let hits = await runQuery(query, fetchFn, schedule);
    if (query.startsWith("barcode:") && release.barcode) {
      hits = hits.filter((h) => h.barcode === release.barcode);
    }
    if (hits.length > 0) return hits;
  }
  return [];
}

export function mbSearchUrl(catalogNumber: string): string {
  const q = `catno:${luceneQuote(catnoForQuery(catalogNumber))}`;
  return `https://musicbrainz.org/search?type=release&method=advanced&query=${encodeURIComponent(q)}`;
}
