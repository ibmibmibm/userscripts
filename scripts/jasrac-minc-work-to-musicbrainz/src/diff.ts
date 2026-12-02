import { attributeKeys, WORK_TYPE_SONG, type SeedRel, type WorkKind } from "./mapping";
import { targetName } from "./normalize";
import type { MbRelation, MbWork, WorkInfo } from "./types";

/** A seed whose type and target are on the work, but only with other attributes. */
export interface RelMismatch {
  seed: SeedRel;
  existing: MbRelation[];
}

export interface WorkDiff {
  iswc: string | null;
  jasracCode: string | null;
  nextoneCode: string | null;
  typeId: number | null;
  rels: SeedRel[];
  mismatches: RelMismatch[];
  /** Seeds by name whose name the work links to several entities: shown, never added, until one is chosen. */
  ambiguous: RelMismatch[];
  iswcIndex: number;
  attributeIndex: number;
}

function hasAttribute(mb: MbWork, type: string, value: string | null): boolean {
  return value !== null && mb.attributes.some((a) => a.type === type && a.value === value);
}

function relKey(linkType: string, name: string): string {
  return `${linkType}\n${name.toLowerCase()}`;
}

function relAttributes(r: MbRelation): string {
  return attributeKeys([...r.attributes, ...r.attributeIds]).join(" ");
}

interface IndexedRel {
  rel: MbRelation;
  attributes: string;
}

/**
 * Indexes the relations of the work by link type and target name, under the name, the sort name, and
 * the credited name when there is one. Each list keeps the order of the work and holds a relation once.
 */
function indexRels(mb: MbWork): Map<string, IndexedRel[]> {
  const index = new Map<string, IndexedRel[]>();
  for (const rel of mb.relations) {
    const entry = { rel, attributes: relAttributes(rel) };
    const names = rel.credit === "" ? [rel.name, rel.sortName] : [rel.name, rel.sortName, rel.credit];
    const keys = new Set(names.map((name) => relKey(rel.linkTypeId, targetName(name))));
    for (const key of keys) {
      const list = index.get(key);
      if (list) list.push(entry);
      else index.set(key, [entry]);
    }
  }
  return index;
}

/** Splits seeds into those missing from the work and those present only with other attributes. */
function compareRels(mb: MbWork, seeds: SeedRel[]): { rels: SeedRel[]; mismatches: RelMismatch[]; ambiguous: RelMismatch[] } {
  const rels: SeedRel[] = [];
  const mismatches: RelMismatch[] = [];
  const ambiguous: RelMismatch[] = [];
  const index = indexRels(mb);
  for (const seed of seeds) {
    const same = seed.mbid
      ? mb.relations
          .filter((r) => r.linkTypeId === seed.linkType && r.mbid === seed.mbid)
          .map((rel) => ({ rel, attributes: relAttributes(rel) }))
      : (index.get(relKey(seed.linkType, seed.target)) ?? []);
    if (!seed.mbid && new Set(same.map((r) => r.rel.mbid).filter((m) => m !== "")).size > 1) {
      ambiguous.push({ seed, existing: same.map((r) => r.rel) });
      continue;
    }
    const want = attributeKeys(seed.attributes).join(" ");
    if (same.some((r) => r.attributes === want)) continue;
    if (same.length > 0) mismatches.push({ seed, existing: same.map((r) => r.rel) });
    else rels.push(seed);
  }
  return { rels, mismatches, ambiguous };
}

export function diffWork(info: WorkInfo, seeds: SeedRel[], kind: WorkKind, mb: MbWork): WorkDiff {
  const { rels, mismatches, ambiguous } = compareRels(mb, seeds);
  return {
    iswc: info.iswc !== null && !mb.iswcs.includes(info.iswc) ? info.iswc : null,
    jasracCode: info.jasracCode !== null && !hasAttribute(mb, "JASRAC ID", info.jasracCode) ? info.jasracCode : null,
    nextoneCode: info.nextoneCode !== null && !hasAttribute(mb, "NexTone ID", info.nextoneCode) ? info.nextoneCode : null,
    typeId: kind === "song" && mb.type === null ? WORK_TYPE_SONG : null,
    rels,
    mismatches,
    ambiguous,
    iswcIndex: mb.iswcs.length,
    attributeIndex: mb.attributes.length,
  };
}

/** True when there is nothing to add. Mismatches are only shown, never added. */
export function isEmpty(diff: WorkDiff): boolean {
  return (
    diff.iswc === null &&
    diff.jasracCode === null &&
    diff.nextoneCode === null &&
    diff.typeId === null &&
    diff.rels.length === 0
  );
}
