import type { SeedRel, TargetType } from "./mapping";
import { fold, targetName } from "./normalize";
import { matchKey, type CachedMatch } from "./store";
import type { EntityHit, MbWork } from "./types";

/** Where a pick came from: the user's select, the work, the cache, the search, or nothing. */
export type PickSource = "manual" | "work" | "cache" | "exact" | "recent" | "none";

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

/** The one MBID that the work links under this name and type, in any link type; null when none or several. */
function workTarget(work: MbWork, type: TargetType, target: string): { mbid: string; name: string } | null {
  const found = new Map<string, string>();
  for (const r of work.relations) {
    if (r.targetType !== type || r.mbid === "") continue;
    if (sameName([r.name, r.sortName, r.credit], target)) found.set(r.mbid, r.name);
  }
  if (found.size !== 1) return null;
  const [[mbid, name]] = [...found];
  return { mbid, name };
}

export interface MatchInput {
  type: TargetType;
  target: string;
  /** The selected MusicBrainz work, on Update. */
  work: MbWork | null;
  cached: CachedMatch | null;
  /** The search result; null while the search runs or after it failed. */
  hits: EntityHit[] | null;
  recent: Set<string>;
}

/** The pick for a credit name, without the user's choice: work, cache, exact, recent, then name only. */
export function chooseMatch(input: MatchInput): Pick {
  const { type, target, work, cached, hits, recent } = input;
  const own = work ? workTarget(work, type, target) : null;
  if (own) return { ...own, source: "work" };
  if (cached) return { mbid: cached.mbid, name: cached.name, source: "cache" };
  const exact = (hits ?? []).filter((h) => isExact(h, target));
  if (exact.length === 1) return { mbid: exact[0].mbid, name: exact[0].name, source: "exact" };
  const recentExact = exact.filter((h) => recent.has(h.mbid));
  if (recentExact.length === 1) return { mbid: recentExact[0].mbid, name: recentExact[0].name, source: "recent" };
  return { mbid: null, name: target, source: "none" };
}

/**
 * Copies of the seeds with the MBID of their pick. Seeds that end up with the same link type, MBID and
 * attributes (two spellings of one artist) become one, with the credits of both.
 */
export function applyPicks(seeds: SeedRel[], picks: Map<string, Pick>): SeedRel[] {
  const out: SeedRel[] = [];
  for (const s of seeds) {
    const mbid = picks.get(matchKey(s.targetType, s.target))?.mbid ?? null;
    const attrs = [...s.attributes].sort().join(" ");
    const same = mbid
      ? out.find((o) => o.mbid === mbid && o.linkType === s.linkType && [...o.attributes].sort().join(" ") === attrs)
      : undefined;
    if (same) same.from = [...same.from, ...s.from];
    else out.push({ ...s, mbid });
  }
  return out;
}
