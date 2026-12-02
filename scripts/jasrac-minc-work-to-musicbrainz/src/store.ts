import type { TargetType } from "./mapping";

/** Key-value storage that the script keeps across pages and sites (GM storage on a real page). */
export interface Store {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}

/** The entity chosen for a credit name. `mbid: null` means "seed the name". */
export interface CachedMatch {
  mbid: string | null;
  name: string;
  /** The last use, in ms since the epoch. */
  used: number;
}

export interface MatchStore {
  get(key: string): CachedMatch | null;
  put(key: string, mbid: string | null, name: string): void;
  /** Marks an existing entry as used now. */
  touch(key: string): void;
  /** The MBIDs from the MusicBrainz recent list of this type. */
  recent(type: TargetType): Set<string>;
}

type RecentMap = Record<TargetType, Record<string, number>>;

const CACHE_KEY = "matchCache";
const RECENT_KEY = "recentEntities";
const CLEANUP_KEY = "lastCleanup";
const SNAPSHOT_KEY = "recentSnapshot";

const DAY_MS = 24 * 3600 * 1000;
const MAX_AGE_MS = 365 * DAY_MS;
const RECENT_CAP = 100;
const TYPES: TargetType[] = ["artist", "label"];
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function matchKey(type: TargetType, target: string): string {
  return `${type}:${target}`;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isMatch(v: unknown): v is CachedMatch {
  return (
    isObject(v) &&
    (v.mbid === null || typeof v.mbid === "string") &&
    typeof v.name === "string" &&
    typeof v.used === "number"
  );
}

/** The cache as stored, without the entries that are not readable. */
function readCache(store: Store): Record<string, CachedMatch> {
  const raw = store.get<unknown>(CACHE_KEY, {});
  const out: Record<string, CachedMatch> = {};
  if (isObject(raw)) for (const [k, v] of Object.entries(raw)) if (isMatch(v)) out[k] = v;
  return out;
}

function readRecent(store: Store): RecentMap {
  const raw = store.get<unknown>(RECENT_KEY, {});
  const out: RecentMap = { artist: {}, label: {} };
  if (!isObject(raw)) return out;
  for (const type of TYPES) {
    const list = raw[type];
    if (!isObject(list)) continue;
    for (const [id, seen] of Object.entries(list)) if (MBID.test(id) && typeof seen === "number") out[type][id] = seen;
  }
  return out;
}

/**
 * Each write reads the stored value again and changes one entry, so a write from another tab
 * in between is kept.
 */
export function createMatchStore(store: Store, now: () => number): MatchStore {
  return {
    get: (key) => readCache(store)[key] ?? null,
    put: (key, mbid, name) => {
      const cache = readCache(store);
      cache[key] = { mbid: mbid === null ? null : mbid.toLowerCase(), name, used: now() };
      store.set(CACHE_KEY, cache);
    },
    touch: (key) => {
      const cache = readCache(store);
      const entry = cache[key];
      if (!entry) return;
      cache[key] = { ...entry, used: now() };
      store.set(CACHE_KEY, cache);
    },
    recent: (type) => new Set(Object.keys(readRecent(store)[type])),
  };
}

/** The value has entries as MBID strings, or older objects with `gid` or `id`. */
function entryId(v: unknown): string | null {
  const id = typeof v === "string" ? v : isObject(v) ? (typeof v.gid === "string" ? v.gid : v.id) : null;
  return typeof id === "string" && MBID.test(id) ? id.toLowerCase() : null;
}

/** The artist and label MBIDs from the MusicBrainz `recentAutocompleteEntities` value, newest first. */
export function parseRecent(raw: string | null): Record<TargetType, string[]> {
  const out: Record<TargetType, string[]> = { artist: [], label: [] };
  if (raw === null) return out;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!isObject(json)) return out;
  for (const type of TYPES) {
    const list = json[type];
    if (!Array.isArray(list)) continue;
    for (const v of list) {
      const id = entryId(v);
      if (id && !out[type].includes(id)) out[type].push(id);
    }
  }
  return out;
}

/** The newest `RECENT_CAP` entries of `list`. */
function capped(list: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(list)
      .sort((a, b) => b[1] - a[1])
      .slice(0, RECENT_CAP),
  );
}

/** The MusicBrainz list as the last sync saw it, or null before the first sync. */
function readSnapshot(store: Store): Record<TargetType, string[]> | null {
  const raw = store.get<unknown>(SNAPSHOT_KEY, null);
  if (!isObject(raw)) return null;
  const out: Record<TargetType, string[]> = { artist: [], label: [] };
  for (const type of TYPES) {
    const list = raw[type];
    if (Array.isArray(list)) out[type] = list.filter((v): v is string => typeof v === "string");
  }
  return out;
}

/**
 * Merges the MusicBrainz recent list into the stored one. The n-th newest is seen at `now - n`. Only an
 * entry that is new since the last sync, or that moved nearer the front (used again), is copied, so an
 * entry removed by clearAll comes back only when it is used again on MusicBrainz. Nothing is written when
 * the list did not change.
 */
export function syncRecent(store: Store, raw: string | null, now: number): void {
  const parsed = parseRecent(raw);
  if (parsed.artist.length === 0 && parsed.label.length === 0) return;
  const before = readSnapshot(store);
  const recent = readRecent(store);
  let copied = false;
  for (const type of TYPES) {
    parsed[type].forEach((id, n) => {
      const was = before ? before[type].indexOf(id) : -1;
      if (before && was !== -1 && was <= n) return;
      recent[type][id] = Math.max(recent[type][id] ?? 0, now - n);
      copied = true;
    });
    recent[type] = capped(recent[type]);
  }
  if (copied) store.set(RECENT_KEY, recent);
  if (JSON.stringify(before) !== JSON.stringify(parsed)) store.set(SNAPSHOT_KEY, parsed);
}

/**
 * Drops cache entries not used for 365 days and recent MBIDs not seen for 365 days. Runs at most once
 * a day; returns whether it ran.
 */
export function cleanup(store: Store, now: number): boolean {
  const last = store.get<unknown>(CLEANUP_KEY, null);
  if (typeof last === "number" && now - last < DAY_MS) return false;
  const limit = now - MAX_AGE_MS;
  const cache = readCache(store);
  store.set(CACHE_KEY, Object.fromEntries(Object.entries(cache).filter(([, v]) => v.used > limit)));
  const recent = readRecent(store);
  for (const type of TYPES) recent[type] = Object.fromEntries(Object.entries(recent[type]).filter(([, seen]) => seen > limit));
  store.set(RECENT_KEY, recent);
  store.set(CLEANUP_KEY, now);
  return true;
}

export function clearAll(store: Store): void {
  store.set(CACHE_KEY, {});
  store.set(RECENT_KEY, { artist: {}, label: {} });
}

/** A Store that keeps values only while the page is open, for when GM storage is not there. */
export function inMemoryStore(): Store {
  const data = new Map<string, unknown>();
  return {
    get: <T>(key: string, fallback: T): T => (data.has(key) ? (data.get(key) as T) : fallback),
    set: (key, value) => {
      data.set(key, value);
    },
  };
}
