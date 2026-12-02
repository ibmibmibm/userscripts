import { toMbWork, toWorkHit } from "../src/musicbrainz";
import { parseJwid } from "../src/parser";
import { createMatchStore } from "../src/store";
import type { Credit, EntityHit, MbWork, WorkHit } from "../src/types";
import { enhancePage, MARKER, type UiDeps } from "../src/ui";
import { LINK } from "../src/mapping";
import { jwidDocument, mbJson, memoryStore } from "./helpers";

const A = "72b58017-692f-46ed-96de-13c9f7f5b766";
const B = "e7c8d5ae-2d21-4544-9c80-835a977e9c41";
const YONEZU = "09d4a85c-4916-4b4e-bc96-c4cfcf371046";

const lemonHit = (): WorkHit => toWorkHit((mbJson("mb-work-search-iswc") as { works: unknown[] }).works[0]);
const lemonWork = (): MbWork => toMbWork(mbJson("mb-work-lookup"));
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};
const q = <T extends Element>(root: ParentNode, cls: string) => root.querySelector<T>(`.${MARKER}-${cls}`)!;

const credit = (name: string, role: string): Credit => ({ source: "JASRAC", name, role, trust: null, society: null, note: null });
const hit = (mbid: string, name: string): EntityHit => ({ mbid, name, sortName: name, aliases: [], disambiguation: null, type: "Person", area: null });

function setup(credits: Credit[], over: Partial<UiDeps> = {}, dispose?: AbortSignal) {
  const doc = jwidDocument("jwid-70342415");
  const info = parseJwid(doc)!;
  info.credits = credits;
  const matches = over.matches ?? createMatchStore(memoryStore(), () => 1);
  const opened: string[] = [];
  const d: UiDeps = {
    version: "1.0.0",
    searchByIswc: async () => [],
    searchByTitle: async () => [],
    lookupWork: async () => lemonWork(),
    searchEntities: async () => [],
    open: (url) => {
      opened.push(url);
      return {} as Window;
    },
    ...over,
    matches,
  };
  const panel = enhancePage(doc, info, d, dispose);
  return { doc, info, panel, el: panel.element, matches, opened };
}

const selects = (root: Element) => Array.from(root.querySelectorAll<HTMLSelectElement>(`.${MARKER}-pick`));
const choose = (doc: Document, s: HTMLSelectElement, value: string) => {
  s.value = value;
  s.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("change"));
};
const targets = (url: string) => {
  const p = new URL(url).searchParams;
  return Array.from(p.keys())
    .filter((k) => /^rels\.\d+\.target$/.test(k))
    .map((k) => p.get(k));
};

