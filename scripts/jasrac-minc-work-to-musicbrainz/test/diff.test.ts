import { diffWork, isEmpty } from "../src/diff";
import { ATTR, LINK, mapCredits, workKind } from "../src/mapping";
import { toMbWork } from "../src/musicbrainz";
import type { Credit, MbRelation, MbWork, WorkInfo } from "../src/types";
import { mbJson } from "./helpers";

const lemon = (): MbWork => toMbWork(mbJson("mb-work-lookup"));

const info = (over: Partial<WorkInfo> = {}): WorkInfo => ({
  site: "jwid",
  sourceUrl: "https://www2.jasrac.or.jp/eJwid/main?trxID=F20101&WORKS_CD=72055405&subSessionID=001&subSession=start",
  title: "Ｌｅｍｏｎ",
  jasracCode: "720-5540-5",
  nextoneCode: "N12345678",
  iswc: "T-924.390.287-6",
  titles: [],
  artists: [],
  credits: [
    { source: "JASRAC", name: "米津　玄師", role: "作詞", trust: null, society: null, note: null },
    { source: "JASRAC", name: "米津　玄師", role: "作曲", trust: null, society: null, note: null },
    { source: "JASRAC", name: "ホリプロ", role: "出版者", trust: null, society: null, note: null },
    { source: "JASRAC", name: "日音　株式会社", role: "サブ出版", trust: null, society: null, note: null },
  ],
  ...over,
});

