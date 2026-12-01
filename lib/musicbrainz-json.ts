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
