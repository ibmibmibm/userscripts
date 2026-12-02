export interface MincTrack {
  position: number;
  title: string;
  isrc: string | null;
}

export type DiscKind = "audio" | "video";

export interface MincDisc {
  position: number;
  format: string;
  kind: DiscKind;
  tracks: MincTrack[];
}

export interface MincRelease {
  title: string;
  catalogNumber: string;
  barcode: string | null;
  discCount: number | null;
  trackCount: number | null;
  discs: MincDisc[];
  /**
   * Positions of the disc wrappers that have no track table, or a table without tracks while the disc has
   * some and no row with an ISRC (see `unreadableTracks`), for example while MINC reloads one. While a disc
   * is missing, the data is not complete and must not be exported.
   */
  missingDiscs: number[];
  /**
   * Positions that the set count (or a higher "[DiscN]" label) expects but that the page does not show,
   * before, between or after the shown discs. The labels keep the shown discs at their own positions, and
   * some products count a disc that MINC does not list, so this gives a warning only.
   */
  unshownDiscs: number[];
  /**
   * Discs whose track table lists fewer tracks than MINC counts for them. MINC does this on some products,
   * so it gives a warning only; each listed track keeps its own position.
   */
  shortDiscs: { position: number; listed: number; counted: number }[];
  /**
   * True when the page does not show for certain which disc is which: some discs have no "[DiscN]" label,
   * two labels are the same, a label is out of range, or there are no labels and the page shows another
   * number of discs than the set count. ISRCs could then go to the wrong medium, so export must not run.
   */
  positionsUnknown: boolean;
  /**
   * Track rows that have an ISRC but no readable track number (blank, a placeholder such as "loading", 0,
   * negative or not a whole number), in page order. `row` counts the disc's track rows from 1, and `text` is
   * what the number cell shows. The ISRC has no track to go to, so export must not run while this is not empty.
   */
  unreadableTracks: { disc: number; row: number; isrc: string; text: string }[];
}

export interface MbMedium {
  position: number;
  format: string | null;
  /** The medium's track count; null when MusicBrainz does not give one, apart from a known count of 0. */
  trackCount: number | null;
}

export interface MbReleaseHit {
  mbid: string;
  title: string;
  artist: string;
  date: string | null;
  country: string | null;
  catalogNumbers: string[];
  barcode: string | null;
  media: MbMedium[];
}
