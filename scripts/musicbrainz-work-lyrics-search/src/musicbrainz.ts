import { arr, artistCreditPhrase, isJson, MBID_PATTERN, objects, type Json } from "../../../lib/musicbrainz-json";
import type { RequestQueue } from "../../../lib/musicbrainz-queue";
import { mbGetJson } from "../../../lib/musicbrainz-request";
import type { WorkCredits, WorkPeople } from "./types";

const WS = "https://musicbrainz.org/ws/2/";
const EDIT_PATH = new RegExp(`^/work/(${MBID_PATTERN})/edit$`, "i");

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Lower-cased MBID from a work edit URL, null for other pages. */
export function mbidFromUrl(href: string): string | null {
  let path: string;
  try {
    path = new URL(href).pathname;
  } catch {
    return null;
  }
  const m = EDIT_PATH.exec(path);
  return m ? m[1].toLowerCase() : null;
}

export type FetchJson = (url: string) => Promise<unknown>;

export interface FetchOptions {
  /** Every attempt, the retry too, waits for its turn here. Make one per script instance with createRequestQueue. */
  schedule: RequestQueue;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Sets the random part of the 503 retry wait; see mbGetJson. Tests pass `() => 0`. */
  random?: () => number;
}

/** GET JSON from the web service; retries once after two seconds on 503. */
export function fetchJson(url: string, opts: FetchOptions): Promise<unknown> {
  return mbGetJson(url, { queue: opts.schedule, fetchFn: opts.fetchFn, sleep: opts.sleep, random: opts.random, retries503: 1, retryDelayMs: 2000 });
}

/** Adds the non-empty names to the set, which keeps each name at its first place. */
function addNames(set: Set<string>, names: Iterable<string>): Set<string> {
  for (const n of names) if (n) set.add(n);
  return set;
}

const joinNames = (set: Set<string>): string => Array.from(set).join(" / ");

/** Names of related artists with link type "lyricist" and "composer", joined with " / ". */
export function peopleFromWork(json: unknown): { lyricist: string; composer: string } {
  const rels = objects((json as Json)?.relations);
  const names = (type: string) => joinNames(addNames(new Set(), rels.filter((r) => str(r.type) === type && isJson(r.artist)).map((r) => str((r.artist as Json).name))));
  return { lyricist: names("lyricist"), composer: names("composer") };
}

/** Distinct artist credit phrases of the recordings, joined with " / ". */
export function artistFromRecordings(json: unknown): string {
  return joinNames(addNames(new Set(), creditPhrases(arr((json as Json)?.recordings))));
}

/** The artist credit of each recording row as one phrase; a row that is not an object gives none. */
function creditPhrases(rows: unknown[]): string[] {
  return rows.filter(isJson).map((rec) => artistCreditPhrase(rec["artist-credit"]));
}

/** Recordings per page, the most the web service gives. */
const RECORDINGS_PAGE_SIZE = 100;
/** Pages of recordings to read at most, so a work with thousands of recordings stays a few seconds. */
export const MAX_RECORDING_PAGES = 5;

/**
 * The work's people. The artist comes from up to MAX_RECORDING_PAGES pages of recordings; when the
 * work has more recordings, artistSampled is true. When a recordings page fails, cannot be read,
 * or comes back empty before the recording count is reached, the work's people and the artists of
 * the pages read so far are kept, artistIncomplete is true, artistError tells why, and artistPages
 * counts the pages read. Only a failed work request rejects.
 *
 * The recordings requests take a second each, so onWork gets the work's title, lyricist, and
 * composer as soon as the work request returns, before the first recordings request.
 */
export async function lookupWorkPeople(mbid: string, fetchJsonFn: FetchJson, onWork?: (credits: WorkCredits) => void): Promise<WorkPeople> {
  const work = await fetchJsonFn(`${WS}work/${mbid}?inc=artist-rels&fmt=json`);
  const credits = peopleFromWork(work);
  onWork?.({ title: str((work as Json)?.title), ...credits });
  /** Credit phrases in the order of the recordings, each at its first place. */
  const phrases = new Set<string>();
  let read = 0;
  let total = 0;
  let error: string | null = null;
  let page = 0;
  for (; page < MAX_RECORDING_PAGES; page++) {
    const offset = page * RECORDINGS_PAGE_SIZE;
    let got: unknown[];
    let count: number;
    let pagePhrases: string[];
    // A page that fails to arrive or to read ends the lookup; the pages read before it stay. A page
    // without a recordings list or a recording count, or with a row that is not an object, cannot be
    // read. An empty list ends a complete lookup only when the count says no recordings are left.
    try {
      const json = (await fetchJsonFn(`${WS}recording?work=${mbid}&inc=artist-credits&fmt=json&limit=${RECORDINGS_PAGE_SIZE}&offset=${offset}`)) as Json;
      const recordings = json?.recordings;
      const pageCount = json?.["recording-count"];
      if (!Array.isArray(recordings) || typeof pageCount !== "number" || !recordings.every(isJson)) {
        throw new Error(`MusicBrainz sent a recordings page that could not be read (offset ${offset})`);
      }
      if (recordings.length === 0 && read < pageCount) {
        throw new Error(`MusicBrainz sent an empty recordings page after ${read} of ${pageCount} recordings`);
      }
      got = recordings;
      count = pageCount;
      pagePhrases = creditPhrases(got);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      break;
    }
    addNames(phrases, pagePhrases);
    read += got.length;
    total = count;
    if (read >= total) break;
  }
  // The loop ends early only with an error or with every recording read, so recordings left over
  // here mean the page limit was reached.
  const people: WorkPeople = { artist: joinNames(phrases), ...credits };
  if (error !== null) {
    people.artistIncomplete = true;
    people.artistError = error;
    people.artistPages = page;
  } else if (read < total) {
    people.artistSampled = true;
  }
  return people;
}
