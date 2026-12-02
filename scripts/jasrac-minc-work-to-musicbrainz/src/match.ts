import type { SeedRel, TargetType } from "./mapping";
import { fold, targetName } from "./normalize";
import { matchKey, type CachedMatch } from "./store";
import type { EntityHit, MbWork } from "./types";

/**
 * Where a pick came from: the user's select, the work, the cache, the search, or nothing. "conflict"
 * means the work links several entities under the name in this link type, so the user must choose.
 */
export type PickSource = "manual" | "work" | "conflict" | "cache" | "exact" | "recent" | "none";

export interface Pick {
  /** null seeds the name. */
  mbid: string | null;
  name: string;
  source: PickSource;
}

/** A name in the form used for comparison: folded, cleaned like a seed target, lower case. */
function key(name: string): string {
  return targetName(fold(name)).toLowerCase();
}

function sameName(names: string[], target: string): boolean {
  const t = key(target);
  return names.some((n) => n !== "" && key(n) === t);
}

/** True when the name, the sort name, or an alias of the hit is the target. */
export function isExact(hit: EntityHit, target: string): boolean {
  return sameName([hit.name, hit.sortName, ...hit.aliases], target);
}

/**
 * The entity that the work links under this name and type. The relations with the same link type come
 * first: one MBID there is the target, and several are a conflict. Without such a relation, one MBID in
 * any other link type is the target. Otherwise there is none.
 */
function workTarget(work: MbWork, type: TargetType, linkType: string, target: string): { mbid: string; name: string } | "conflict" | null {
  const sameType = new Map<string, string>();
  const anyType = new Map<string, string>();
  for (const r of work.relations) {
    if (r.targetType !== type || r.mbid === "") continue;
    if (!sameName([r.name, r.sortName, r.credit], target)) continue;
    anyType.set(r.mbid, r.name);
    if (r.linkTypeId === linkType) sameType.set(r.mbid, r.name);
  }
  const found = sameType.size > 0 ? sameType : anyType;
  if (sameType.size > 1) return "conflict";
  if (found.size !== 1) return null;
  const [[mbid, name]] = [...found];
  return { mbid, name };
}

export interface MatchInput {
  type: TargetType;
  /** The link type of the relationship, which decides which relations of the work count first. */
  linkType: string;
  target: string;
  /** The selected MusicBrainz work, on Update. */
  work: MbWork | null;
  cached: CachedMatch | null;
  /** The search result; null while the search runs or after it failed. */
  hits: EntityHit[] | null;
  recent: Set<string>;
}

/** The pick for a relationship, without the user's choice: work, cache, exact, recent, then name only. */
export function chooseMatch(input: MatchInput): Pick {
  const { type, linkType, target, work, cached, hits, recent } = input;
  const own = work ? workTarget(work, type, linkType, target) : null;
  if (own === "conflict") return { mbid: null, name: target, source: "conflict" };
  if (own) return { ...own, source: "work" };
  if (cached) return { mbid: cached.mbid, name: cached.name, source: "cache" };
  const exact = (hits ?? []).filter((h) => isExact(h, target));
  if (exact.length === 1) return { mbid: exact[0].mbid, name: exact[0].name, source: "exact" };
  const recentExact = exact.filter((h) => recent.has(h.mbid));
  if (recentExact.length === 1) return { mbid: recentExact[0].mbid, name: recentExact[0].name, source: "recent" };
  return { mbid: null, name: target, source: "none" };
}

/** The key of one relationship: its link type, its attributes, its target type and its name. */
export function pickKey(seed: SeedRel): string {
  return `${seed.linkType}|${[...seed.attributes].sort().join(" ")}|${matchKey(seed.targetType, seed.target)}`;
}

/**
 * Copies of the seeds with the MBID of their pick. Seeds that end up with the same link type, MBID and
 * attributes (two spellings of one artist) become one, with the credits of both.
 */
export function applyPicks(seeds: SeedRel[], picks: Map<string, Pick>): SeedRel[] {
  const out: SeedRel[] = [];
  for (const s of seeds) {
    const mbid = picks.get(pickKey(s))?.mbid ?? null;
    const attrs = [...s.attributes].sort().join(" ");
    const same = mbid
      ? out.find((o) => o.mbid === mbid && o.linkType === s.linkType && [...o.attributes].sort().join(" ") === attrs)
      : undefined;
    if (same) same.from = [...same.from, ...s.from];
    else out.push({ ...s, mbid });
  }
  return out;
}