describe("MusicBrainz column", () => {
  it("adds a MusicBrainz column header", () => {
    const { el } = setup([credit("ROCKY CHACK", "作曲")]);
    expect(Array.from(q(el, "rels").querySelectorAll("th")).map((th) => th.textContent)).toEqual(["Relationship", "Target", "From", "MusicBrainz"]);
  });

  it("looks up each distinct credit once", async () => {
    const calls: string[] = [];
    const { el } = setup([credit("ROCKY CHACK", "作詞"), credit("ROCKY CHACK", "作曲")], {
      searchEntities: async (type, name) => {
        calls.push(`${type}:${name}`);
        return [hit(A, "ROCKY CHACK")];
      },
    });
    await settle();
    expect(calls).toEqual(["artist:ROCKY CHACK"]);
    expect(selects(el).map((s) => s.value)).toEqual([A, A]);
    expect(el.querySelector<HTMLAnchorElement>(`.${MARKER}-pick-link`)!.href).toBe(`https://musicbrainz.org/artist/${A}`);
  });

  it("selects a single exact match and seeds its MBID", async () => {
    const { el, opened, matches } = setup([credit("ROCKY CHACK", "作曲")], { searchEntities: async () => [hit(A, "ROCKY CHACK"), hit(B, "ROCKY")] });
    await settle();
    q<HTMLButtonElement>(el, "create").click();
    expect(targets(opened[0])).toEqual([A]);
    expect(matches.get("artist:ROCKY CHACK")?.mbid).toBe(A);
  });

  it("leaves an ambiguous name as name only", async () => {
    const { el, opened, matches } = setup([credit("ROCKY CHACK", "作曲")], {
      searchEntities: async () => [hit(A, "ROCKY CHACK"), hit(B, "ROCKY CHACK")],
    });
    await settle();
    expect(selects(el)[0].value).toBe("");
    expect(selects(el)[0].options.length).toBe(3);
    expect(el.querySelector(`.${MARKER}-pick-link`)).toBeNull();
    q<HTMLButtonElement>(el, "create").click();
    expect(targets(opened[0])).toEqual(["ROCKY CHACK"]);
    expect(matches.get("artist:ROCKY CHACK")).toBeNull();
  });

  it("lists recent candidates first and marks them", async () => {
    const matches = createMatchStore(memoryStore({ recentEntities: { artist: { [B]: 5 }, label: {} } }), () => 1);
    const { el } = setup([credit("ROCKY CHACK", "作曲")], { matches, searchEntities: async () => [hit(A, "ROCKY CHACK"), hit(B, "ROCKY CHACK")] });
    await settle();
    const s = selects(el)[0];
    expect(s.options[1].value).toBe(B);
    expect(s.options[1].textContent).toContain("recent");
    expect(s.options[2].textContent).toContain("exact");
    expect(s.value).toBe(B);
  });

  it("a select change updates both rows, the cache, and the diff", async () => {
    const { doc, el, matches } = setup([credit("誰か", "作詞"), credit("誰か", "作曲")], {
      searchByIswc: async () => [lemonHit()],
      searchEntities: async () => [hit(A, "Someone"), hit(YONEZU, "米津玄師")],
    });
    await settle();
    q<HTMLButtonElement>(el, "search-iswc").click();
    await settle();
    expect(q(el, "diff").textContent).toContain("composer: 誰か");
    choose(doc, selects(el)[0], YONEZU);
    expect(selects(el).map((s) => s.value)).toEqual([YONEZU, YONEZU]);
    expect(matches.get("artist:誰か")).toEqual({ mbid: YONEZU, name: "米津玄師", used: 1 });
    expect(q(el, "diff").textContent).not.toContain("誰か");
  });

  it("the work's own artist wins over the cache on Update", async () => {
    const matches = createMatchStore(memoryStore(), () => 1);
    matches.put("artist:米津玄師", A, "other");
    const { el } = setup([credit("米津　玄師", "作曲")], { matches, searchByIswc: async () => [lemonHit()] });
    await settle();
    expect(selects(el)[0].value).toBe(A);
    q<HTMLButtonElement>(el, "search-iswc").click();
    await settle();
    expect(selects(el)[0].value).toBe(YONEZU);
  });

  it("keeps picks and does not search again when the page updates the credits", async () => {
    const calls: string[] = [];
    const { doc, info, panel, el } = setup([credit("ROCKY CHACK", "作詞")], {
      searchEntities: async (_type, name) => {
        calls.push(name);
        return [hit(A, "Someone"), hit(B, "Other")];
      },
    });
    await settle();
    choose(doc, selects(el)[0], B);
    panel.update({ ...info, credits: [credit("ROCKY CHACK", "作詞"), credit("誰か", "作曲")] });
    await settle();
    expect(calls).toEqual(["ROCKY CHACK", "誰か"]);
    expect(selects(el)[0].value).toBe(B);
  });

  it("shows lookup failed with Retry, and Retry searches again", async () => {
    let n = 0;
    const { el } = setup([credit("ROCKY CHACK", "作曲")], {
      searchEntities: async () => {
        if (n++ === 0) throw new Error("MusicBrainz responded with HTTP 500");
        return [hit(A, "ROCKY CHACK")];
      },
    });
    await settle();
    expect(q(el, "pick-status").textContent).toContain("lookup failed");
    q<HTMLButtonElement>(el, "pick-retry").click();
    await settle();
    expect(n).toBe(2);
    expect(selects(el)[0].value).toBe(A);
    expect(el.querySelector(`.${MARKER}-pick-retry`)).toBeNull();
  });

  it("a disposed panel aborts its lookups and shows no error", async () => {
    const signals: AbortSignal[] = [];
    const dispose = new AbortController();
    const { el } = setup(
      [credit("ROCKY CHACK", "作曲")],
      {
        searchEntities: (_type, _name, signal) =>
          new Promise<EntityHit[]>((_resolve, reject) => {
            signals.push(signal!);
            signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
          }),
      },
      dispose.signal,
    );
    await settle();
    dispose.abort();
    await settle();
    expect(signals[0].aborted).toBe(true);
    expect(q(el, "pick-status").textContent).toContain("looking up");
  });
});

describe("MusicBrainz column at click time", () => {
  it("opens nothing and shows the new pick when the cache changed in another tab", async () => {
    const store = memoryStore();
    const matches = createMatchStore(store, () => 1);
    matches.put("artist:ROCKY CHACK", A, "ROCKY CHACK");
    const { el, opened } = setup([credit("ROCKY CHACK", "作曲")], { matches });
    await settle();
    expect(selects(el)[0].value).toBe(A);
    createMatchStore(store, () => 2).put("artist:ROCKY CHACK", B, "Other");
    q<HTMLButtonElement>(el, "create").click();
    expect(opened).toEqual([]);
    expect(selects(el)[0].value).toBe(B);
    expect(q(el, "notice").textContent).toContain("changed in another tab");
    q<HTMLButtonElement>(el, "create").click();
    expect(targets(opened[0])).toEqual([B]);
  });
});

