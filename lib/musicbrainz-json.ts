/** A JSON object from the MusicBrainz web service. */
export type Json = Record<string, unknown>;

/** `v` when it is an array, else an empty array. */
export function arr(v: unknown): Json[] {
  return Array.isArray(v) ? (v as Json[]) : [];
}

/** `s` as one quoted Lucene search term, with its quotes and backslashes escaped. */
export function luceneQuote(s: string): string {
  return '"' + s.replace(/(["\\])/g, "\\$1") + '"';
}

/** Regular expression source for one MBID (a UUID), with no anchors and no capture group. Use it with the "i" flag. */
export const MBID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * An "artist-credit" array as one phrase: each credited name (not artist.name) followed by its join phrase, untrimmed.
 * A missing or non-string name or join phrase counts as empty.
 */
export function artistCreditPhrase(credit: unknown): string {
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  return arr(credit).map((c) => s(c.name) + s(c.joinphrase)).join("");
}
