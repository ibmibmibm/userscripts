export interface Query {
  title: string;
  artist: string;
  lyricist: string;
  composer: string;
}

export type Field = keyof Query;

export const FIELDS: Field[] = ["title", "artist", "lyricist", "composer"];

/** One search result row. Fields the site does not list are "". */
export interface Row {
  url: string;
  title: string;
  artist: string;
  lyricist: string;
  composer: string;
}

export interface Site {
  id: string; // "j-lyric"
  name: string; // "J-Lyric"
  origin: string; // "https://j-lyric.net"
  charset?: string; // "shift_jis" for pages that are not UTF-8
  emptyStatus?: number; // HTTP status the site answers when a search has no hits (uta-net: 404)
  buildUrl(q: Query): string;
  parse(doc: Document, origin: string): Row[];
}

export interface ScoredRow {
  row: Row;
  score: number;
  matched: Field[];
}

/** What the work request alone gives: the work's title and the people of its relationships. */
export interface WorkCredits {
  title: string;
  lyricist: string;
  composer: string;
}

export interface WorkPeople {
  artist: string;
  lyricist: string;
  composer: string;
  /** True when the artist comes from only some of the work's recordings. */
  artistSampled?: boolean;
  /** True when a recordings request failed, so the artist comes from only the pages read before it. */
  artistIncomplete?: boolean;
  /** Why the artist is incomplete. */
  artistError?: string;
  /** How many recordings pages the incomplete artist comes from. */
  artistPages?: number;
}

export interface PageInfo {
  kind: "edit" | "create";
  mbid: string | null;
  title: string;
}
