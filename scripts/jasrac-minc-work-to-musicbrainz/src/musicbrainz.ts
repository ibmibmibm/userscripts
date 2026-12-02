import { isJson, luceneQuote, objects, parseMbRef, str, strings, type Json } from "../../../lib/musicbrainz-json";
import { createRequestQueue, type RequestQueue } from "../../../lib/musicbrainz-queue";
import { mbGetJson } from "../../../lib/musicbrainz-request";
import type { EntityHit, MbRelation, MbWork, WorkHit } from "./types";

const WS = "https://musicbrainz.org/ws/2/";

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
  const writers = objects(j.relations)
    .filter((r) => isJson(r.artist))
    .map((r) => `${str((r.artist as Json).name) ?? ""} (${str(r.type) ?? ""})`)
    .join(", ");
  return {
    mbid: str(j.id) ?? "",
    title: str(j.title) ?? "",
    type: str(j.type),
    iswcs: strings(j.iswcs),
    disambiguation: str(j.disambiguation),
    writers,
  };
}

function toRelation(r: Json): MbRelation | null {
  const target = r.artist ?? r.label;
  if (!isJson(target)) return null;
  return {
    linkTypeId: str(r["type-id"]) ?? "",
    targetType: r.artist ? "artist" : "label",
    mbid: (str(target.id) ?? "").toLowerCase(),
    name: str(target.name) ?? "",
    sortName: str(target["sort-name"]) ?? "",
    credit: str(r["target-credit"]) ?? "",
    attributes: strings(r.attributes),
    attributeIds: isJson(r["attribute-ids"]) ? strings(Object.values(r["attribute-ids"])) : [],
  };
}

export function toMbWork(json: unknown): MbWork {
  const j = (json ?? {}) as Json;
  return {
    mbid: str(j.id) ?? "",
    title: str(j.title) ?? "",
    type: str(j.type),
    languages: strings(j.languages),
    iswcs: strings(j.iswcs),
    attributes: objects(j.attributes).map((a) => ({ type: str(a.type) ?? "", value: str(a.value) ?? "" })),
    relations: objects(j.relations)
      .map(toRelation)
      .filter((r): r is MbRelation => r !== null),
  };
}

async function search(query: string, opts: MbOptions): Promise<WorkHit[]> {
  const body = (await request(`work/?fmt=json&limit=25&query=${encodeURIComponent(query)}`, opts)) as Json;
  return objects(body?.works).map(toWorkHit);
}

export async function searchByIswc(iswc: string, opts: MbOptions = {}): Promise<WorkHit[]> {
  const hits = await search(iswcQuery(iswc), opts);
  return hits.filter((h) => h.iswcs.includes(iswc));
}

export async function searchByTitle(title: string, opts: MbOptions = {}): Promise<WorkHit[]> {
  return search(titleQuery(title), opts);
}

export function toEntityHit(json: unknown): EntityHit {
  const j = (json ?? {}) as Json;
  const area = isJson(j.area) ? str(j.area.name) : null;
  return {
    mbid: (str(j.id) ?? "").toLowerCase(),
    name: str(j.name) ?? "",
    sortName: str(j["sort-name"]) ?? "",
    aliases: objects(j.aliases).flatMap((a) => [str(a.name), str(a["sort-name"])].filter((s): s is string => !!s)),
    disambiguation: str(j.disambiguation),
    type: str(j.type),
    area,
  };
}

/** Up to 10 artists or labels whose name, sort name, or alias matches `name`. */
export async function searchEntities(type: "artist" | "label", name: string, opts: MbOptions = {}): Promise<EntityHit[]> {
  const body = (await request(`${type}/?fmt=json&limit=10&query=${encodeURIComponent(luceneQuote(name))}`, opts)) as Json;
  return objects(type === "artist" ? body?.artists : body?.labels).map(toEntityHit);
}

/**
 * Throws unless `json` is the work `mbid` with lists that the edit positions and the existing credits can be
 * taken from.
 *
 * The edit URL adds an ISWC at position iswcs.length and attributes from position attributes.length, so a list
 * that toMbWork would shorten or replace with an empty one would make the edit overwrite existing values. The
 * relations decide which credits the work already has, so a relation list read as shorter or empty would make the
 * diff offer credits that already exist. A work lookup always sends all three lists, as empty arrays when the work
 * has none (checked against musicbrainz.org with inc=artist-rels+label-rels), so a missing list is malformed too:
 * an empty work only has empty arrays. A list is readable when it is an array whose members are all of the expected
 * kind: strings for iswcs, objects for attributes and relations. The other lists stay lenient.
 */
function checkWork(json: unknown, mbid: string): void {
  const id = isJson(json) ? str(json.id) : null;
  if (id === null) throw new Error("MusicBrainz returned no work for this MBID");
  if (id.toLowerCase() !== mbid.toLowerCase()) throw new Error(`MusicBrainz returned another work (${id})`);
  const j = json as Json;
  const readable: [string, (v: unknown) => boolean][] = [
    ["iswcs", (v) => typeof v === "string"],
    ["attributes", isJson],
    ["relations", isJson],
  ];
  for (const [field, member] of readable) {
    const list = j[field];
    if (!Array.isArray(list) || !list.every(member)) throw new Error(`MusicBrainz returned an unreadable ${field} list`);
  }
}

export async function lookupWork(mbid: string, opts: MbOptions = {}): Promise<MbWork> {
  const json = await request(`work/${mbid}?fmt=json&inc=artist-rels+label-rels`, opts);
  checkWork(json, mbid);
  return toMbWork(json);
}

/** MBID from a bare MBID or a MusicBrainz work URL, lower-cased; null otherwise. See parseMbRef. */
export function parseWorkRef(text: string): string | null {
  return parseMbRef(text, "work");
}
