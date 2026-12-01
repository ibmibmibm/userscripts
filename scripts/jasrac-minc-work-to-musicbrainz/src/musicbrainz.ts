import { arr, luceneQuote, type Json } from "../../../lib/musicbrainz-json";
import { createRequestQueue, type RequestQueue } from "../../../lib/musicbrainz-queue";
import { mbGetJson } from "../../../lib/musicbrainz-request";
import type { MbRelation, MbWork, WorkHit } from "./types";

const WS = "https://musicbrainz.org/ws/2/";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export class MbNotFound extends Error {
  constructor() {
    super("Work not found");
    this.name = "MbNotFound";
  }
}

/** The one queue that all requests of this script instance share by default, retries included. */
const shared = createRequestQueue();

export interface MbOptions {
  fetchFn?: typeof fetch;
  /** Wait between 503 retries. */
  sleep?: (ms: number) => Promise<void>;
  /** Sets the random part of the 503 retry wait; see mbGetJson. Tests pass `() => 0`. */
  random?: () => number;
  queue?: RequestQueue;
  /** Abort to drop a request that is no longer needed. It sends nothing if it aborts before its turn. */
  signal?: AbortSignal;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** GETs JSON; retries twice after two seconds on 503, and rejects a 404 with MbNotFound. */
function request(path: string, opts: MbOptions): Promise<unknown> {
  return mbGetJson(WS + path, {
    queue: opts.queue ?? shared,
    fetchFn: opts.fetchFn,
    sleep: opts.sleep,
    random: opts.random,
    retries503: 2,
    retryDelayMs: 2000,
    signal: opts.signal,
    notFound: () => new MbNotFound(),
  });
}

export function iswcQuery(iswc: string): string {
  return `iswc:${luceneQuote(iswc)}`;
}

export function titleQuery(title: string): string {
  return `work:${luceneQuote(title)}`;
}

export function toWorkHit(json: unknown): WorkHit {
  const j = (json ?? {}) as Json;
  const writers = arr(j.relations)
    .filter((r) => r.artist)
    .map((r) => `${str((r.artist as Json).name) ?? ""} (${str(r.type) ?? ""})`)
    .join(", ");
  return {
    mbid: str(j.id) ?? "",
    title: str(j.title) ?? "",
    type: str(j.type),
    iswcs: arr(j.iswcs).map(String),
    disambiguation: str(j.disambiguation),
    writers,
  };
}

function toRelation(r: Json): MbRelation | null {
  const target = (r.artist ?? r.label) as Json | undefined;
  if (!target) return null;
  return {
    linkTypeId: str(r["type-id"]) ?? "",
    targetType: r.artist ? "artist" : "label",
    name: str(target.name) ?? "",
    sortName: str(target["sort-name"]) ?? "",
    attributes: arr(r.attributes).map(String),
    attributeIds: Object.values((r["attribute-ids"] ?? {}) as Json).map(String),
  };
}

export function toMbWork(json: unknown): MbWork {
  const j = (json ?? {}) as Json;
  return {
    mbid: str(j.id) ?? "",
    title: str(j.title) ?? "",
    type: str(j.type),
    languages: arr(j.languages).map(String),
    iswcs: arr(j.iswcs).map(String),
    attributes: arr(j.attributes).map((a) => ({ type: str(a.type) ?? "", value: str(a.value) ?? "" })),
    relations: arr(j.relations)
      .map(toRelation)
      .filter((r): r is MbRelation => r !== null),
  };
}

async function search(query: string, opts: MbOptions): Promise<WorkHit[]> {
  const body = (await request(`work/?fmt=json&limit=25&query=${encodeURIComponent(query)}`, opts)) as Json;
  return arr(body.works).map(toWorkHit);
}

export async function searchByIswc(iswc: string, opts: MbOptions = {}): Promise<WorkHit[]> {
  const hits = await search(iswcQuery(iswc), opts);
  return hits.filter((h) => h.iswcs.includes(iswc));
}

export async function searchByTitle(title: string, opts: MbOptions = {}): Promise<WorkHit[]> {
  return search(titleQuery(title), opts);
}

export async function lookupWork(mbid: string, opts: MbOptions = {}): Promise<MbWork> {
  return toMbWork(await request(`work/${mbid}?fmt=json&inc=artist-rels+label-rels`, opts));
}

/**
 * MBID from a bare MBID or a MusicBrainz work URL, lower-cased; null otherwise. The URL must be http or https on
 * musicbrainz.org or one of its subdomains (beta., test., www.), and its path must start with /work/<mbid>.
 */
export function parseWorkRef(text: string): string | null {
  const t = text.trim();
  if (new RegExp(`^${UUID}$`, "i").test(t)) return t.toLowerCase();
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "musicbrainz.org" && !host.endsWith(".musicbrainz.org")) return null;
  const m = new RegExp(`^/work/(${UUID})(?:/|$)`, "i").exec(url.pathname);
  return m ? m[1].toLowerCase() : null;
}
