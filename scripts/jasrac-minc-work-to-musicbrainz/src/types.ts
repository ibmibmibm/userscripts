export type Source = "JASRAC" | "NexTone";
export type Site = "jwid" | "minc";

export interface TitleLine {
  kind: string; // "正題", "副題1", …; minc gives "副題"
  title: string; // as written on the page
  kana: string | null; // J-WID only
  romaji: string | null; // J-WID only
  searchName: boolean; // title starts with ＊ (marker kept in title)
}

export interface Credit {
  source: Source;
  name: string; // as written on the page
  role: string; // 識別 as written
  trust: string | null; // 信託状況 (minc) or 契約 (J-WID)
  society: string | null; // 所属団体 (J-WID only)
  note: string | null; // 特記 (J-WID only)
}

export interface WorkInfo {
  site: Site;
  sourceUrl: string;
  title: string;
  jasracCode: string | null; // "703-4241-5"
  nextoneCode: string | null; // "N00913658"
  iswc: string | null; // "T-102.054.195-9"
  titles: TitleLine[];
  artists: string[];
  credits: Credit[];
}

export interface WorkHit {
  mbid: string;
  title: string;
  type: string | null;
  iswcs: string[];
  disambiguation: string | null;
  writers: string; // "米津玄師 (composer), 米津玄師 (lyricist)"
}

/** An artist or label from a MusicBrainz name search. */
export interface EntityHit {
  mbid: string; // lower case
  name: string;
  sortName: string;
  aliases: string[]; // the name and the sort name of each alias
  disambiguation: string | null;
  type: string | null;
  area: string | null;
}

export interface MbRelation {
  linkTypeId: string;
  targetType: "artist" | "label";
  mbid: string; // the lower-cased MBID of the target; empty when the web service gives none
  name: string;
  sortName: string;
  credit: string; // the name the relationship credits the target as; empty when none
  attributes: string[]; // attribute names as the web service gives them
  attributeIds: string[]; // attribute UUIDs from the web service's "attribute-ids"
}

export interface MbWork {
  mbid: string;
  title: string;
  type: string | null;
  languages: string[];
  iswcs: string[];
  attributes: { type: string; value: string }[];
  relations: MbRelation[];
}
