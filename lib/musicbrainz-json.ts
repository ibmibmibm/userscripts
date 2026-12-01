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
 * An "artist-credit" array as one phrase: each credited name (not artist.name) followed by its join phrase, untrimmed.
 * A missing or non-string name or join phrase counts as empty, and a member that is not an object is left out.
 */
export function artistCreditPhrase(credit: unknown): string {
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  return objects(credit).map((c) => s(c.name) + s(c.joinphrase)).join("");
}