describe("diffWork", () => {
  it("adds only what the work lacks", () => {
    const i = info();
    const { rels } = mapCredits(i.credits);
    const d = diffWork(i, rels, workKind(i.credits), lemon());
    expect(d.iswc).toBeNull();
    expect(d.jasracCode).toBeNull();
    expect(d.nextoneCode).toBe("N12345678");
    expect(d.typeId).toBeNull();
    expect(d.iswcIndex).toBe(1);
    expect(d.attributeIndex).toBe(12);
    expect(d.rels.map((r) => [r.label, r.target])).toEqual([["publisher", "ホリプロ"]]);
    expect(isEmpty(d)).toBe(false);
  });

  it("matches existing relations by name or sort name, case-insensitively", () => {
    const i = info({
      credits: [
        { source: "JASRAC", name: "YONEZU, KENSHI", role: "作詞", trust: null, society: null, note: null },
        { source: "JASRAC", name: "horipro", role: "出版者", trust: null, society: null, note: null },
      ],
    });
    const d = diffWork(i, mapCredits(i.credits).rels, "song", lemon());
    expect(d.rels).toEqual([]);
  });

  it("matches an existing relation by the name it is credited as", () => {
    const i = info({
      credits: [
        { source: "JASRAC", name: "ヨネヅ　ケンシ", role: "作詞", trust: null, society: null, note: null },
        { source: "JASRAC", name: "ヨネヅ　ケンシ", role: "作曲", trust: null, society: null, note: null },
      ],
    });
    const mb = lemon();
    const relations = mb.relations.map((r) => (r.linkTypeId === LINK.lyricist ? { ...r, credit: "ヨネヅ ケンシ" } : r));
    const d = diffWork(i, mapCredits(i.credits).rels, "song", { ...mb, relations });
    expect(d.rels.map((r) => [r.label, r.target])).toEqual([["composer", "ヨネヅケンシ"]]);
  });

  it("reads the names of each existing relation once, however many seeds there are", () => {
    const reads = new Map<number, number>();
    const relations: MbRelation[] = Array.from({ length: 5 }, (_, n) => {
      const r = { linkTypeId: LINK.lyricist, attributes: [], attributeIds: [], name: "", sortName: "", credit: "" } as unknown as MbRelation;
      for (const key of ["name", "sortName"] as const) {
        Object.defineProperty(r, key, {
          get: () => {
            reads.set(n, (reads.get(n) ?? 0) + 1);
            return `作家${n}`;
          },
        });
      }
      return r;
    });
    const credits: Credit[] = Array.from({ length: 8 }, (_, n) => ({
      source: "JASRAC",
      name: `作家${n}`,
      role: "作詞",
      trust: null,
      society: null,
      note: null,
    }));
    const i = info({ credits });
    const d = diffWork(i, mapCredits(i.credits).rels, "song", { ...lemon(), relations });
    expect(d.rels.map((r) => r.target)).toEqual(["作家5", "作家6", "作家7"]);
    expect([...reads.values()].every((n) => n <= 2)).toBe(true);
  });

  it("keeps a relation of another link type to the same name", () => {
    const i = info({ credits: [{ source: "JASRAC", name: "米津　玄師", role: "編曲", trust: null, society: null, note: null }] });
    const d = diffWork(i, mapCredits(i.credits).rels, "unknown", lemon());
    expect(d.rels.map((r) => r.linkType)).toEqual([LINK.arranger]);
  });

  it("adds ISWC, JASRAC code, and type to a bare work, but never a language", () => {
    const bare: MbWork = { mbid: "x", title: "X", type: null, languages: [], iswcs: [], attributes: [], relations: [] };
    const i = info();
    const song = diffWork(i, [], "song", bare);
    expect(song.iswc).toBe("T-924.390.287-6");
    expect(song.jasracCode).toBe("720-5540-5");
    expect(song.typeId).toBe(17);
    expect(song.iswcIndex).toBe(0);
    expect(song.attributeIndex).toBe(0);
    const unknown = diffWork(i, [], "unknown", bare);
    expect(unknown.typeId).toBeNull();
    expect("languageId" in unknown).toBe(false);
  });

  it("does not set type when the work has one", () => {
    const d = diffWork(info(), [], "song", lemon());
    expect(d.typeId).toBeNull();
  });

  it("is empty when nothing is missing", () => {
    const i = info({ nextoneCode: null, credits: [] });
    const d = diffWork(i, [], "song", lemon());
    expect(isEmpty(d)).toBe(true);
  });

  describe("relationship attributes", () => {
    const credit = (role: string, name: string): Credit => ({ source: "JASRAC", name, role, trust: null, society: null, note: null });
    const rel = (linkTypeId: string, name: string, attributes: string[] = [], attributeIds: string[] = []): MbRelation => ({
      linkTypeId,
      targetType: linkTypeId === LINK.publishing ? "label" : "artist",
      mbid: "",
      name,
      sortName: name,
      credit: "",
      attributes,
      attributeIds,
    });
    const work = (...relations: MbRelation[]): MbWork => ({ ...lemon(), relations });
    const diffOf = (credits: Credit[], mb: MbWork) => {
      const i = info({ credits });
      return diffWork(i, mapCredits(i.credits).rels, "song", mb);
    };

    it("treats an additional lyricist as a mismatch against a plain lyricist", () => {
      const d = diffOf([credit("補詞", "作家")], work(rel(LINK.lyricist, "作家")));
      expect(d.rels).toEqual([]);
      expect(d.mismatches.map((m) => [m.seed.label, m.seed.target])).toEqual([["additional lyricist", "作家"]]);
      expect(d.mismatches[0].existing[0].attributes).toEqual([]);
    });

    it("treats a plain lyricist as a mismatch against an additional lyricist", () => {
      const d = diffOf([credit("作詞", "作家")], work(rel(LINK.lyricist, "作家", ["additional"])));
      expect(d.rels).toEqual([]);
      expect(d.mismatches.map((m) => m.seed.label)).toEqual(["lyricist"]);
    });

    it("treats a plain composer as a mismatch against an additional composer", () => {
      const d = diffOf([credit("作曲", "作家")], work(rel(LINK.composer, "作家", [], [ATTR.additional])));
      expect(d.mismatches.map((m) => m.seed.label)).toEqual(["composer"]);
    });

    it("treats a sub-publisher as a mismatch against a plain publisher", () => {
      const d = diffOf([credit("サブ出版", "日音")], work(rel(LINK.publishing, "日音")));
      expect(d.rels).toEqual([]);
      expect(d.mismatches.map((m) => [m.seed.label, m.seed.target])).toEqual([["sub-publisher", "日音"]]);
    });

    it("treats a plain publisher as a mismatch against a sub-publisher", () => {
      const d = diffOf([credit("出版者", "日音")], work(rel(LINK.publishing, "日音", ["sub"])));
      expect(d.rels).toEqual([]);
      expect(d.mismatches.map((m) => m.seed.label)).toEqual(["publisher"]);
    });

    it("matches attributes given by name or by id, and ignores other attributes", () => {
      const byName = diffOf([credit("補詞", "作家"), credit("サブ出版", "日音")], work(rel(LINK.lyricist, "作家", ["additional"]), rel(LINK.publishing, "日音", ["sub"])));
      expect(byName.rels).toEqual([]);
      expect(byName.mismatches).toEqual([]);
      const byId = diffOf(
        [credit("補詞", "作家"), credit("サブ出版", "日音")],
        work(rel(LINK.lyricist, "作家", [], [ATTR.additional]), rel(LINK.publishing, "日音", [], [ATTR.sub])),
      );
      expect(byId.mismatches).toEqual([]);
      const other = diffOf([credit("作詞", "作家")], work(rel(LINK.lyricist, "作家", ["translated"])));
      expect(other.mismatches).toEqual([]);
      expect(other.rels).toEqual([]);
    });

    it("counts a seed as present when one of several same-name relations has its attributes", () => {
      const d = diffOf([credit("作詞", "作家"), credit("補詞", "作家")], work(rel(LINK.lyricist, "作家")));
      expect(d.rels).toEqual([]);
      expect(d.mismatches.map((m) => m.seed.label)).toEqual(["additional lyricist"]);
    });

    it("keeps a mismatch out of the relationships to add and out of isEmpty", () => {
      const i = info({ nextoneCode: null, credits: [credit("補詞", "米津　玄師")] });
      const d = diffWork(i, mapCredits(i.credits).rels, "song", lemon());
      expect(d.mismatches.length).toBe(1);
      expect(isEmpty(d)).toBe(true);
    });
  });
});

