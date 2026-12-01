import type { Analysis } from "./analyze";
import type { DiscKind, MbReleaseHit, MincRelease } from "./types";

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

/** The problems that block export: shared media and media that the release does not have. */
export function mappingErrors(mapping: DiscMapping[], hit: MbReleaseHit | null): string[] {
  return [...sharedMedia(mapping).map(sharedMediumMessage), ...unknownMedia(mapping, hit).map(unknownMediumMessage)];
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
  const errors = mappingErrors(mapping, hit);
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
          `(${medium.format ?? "unknown format"}, ${medium.trackCount} tracks): ${problems.join(", ")}`,
      );
    }
  }
  return { errors, marks };
}

export function mappingMarks(release: MincRelease, mapping: DiscMapping[], hit: MbReleaseHit | null): string[] {
  return checkMapping(release, mapping, hit).marks;
}
