import type { RequestQueue } from "../../../lib/musicbrainz-queue";
import { timeoutSignal } from "../../../lib/timeout-signal";
import type { WorkPeople } from "./types";

const WS = "https://musicbrainz.org/ws/2/";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const EDIT_PATH = new RegExp(`^/work/(${UUID})/edit$`, "i");

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function arr(v: unknown): Json[] {
  return Array.isArray(v) ? (v as Json[]) : [];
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

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface FetchOptions {
  /** Every attempt, the retry too, waits for its turn here. Make one per script instance with createRequestQueue. */
  schedule: RequestQueue;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** GET JSON from the web service; retries once after two seconds on 503. */
export async function fetchJson(url: string, opts: FetchOptions): Promise<unknown> {
  const fetchFn = opts.fetchFn ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    const res = await opts.schedule(() => fetchFn(url, { headers: { Accept: "application/json" }, signal: timeoutSignal(15000) }));
    if (res.status === 503 && attempt < 1) {
      await sleep(2000);
      continue;
    }
    if (!res.ok) throw new Error(`MusicBrainz responded with HTTP ${res.status}`);
    return res.json();
  }
}

function unique(names: string[]): string[] {
  return names.filter((n, i) => n.length > 0 && names.indexOf(n) === i);
}

/** Names of related artists with link type "lyricist" and "composer", joined with " / ". */
export function peopleFromWork(json: unknown): { lyricist: string; composer: string } {
  const rels = arr((json as Json)?.relations);
  const names = (type: string) => unique(rels.filter((r) => str(r.type) === type && r.artist).map((r) => str((r.artist as Json).name))).join(" / ");
  return { lyricist: names("lyricist"), composer: names("composer") };
}

/** Distinct artist credit phrases of the recordings, joined with " / ". */
export function artistFromRecordings(json: unknown): string {
  const recordings = arr((json as Json)?.recordings);
  const phrases = recordings.map((rec) => arr(rec["artist-credit"]).map((c) => str(c.name) + str(c.joinphrase)).join(""));
  return unique(phrases).join(" / ");
}

/** Recordings per page, the most the web service gives. */
const RECORDINGS_PAGE_SIZE = 100;
/** Pages of recordings to read at most, so a work with thousands of recordings stays a few seconds. */
export const MAX_RECORDING_PAGES = 5;

/**
 * The work's people. The artist comes from up to MAX_RECORDING_PAGES pages of recordings; when the
 * work has more recordings, artistSampled is true. When a recordings page fails, the work's people
 * and the artists of the pages read so far are kept, artistIncomplete is true, artistError tells
 * why, and artistPages counts the pages read. Only a failed work request rejects.
 */
export async function lookupWorkPeople(mbid: string, fetchJsonFn: FetchJson): Promise<WorkPeople> {
  const work = await fetchJsonFn(`${WS}work/${mbid}?inc=artist-rels&fmt=json`);
  const recordings: Json[] = [];
  let total = 0;
  let error: string | null = null;
  let page = 0;
  for (; page < MAX_RECORDING_PAGES; page++) {
    const offset = page * RECORDINGS_PAGE_SIZE;
    let json: Json;
    try {
      json = (await fetchJsonFn(`${WS}recording?work=${mbid}&inc=artist-credits&fmt=json&limit=${RECORDINGS_PAGE_SIZE}&offset=${offset}`)) as Json;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      break;
    }
    const got = arr(json?.recordings);
    recordings.push(...got);
    const count = json?.["recording-count"];
    total = typeof count === "number" ? count : recordings.length;
    if (got.length === 0 || recordings.length >= total) break;
  }
  const people: WorkPeople = { artist: artistFromRecordings({ recordings }), ...peopleFromWork(work) };
  if (error !== null) {
    people.artistIncomplete = true;
    people.artistError = error;
    people.artistPages = page;
  } else if (recordings.length < total) {
    people.artistSampled = true;
  }
  return people;
}
