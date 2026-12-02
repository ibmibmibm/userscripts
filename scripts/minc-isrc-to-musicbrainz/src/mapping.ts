import { analyze, type Analysis } from "./analyze";
import { isPosition } from "./parser";
import type { DiscKind, MbMedium, MbReleaseHit, MincDisc, MincRelease } from "./types";

export interface DiscMapping {
  disc: number;
  included: boolean;
  medium: number;
}

export function isVideoFormat(format: string | null): boolean {
  return format !== null && /dvd|blu-?ray|vhs|video/i.test(format);
}

function mbKind(format: string | null): DiscKind {
  return isVideoFormat(format) ? "video" : "audio";
}

/**
 * Maps each disc to the medium at its position. A disc after the release's last medium goes to that medium
 * and is not included. The decoder skips malformed media and keeps the positions of the others, so the last
 * position can be higher than the number of media, and a disc can map to a medium that is not there;
 * `unknownMedia` finds such a disc.
 */
export function defaultMapping(release: MincRelease, analysis: Analysis, hit: MbReleaseHit | null): DiscMapping[] {
  const lastMedium = hit && hit.media.length > 0 ? Math.max(...hit.media.map((m) => m.position)) : null;
  return analysis.submittableDiscs.map((discPos) => {
    const disc = release.discs.find((d) => d.position === discPos)!;
    let medium = discPos;
    let included = disc.kind === "audio";
    if (lastMedium !== null && discPos > lastMedium) {
      medium = lastMedium;
      included = false;
    }
    return { disc: discPos, included, medium };
  });
}

/** The included discs mapped to a medium that the chosen release does not have. Export must not run then. */
export function unknownMedia(mapping: DiscMapping[], hit: MbReleaseHit | null): DiscMapping[] {
  if (!hit) return [];
  return mapping.filter((m) => m.included && !hit.media.some((x) => x.position === m.medium));
}

export function unknownMediumMessage({ disc, medium }: DiscMapping): string {
  return `Disc ${disc} is mapped to medium ${medium}, which the MusicBrainz release does not have; choose another medium`;
}

export interface TracksBeyondMedium {
  disc: number;
  medium: number;
  /** The medium's track count on MusicBrainz; null when it gives none, so no position is known to be on it. */
  trackCount: number | null;
  /** The positions of the disc's tracks with an ISRC that are higher than the track count, in order. */
  tracks: number[];
}

/**
 * The positions of the disc's tracks with an ISRC that are higher than the medium's track count, in order.
 * A medium without a track count has room for none. Export and the search use this one rule.
 */
export function tracksPastMedium(disc: MincDisc, medium: MbMedium): number[] {
  return disc.tracks
    .filter((t) => t.isrc !== null && t.position > (medium.trackCount ?? 0))
    .map((t) => t.position)
    .sort((a, b) => a - b);
}

/**
 * True when one medium of the release has room for every ISRC of at least one disc with ISRCs (see
 * `tracksPastMedium`). A release without such a medium cannot take a whole disc, so the search goes on.
 */
export function fitsSomeDisc(release: MincRelease, hit: MbReleaseHit): boolean {
  return analyze(release).submittableDiscs.some((position) => {
    const disc = release.discs.find((d) => d.position === position)!;
    return hit.media.some((medium) => tracksPastMedium(disc, medium).length === 0);
  });
}

/**
 * The included discs that have an ISRC at a track position that the chosen medium does not have (see
 * `tracksPastMedium`). Export sends each ISRC to its track position, so it must not run then. Without a
 * release, there is no medium to check.
 */
export function tracksBeyondMedia(release: MincRelease, mapping: DiscMapping[], hit: MbReleaseHit | null): TracksBeyondMedium[] {
  if (!hit) return [];
  const out: TracksBeyondMedium[] = [];
  for (const m of mapping) {
    if (!m.included) continue;
    const disc = release.discs.find((d) => d.position === m.disc);
    const medium = hit.media.find((x) => x.position === m.medium);
    if (!disc || !medium) continue;
    const tracks = tracksPastMedium(disc, medium);
    if (tracks.length > 0) out.push({ disc: m.disc, medium: m.medium, trackCount: medium.trackCount, tracks });
  }
  return out;
}

export function tracksBeyondMediumMessage({ disc, medium, trackCount, tracks }: TracksBeyondMedium): string {
  const plural = tracks.length === 1 ? "track" : "tracks";
  const room =
    trackCount === null ? `MusicBrainz gives no track count for medium ${medium}` : `medium ${medium} has ${trackCount} tracks`;
  return `Disc ${disc} has ISRCs for ${plural} ${tracks.join(", ")}, but ${room}; choose another medium or leave the disc out`;
}

