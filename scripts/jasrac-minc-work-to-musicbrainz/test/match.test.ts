import { LINK, type SeedRel } from "../src/mapping";
import { applyPicks, chooseMatch, isExact, pickKey, type Pick } from "../src/match";
import type { CachedMatch } from "../src/store";
import type { EntityHit, MbRelation, MbWork } from "../src/types";

const A = "72b58017-692f-46ed-96de-13c9f7f5b766";
const B = "e7c8d5ae-2d21-4544-9c80-835a977e9c41";
const C = "f59fdc7d-f8c9-4688-9af6-938afe957460";

const hit = (mbid: string, name: string, over: Partial<EntityHit> = {}): EntityHit => ({
  mbid,
  name,
  sortName: name,
  aliases: [],
  disambiguation: null,
  type: "Person",
  area: null,
  ...over,
});

const rel = (mbid: string, name: string, over: Partial<MbRelation> = {}): MbRelation => ({
  linkTypeId: LINK.composer,
  targetType: "artist",
  mbid,
  name,
  sortName: name,
  credit: "",
  attributes: [],
  attributeIds: [],
  ...over,
});

const work = (relations: MbRelation[]): MbWork => ({
  mbid: "ae1bbf44-dc1f-470c-875e-54d047f6b9f5",
  title: "Perfect World",
  type: "Song",
  languages: [],
  iswcs: [],
  attributes: [],
  relations,
});

const cached = (mbid: string | null, name = "X"): CachedMatch => ({ mbid, name, used: 1 });

const choose = (over: Partial<Parameters<typeof chooseMatch>[0]>) =>
  chooseMatch({ type: "artist", linkType: LINK.composer, target: "ROCKY CHACK", work: null, cached: null, hits: [], recent: new Set(), ...over });

describe("isExact", () => {
  it("matches the name, the sort name, or an alias, ignoring case", () => {
    expect(isExact(hit(A, "rocky chack"), "ROCKY CHACK")).toBe(true);
    expect(isExact(hit(A, "X", { sortName: "ROCKY CHACK" }), "ROCKY CHACK")).toBe(true);
    expect(isExact(hit(A, "X", { aliases: ["ROCKY CHACK"] }), "ROCKY CHACK")).toBe(true);
  });

  it("ignores the spaces of a CJK name and folds full-width letters", () => {
    expect(isExact(hit(A, "米津 玄師"), "米津玄師")).toBe(true);
    expect(isExact(hit(A, "ROCKY CHACK"), "ＲＯＣＫＹ ＣＨＡＣＫ")).toBe(true);
  });

  it("does not match another name", () => {
    expect(isExact(hit(A, "ROCKY CHACK II"), "ROCKY CHACK")).toBe(false);
  });
});

describe("chooseMatch", () => {
  it("prefers the work's own target to a cached MBID that differs", () => {
    const p = choose({ work: work([rel(A, "ROCKY CHACK", { linkTypeId: LINK.arranger })]), cached: cached(B) });
    expect(p).toEqual({ mbid: A, name: "ROCKY CHACK", source: "work" });
  });

  it("matches the work's target by its credited name", () => {
    expect(choose({ work: work([rel(A, "Rocky", { credit: "ROCKY CHACK" })]) }).source).toBe("work");
  });

  it("skips the work rule when several MBIDs match or the type differs", () => {
    expect(choose({ work: work([rel(A, "ROCKY CHACK", { linkTypeId: LINK.lyricist }), rel(B, "ROCKY CHACK", { linkTypeId: LINK.arranger })]) }).source).toBe("none");
    expect(choose({ work: work([rel(A, "ROCKY CHACK", { targetType: "label" })]) }).source).toBe("none");
  });

  it("uses a cached name only choice", () => {
    expect(choose({ cached: cached(null), hits: [hit(A, "ROCKY CHACK")] })).toEqual({ mbid: null, name: "X", source: "cache" });
  });

  it("uses a cached MBID", () => {
    expect(choose({ cached: cached(B, "Other") })).toEqual({ mbid: B, name: "Other", source: "cache" });
  });

  it("selects a single exact hit", () => {
    const p = choose({ hits: [hit(A, "ROCKY CHACK"), hit(B, "ROCKY CHACK BAND")] });
    expect(p).toEqual({ mbid: A, name: "ROCKY CHACK", source: "exact" });
  });

  it("breaks a tie between exact hits with the recent list", () => {
    const hits = [hit(A, "ROCKY CHACK"), hit(B, "ROCKY CHACK")];
    expect(choose({ hits, recent: new Set([B]) })).toEqual({ mbid: B, name: "ROCKY CHACK", source: "recent" });
    expect(choose({ hits, recent: new Set([A, B]) }).source).toBe("none");
    expect(choose({ hits }).source).toBe("none");
    expect(choose({ hits, recent: new Set([C]) }).source).toBe("none");
  });

  it("gives name only while the lookup runs", () => {
    expect(choose({ hits: null })).toEqual({ mbid: null, name: "ROCKY CHACK", source: "none" });
  });
});

