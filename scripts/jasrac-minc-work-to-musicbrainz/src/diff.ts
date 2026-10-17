import { attributeKeys, LANG_NO_LYRICS, WORK_TYPE_SONG, type SeedRel, type WorkKind } from "./mapping";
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
  languageId: number | null;
  rels: SeedRel[];
  mismatches: RelMismatch[];
  iswcIndex: number;
  attributeIndex: number;
}

function hasAttribute(mb: MbWork, type: string, value: string | null): boolean {
  return value !== null && mb.attributes.some((a) => a.type === type && a.value === value);
}

function sameTarget(r: MbRelation, seed: SeedRel): boolean {
  const want = seed.target.toLowerCase();
  return r.linkTypeId === seed.linkType && [targetName(r.name), targetName(r.sortName)].some((n) => n.toLowerCase() === want);
}

function relAttributes(r: MbRelation): string {
  return attributeKeys([...r.attributes, ...r.attributeIds]).join(" ");
}

/** Splits seeds into those missing from the work and those present only with other attributes. */
function compareRels(mb: MbWork, seeds: SeedRel[]): { rels: SeedRel[]; mismatches: RelMismatch[] } {
  const rels: SeedRel[] = [];
  const mismatches: RelMismatch[] = [];
  for (const seed of seeds) {
    const same = mb.relations.filter((r) => sameTarget(r, seed));
    const want = attributeKeys(seed.attributes).join(" ");
    if (same.some((r) => relAttributes(r) === want)) continue;
    if (same.length > 0) mismatches.push({ seed, existing: same });
    else rels.push(seed);
  }
  return { rels, mismatches };
}

export function diffWork(info: WorkInfo, seeds: SeedRel[], kind: WorkKind, mb: MbWork): WorkDiff {
  const { rels, mismatches } = compareRels(mb, seeds);
  return {
    iswc: info.iswc !== null && !mb.iswcs.includes(info.iswc) ? info.iswc : null,
    jasracCode: info.jasracCode !== null && !hasAttribute(mb, "JASRAC ID", info.jasracCode) ? info.jasracCode : null,
    nextoneCode: info.nextoneCode !== null && !hasAttribute(mb, "NexTone ID", info.nextoneCode) ? info.nextoneCode : null,
    typeId: kind === "song" && mb.type === null ? WORK_TYPE_SONG : null,
    languageId: kind === "instrumental" && mb.languages.length === 0 ? LANG_NO_LYRICS : null,
    rels,
    mismatches,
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
    diff.languageId === null &&
    diff.rels.length === 0
  );
}