describe("diffWork by MBID", () => {
  it("matches by MBID when the seed has one", () => {
    const i = info({
      credits: [{ source: "JASRAC", name: "ほかの名前", role: "作詞", trust: null, society: null, note: null }],
    });
    const lyricist = lemon().relations.find((r) => r.linkTypeId === LINK.lyricist)!;
    const seeds = mapCredits(i.credits).rels.map((r) => ({ ...r, mbid: lyricist.mbid }));
    expect(diffWork(i, seeds, "song", lemon()).rels).toEqual([]);
  });

  it("does not match a same-name relation with another MBID", () => {
    const i = info({
      credits: [{ source: "JASRAC", name: "米津　玄師", role: "作詞", trust: null, society: null, note: null }],
    });
    const seeds = mapCredits(i.credits).rels.map((r) => ({ ...r, mbid: "00000000-0000-0000-0000-000000000001" }));
    expect(diffWork(i, seeds, "song", lemon()).rels.map((r) => r.target)).toEqual(["米津玄師"]);
  });
});

describe("diffWork with several entities under one name", () => {
  it("lists the seed as ambiguous and adds nothing for it", () => {
    const i = info({ nextoneCode: null, credits: [{ source: "JASRAC", name: "米津　玄師", role: "作曲", trust: null, society: null, note: null }] });
    const mb = lemon();
    const composer = mb.relations.find((r) => r.linkTypeId === LINK.composer)!;
    mb.relations.push({ ...composer, mbid: "00000000-0000-0000-0000-000000000002" });
    const d = diffWork(i, mapCredits(i.credits).rels, "song", mb);
    expect(d.rels).toEqual([]);
    expect(d.ambiguous.map((a) => a.seed.target)).toEqual(["米津玄師"]);
    expect(d.ambiguous[0].existing.length).toBe(2);
    expect(isEmpty(d)).toBe(true);
  });

  it("does not list a seed with a chosen MBID as ambiguous", () => {
    const i = info({ nextoneCode: null, credits: [{ source: "JASRAC", name: "米津　玄師", role: "作曲", trust: null, society: null, note: null }] });
    const mb = lemon();
    const composer = mb.relations.find((r) => r.linkTypeId === LINK.composer)!;
    mb.relations.push({ ...composer, mbid: "00000000-0000-0000-0000-000000000002" });
    const seeds = mapCredits(i.credits).rels.map((r) => ({ ...r, mbid: composer.mbid }));
    expect(diffWork(i, seeds, "song", mb).ambiguous).toEqual([]);
  });
});