describe("applyPicks", () => {
  const seed = (linkType: string, target: string): SeedRel => ({
    linkType,
    targetType: "artist",
    target,
    mbid: null,
    attributes: [],
    label: "x",
    from: [],
  });

  it("sets the MBID of every seed with a pick", () => {
    const seeds = [seed(LINK.lyricist, "ROCKY CHACK"), seed(LINK.composer, "ROCKY CHACK"), seed(LINK.composer, "other")];
    const exact: Pick = { mbid: A, name: "ROCKY CHACK", source: "exact" };
    const picks = new Map<string, Pick>([[pickKey(seeds[0]), exact], [pickKey(seeds[1]), exact]]);
    const out = applyPicks(seeds, picks);
    expect(out.map((s) => s.mbid)).toEqual([A, A, null]);
    expect(seeds[0].mbid).toBeNull();
  });
});

describe("applyPicks duplicates", () => {
  it("merges seeds that resolve to the same type, MBID, and attributes", () => {
    const mk = (target: string, name: string): SeedRel => ({
      linkType: LINK.lyricist,
      targetType: "artist",
      target,
      mbid: null,
      attributes: [],
      label: "lyricist",
      from: [{ source: "JASRAC", name, role: "作詞", trust: null, society: null, note: null }],
    });
    const exact: Pick = { mbid: A, name: "米津玄師", source: "exact" };
    const composer = { ...mk("YONEZU KENSHI", "x"), linkType: LINK.composer };
    const picks = new Map<string, Pick>(
      [mk("米津玄師", ""), mk("YONEZU KENSHI", ""), composer].map((s) => [pickKey(s), exact] as [string, Pick]),
    );
    const out = applyPicks([mk("米津玄師", "米津　玄師"), mk("YONEZU KENSHI", "YONEZU KENSHI")], picks);
    expect(out.length).toBe(1);
    expect(out[0].from.map((c) => c.name)).toEqual(["米津　玄師", "YONEZU KENSHI"]);
    expect(applyPicks([mk("米津玄師", "a"), composer], picks).length).toBe(2);
  });
});

describe("chooseMatch by relationship", () => {
  it("prefers the work's target with the same link type", () => {
    const w = work([rel(A, "ROCKY CHACK", { linkTypeId: LINK.composer }), rel(B, "ROCKY CHACK", { linkTypeId: LINK.lyricist })]);
    expect(choose({ work: w, linkType: LINK.lyricist })).toEqual({ mbid: B, name: "ROCKY CHACK", source: "work" });
    expect(choose({ work: w, linkType: LINK.composer })).toEqual({ mbid: A, name: "ROCKY CHACK", source: "work" });
  });

  it("marks a conflict when the work links several entities with the same link type and name", () => {
    const w = work([rel(A, "ROCKY CHACK"), rel(B, "ROCKY CHACK")]);
    expect(choose({ work: w, linkType: LINK.composer, cached: cached(A) })).toEqual({ mbid: null, name: "ROCKY CHACK", source: "conflict" });
  });

  it("falls back to one entity in any link type", () => {
    const w = work([rel(A, "ROCKY CHACK", { linkTypeId: LINK.arranger })]);
    expect(choose({ work: w, linkType: LINK.lyricist }).mbid).toBe(A);
  });
});

describe("pickKey", () => {
  it("tells relationships apart by link type and attributes", () => {
    const s: SeedRel = { linkType: LINK.lyricist, targetType: "artist", target: "X", mbid: null, attributes: [], label: "", from: [] };
    expect(pickKey(s)).not.toBe(pickKey({ ...s, linkType: LINK.composer }));
    expect(pickKey(s)).not.toBe(pickKey({ ...s, attributes: ["a"] }));
    expect(pickKey({ ...s, attributes: ["b", "a"] })).toBe(pickKey({ ...s, attributes: ["a", "b"] }));
  });
});