export interface InvalidTrackPositions {
  disc: number;
  /** The positions of the disc's tracks with an ISRC that are not positions (see `isPosition`), in order. */
  tracks: number[];
}

/**
 * The included discs that have an ISRC at a track position that no medium has: below 1, not whole, or past
 * the safe-integer range. The parser does not give such positions, but export names a MagicISRC slot by the
 * position, so it checks them again, with or without a release.
 */
export function invalidTrackPositions(release: MincRelease, mapping: DiscMapping[]): InvalidTrackPositions[] {
  const out: InvalidTrackPositions[] = [];
  for (const m of mapping) {
    if (!m.included) continue;
    const disc = release.discs.find((d) => d.position === m.disc);
    if (!disc) continue;
    const tracks = disc.tracks
      .filter((t) => t.isrc !== null && !isPosition(t.position))
      .map((t) => t.position)
      .sort((a, b) => a - b);
    if (tracks.length > 0) out.push({ disc: m.disc, tracks });
  }
  return out;
}

export function invalidTrackPositionsMessage({ disc, tracks }: InvalidTrackPositions): string {
  const plural = tracks.length === 1 ? "an ISRC at track position" : "ISRCs at track positions";
  const verb = tracks.length === 1 ? "is" : "are";
  return `Disc ${disc} has ${plural} ${tracks.join(", ")}, which ${verb} not valid; wait for MINC to show the track numbers`;
}

/**
 * The problems that block export: track positions that are not valid, shared media, media that the release
 * does not have, and ISRCs at track positions that the chosen medium does not have.
 */
export function mappingErrors(release: MincRelease, mapping: DiscMapping[], hit: MbReleaseHit | null): string[] {
  return [
    ...invalidTrackPositions(release, mapping).map(invalidTrackPositionsMessage),
    ...sharedMedia(mapping).map(sharedMediumMessage),
    ...unknownMedia(mapping, hit).map(unknownMediumMessage),
    ...tracksBeyondMedia(release, mapping, hit).map(tracksBeyondMediumMessage),
  ];
}

export interface SharedMedium {
  medium: number;
  /** The included discs mapped to the medium, in order; two or more. */
  discs: number[];
}

/**
 * The media that more than one included disc uses, in order. Only one disc's ISRCs can be sent per medium,
 * so export must not run while this is not empty.
 */
export function sharedMedia(mapping: DiscMapping[]): SharedMedium[] {
  const includedByMedium = new Map<number, number[]>();
  for (const m of mapping) {
    if (!m.included) continue;
    const discs = includedByMedium.get(m.medium) ?? [];
    discs.push(m.disc);
    includedByMedium.set(m.medium, discs);
  }
  return Array.from(includedByMedium.entries())
    .filter(([, discs]) => discs.length > 1)
    .sort(([a], [b]) => a - b)
    .map(([medium, discs]) => ({ medium, discs: discs.slice().sort((a, b) => a - b) }));
}

export function sharedMediumMessage({ medium, discs }: SharedMedium): string {
  const verb = discs.length === 2 ? "are both mapped" : "are all mapped";
  const discList = discs.map((d) => `Disc ${d}`).join(" and ");
  return `${discList} ${verb} to medium ${medium}; only one disc's ISRCs can be sent per medium`;
}

export interface MappingCheck {
  /** The problems that block export (see `mappingErrors`). */
  errors: string[];
  /** Every warning about the mapping, in display order; the errors are among them. */
  marks: string[];
}

/** Checks the mapping once, so the export button and the warnings use one result. */
export function checkMapping(release: MincRelease, mapping: DiscMapping[], hit: MbReleaseHit | null): MappingCheck {
  const errors = mappingErrors(release, mapping, hit);
  if (!hit) return { errors, marks: errors.slice() };
  const marks: string[] = [];
  const needed = mapping.length;
  if (hit.media.length < needed) {
    const plural = hit.media.length === 1 ? "medium" : "media";
    marks.push(`MusicBrainz release has ${hit.media.length} ${plural} but minc has ${needed} discs with ISRCs`);
  }

  marks.push(...errors);

  for (const m of mapping) {
    if (!m.included) continue;
    const disc = release.discs.find((d) => d.position === m.disc)!;
    const medium = hit.media.find((x) => x.position === m.medium);
    if (!medium) continue;
    const problems: string[] = [];
    if (medium.trackCount !== disc.tracks.length) problems.push("track count differs");
    if (mbKind(medium.format) !== disc.kind) problems.push("kind differs");
    if (problems.length > 0) {
      marks.push(
        `Disc ${disc.position} (${disc.format}, ${disc.tracks.length} tracks) is mapped to medium ${medium.position} ` +
          `(${medium.format ?? "unknown format"}, ${medium.trackCount ?? "unknown number of"} tracks): ${problems.join(", ")}`,
      );
    }
  }
  return { errors, marks };
}