describe("MusicBrainz column per relationship", () => {
  const C = "f59fdc7d-f8c9-4688-9af6-938afe957460";
  const twoPeople = (): MbWork => {
    const w = lemonWork();
    const base = w.relations.find((r) => r.linkTypeId === LINK.composer)!;
    w.relations = w.relations.filter((r) => r.targetType === "label");
    w.relations.push({ ...base, linkTypeId: LINK.composer, mbid: A, name: "同名", sortName: "同名" });
    w.relations.push({ ...base, linkTypeId: LINK.lyricist, mbid: B, name: "同名", sortName: "同名" });
    return w;
  };

  it("keeps the lyricist when the composer of the same name changes", async () => {
    const { doc, el } = setup([credit("同名", "作詞"), credit("同名", "作曲")], {
      searchByIswc: async () => [lemonHit()],
      lookupWork: async () => twoPeople(),
      searchEntities: async () => [hit(A, "同名"), hit(B, "同名"), hit(C, "同名")],
    });
    await settle();
    q<HTMLButtonElement>(el, "search-iswc").click();
    await settle();
    expect(selects(el).map((s) => s.value)).toEqual([B, A]);
    choose(doc, selects(el)[1], C);
    expect(selects(el).map((s) => s.value)).toEqual([B, C]);
    const willAdd = q(el, "diff").textContent!;
    expect(willAdd).toContain("composer: 同名");
    expect(willAdd).not.toContain("lyricist: 同名");
  });

  it("keeps a cached choice that an Update does not send", async () => {
    const matches = createMatchStore(memoryStore(), () => 1);
    matches.put("artist:同名", C, "cached");
    const { el, opened } = setup([credit("同名", "作曲"), credit("別名", "作詞")], {
      matches,
      searchByIswc: async () => [lemonHit()],
      lookupWork: async () => {
        const w = twoPeople();
        w.relations = w.relations.filter((r) => r.mbid !== B);
        return w;
      },
      searchEntities: async (_t, name) => (name === "別名" ? [hit(C, "別名")] : []),
    });
    await settle();
    q<HTMLButtonElement>(el, "search-iswc").click();
    await settle();
    q<HTMLButtonElement>(el, "update").click();
    expect(opened.length).toBe(1);
    expect(matches.get("artist:同名")?.mbid).toBe(C);
    expect(matches.get("artist:別名")?.mbid).toBe(C);
  });

  it("saves search matches only after the blocked popup's link is used", async () => {
    const matches = createMatchStore(memoryStore(), () => 1);
    const { el } = setup([credit("ROCKY CHACK", "作曲")], { matches, open: () => null, searchEntities: async () => [hit(A, "ROCKY CHACK")] });
    await settle();
    q<HTMLButtonElement>(el, "create").click();
    expect(matches.get("artist:ROCKY CHACK")).toBeNull();
    q(el, "notice").querySelector("a")!.dispatchEvent(new (el.ownerDocument.defaultView as Window & typeof globalThis).Event("click"));
    expect(matches.get("artist:ROCKY CHACK")?.mbid).toBe(A);
  });

  it("shows a name that the work links to several entities and adds nothing for it", async () => {
    const w = twoPeople();
    w.relations = w.relations.map((r) => (r.mbid === B ? { ...r, linkTypeId: LINK.composer } : r));
    const { el } = setup([credit("同名", "作曲")], {
      searchByIswc: async () => [lemonHit()],
      lookupWork: async () => w,
      searchEntities: async () => [hit(A, "同名"), hit(B, "同名")],
    });
    await settle();
    q<HTMLButtonElement>(el, "search-iswc").click();
    await settle();
    expect(selects(el)[0].value).toBe("");
    expect(q(el, "pick-status").textContent).toContain("several");
    expect(q(el, "ambiguous").textContent).toContain("composer: 同名");
    expect(q(el, "diff").querySelector("ul")?.textContent ?? "").not.toContain("同名");
  });

  it("runs the credit searches one after the other", async () => {
    const started: string[] = [];
    const finish: (() => void)[] = [];
    setup([credit("一", "作詞"), credit("二", "作曲")], {
      searchEntities: (_t, name) =>
        new Promise<EntityHit[]>((resolve) => {
          started.push(name);
          finish.push(() => resolve([]));
        }),
    });
    await settle();
    expect(started).toEqual(["一"]);
    finish[0]();
    await settle();
    expect(started).toEqual(["一", "二"]);
  });
});
