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
  catalogNumber: string | null;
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
   * Positions that the set count expects after the last disc the page shows. Some products count a disc
   * that MINC does not list, so this gives a warning only.
   */
  unshownDiscs: number[];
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
