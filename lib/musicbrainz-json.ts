/** A JSON object from the MusicBrainz web service. */
export type Json = Record<string, unknown>;

/** `v` when it is a non-empty string, else null. */
export function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** `v` when it is an array, else an empty array. Its members are not checked. */
export function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** True for a non-null object that is not an array. */
export function isJson(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The members of array `v` that are JSON objects; null and other members are left out. */
export function objects(v: unknown): Json[] {
  return arr(v).filter(isJson);
}

/** The members of array `v` that are strings; other members are left out. */
export function strings(v: unknown): string[] {
  return arr(v).filter((s): s is string => typeof s === "string");
}

/** `s` as one quoted Lucene search term, with its quotes and backslashes escaped. */
export function luceneQuote(s: string): string {
  return '"' + s.replace(/(["\\])/g, "\\$1") + '"';
}

/** Regular expression source for one MBID (a UUID), with no anchors and no capture group. Use it with the "i" flag. */
export const MBID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * MBID from a bare MBID or a MusicBrainz URL of `entity`, lower-cased; null otherwise. `entity` is the
 * first word of the URL path, such as "release" or "work" (letters and hyphens only, as it goes into a
 * regular expression as it is). The URL must be http or https on musicbrainz.org or one of its
 * subdomains (beta., test., www.), and its path must start with /<entity>/<mbid>. A bare MBID is
 * taken for any entity.
 */
export function parseMbRef(text: string, entity: string): string | null {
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
  const m = new RegExp(`^/${entity}/(${MBID_PATTERN})(?:/|$)`, "i").exec(url.pathname);
  return m ? m[1].toLowerCase() : null;
}

/**
 * An "artist-credit" array as one phrase: each credited name (not artist.name) followed by its join phrase, untrimmed.
 * A missing or non-string name or join phrase counts as empty, and a member that is not an object is left out.
 */
export function artistCreditPhrase(credit: unknown): string {
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  return objects(credit).map((c) => s(c.name) + s(c.joinphrase)).join("");
}
