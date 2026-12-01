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
   * Positions of the disc wrappers that have no track table, or fewer track rows than the disc's track
   * count, for example while MINC reloads one. While a
   * disc is missing, the data is not complete and must not be exported.
   */
  missingDiscs: number[];
  /**
   * Positions that the set count (or a higher "[DiscN]" label) expects but that the page does not show,
   * before, between or after the shown discs. The labels keep the shown discs at their own positions, and
   * some products count a disc that MINC does not list, so this gives a warning only.
   */
  unshownDiscs: number[];
  /**
   * True when the page does not show for certain which disc is which: some discs have no "[DiscN]" label,
   * two labels are the same, a label is out of range, or there are no labels and the page shows another
   * number of discs than the set count. ISRCs could then go to the wrong medium, so export must not run.
   */
  positionsUnknown: boolean;
}

export interface MbMedium {
  position: number;
  format: string | null;
  trackCount: number;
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
