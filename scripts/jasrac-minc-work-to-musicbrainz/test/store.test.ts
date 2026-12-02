import { cleanup, clearAll, createMatchStore, inMemoryStore, matchKey, parseRecent, syncRecent } from "../src/store";
import { memoryStore } from "./helpers";

const DAY = 24 * 3600 * 1000;
const YEAR = 365 * DAY;
const A = "72b58017-692f-46ed-96de-13c9f7f5b766";
const B = "e7c8d5ae-2d21-4544-9c80-835a977e9c41";

/** A key of the recent list, n-th newest. */
const mbid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

describe("matchKey", () => {
  it("joins the type and the target", () => {
    expect(matchKey("artist", "米津玄師")).toBe("artist:米津玄師");
  });
});

describe("createMatchStore", () => {
  it("put then get gives the entry with the time of now", () => {
    const m = createMatchStore(memoryStore(), () => 1000);
    m.put("artist:x", A.toUpperCase(), "X");
    expect(m.get("artist:x")).toEqual({ mbid: A, name: "X", used: 1000 });
    m.put("artist:y", null, "Y");
    expect(m.get("artist:y")).toEqual({ mbid: null, name: "Y", used: 1000 });
    expect(m.get("artist:z")).toBeNull();
  });

  it("touch updates used and keeps the MBID", () => {
    let now = 1000;
    const m = createMatchStore(memoryStore(), () => now);
    m.put("artist:x", A, "X");
    now = 5000;
    m.touch("artist:x");
    expect(m.get("artist:x")).toEqual({ mbid: A, name: "X", used: 5000 });
    m.touch("artist:none");
    expect(m.get("artist:none")).toBeNull();
  });

  it("put re-reads storage, so another tab's entry written in between survives", () => {
    const s = memoryStore();
    const m = createMatchStore(s, () => 1);
    m.put("artist:x", A, "X");
    const other = createMatchStore(s, () => 2);
    other.put("artist:y", B, "Y");
    m.put("artist:z", null, "Z");
    expect(Object.keys(s.data.matchCache as object).sort()).toEqual(["artist:x", "artist:y", "artist:z"]);
  });

  it("junk under a key reads as empty", () => {
    for (const junk of ["x", [], null, 3]) {
      const m = createMatchStore(memoryStore({ matchCache: junk, recentEntities: junk }), () => 1);
      expect(m.get("artist:x")).toBeNull();
      expect(m.recent("artist").size).toBe(0);
      m.put("artist:x", A, "X");
      expect(m.get("artist:x")?.mbid).toBe(A);
    }
  });

  it("skips a malformed entry", () => {
    const m = createMatchStore(memoryStore({ matchCache: { "artist:x": "junk", "artist:y": { mbid: 5, used: "a" } } }), () => 1);
    expect(m.get("artist:x")).toBeNull();
    expect(m.get("artist:y")).toBeNull();
  });

  it("recent gives the stored MBIDs of a type", () => {
    const s = memoryStore();
    syncRecent(s, JSON.stringify({ artist: [A], label: [B] }), 10);
    const m = createMatchStore(s, () => 10);
    expect([...m.recent("artist")]).toEqual([A]);
    expect([...m.recent("label")]).toEqual([B]);
  });
});

describe("parseRecent", () => {
  it("keeps only MBIDs, lower-cased, in order", () => {
    const raw = `{"artist":["${A.toUpperCase()}",{"gid":"${B}"},{"id":42},"123",{"id":"${B}"}],"label":[]}`;
    expect(parseRecent(raw)).toEqual({ artist: [A, B], label: [] });
  });

  it("gives empty lists for a missing or broken value", () => {
    for (const raw of [null, "{", "[]", "null", '{"artist":"x"}']) {
      expect(parseRecent(raw)).toEqual({ artist: [], label: [] });
    }
  });
});

describe("syncRecent", () => {
  it("keeps the newest first and at most 100 per type", () => {
    const s = memoryStore();
    syncRecent(s, JSON.stringify({ artist: [A, B] }), 1000);
    expect(s.data.recentEntities).toEqual({ artist: { [A]: 1000, [B]: 999 }, label: {} });
    syncRecent(s, JSON.stringify({ artist: [B] }), 2000);
    expect((s.data.recentEntities as { artist: Record<string, number> }).artist).toEqual({ [A]: 1000, [B]: 2000 });
    const many = Array.from({ length: 101 }, (_, i) => mbid(i));
    syncRecent(s, JSON.stringify({ artist: many }), 3000);
    const kept = Object.keys((s.data.recentEntities as { artist: Record<string, number> }).artist);
    expect(kept.length).toBe(100);
    expect(kept).not.toContain(A);
    expect(kept).toContain(mbid(0));
    expect(kept).toContain(mbid(99));
    expect(kept).not.toContain(mbid(100));
  });

  it("does nothing for a broken value", () => {
    const s = memoryStore();
    syncRecent(s, "{", 1);
    expect(s.data.recentEntities).toBeUndefined();
  });
});

describe("cleanup", () => {
  it("drops entries unused for 365 days and recent MBIDs unseen for 365 days", () => {
    const now = 10 * YEAR;
    const s = memoryStore({
      matchCache: {
        "artist:old": { mbid: A, name: "old", used: now - YEAR },
        "artist:young": { mbid: B, name: "young", used: now - YEAR + DAY },
      },
      recentEntities: { artist: { [A]: now - YEAR, [B]: now - YEAR + DAY }, label: {} },
    });
    expect(cleanup(s, now)).toBe(true);
    expect(Object.keys(s.data.matchCache as object)).toEqual(["artist:young"]);
    expect(s.data.recentEntities).toEqual({ artist: { [B]: now - YEAR + DAY }, label: {} });
    expect(s.data.lastCleanup).toBe(now);
  });

  it("runs at most once a day", () => {
    const now = 10 * YEAR;
    const s = memoryStore({ lastCleanup: now - DAY + 1 });
    s.data.matchCache = { "artist:old": { mbid: A, name: "old", used: 0 } };
    expect(cleanup(s, now)).toBe(false);
    expect(Object.keys(s.data.matchCache as object)).toEqual(["artist:old"]);
    expect(cleanup(s, now + 1)).toBe(true);
    expect(s.data.matchCache).toEqual({});
  });
});

describe("clearAll", () => {
  it("empties the cache and the recent list", () => {
    const s = memoryStore();
    createMatchStore(s, () => 1).put("artist:x", A, "X");
    syncRecent(s, JSON.stringify({ artist: [A] }), 1);
    clearAll(s);
    const m = createMatchStore(s, () => 1);
    expect(m.get("artist:x")).toBeNull();
    expect(m.recent("artist").size).toBe(0);
  });
});

describe("inMemoryStore", () => {
  it("keeps values for the life of the page", () => {
    const m = createMatchStore(inMemoryStore(), () => 1);
    m.put("artist:x", A, "X");
    expect(m.get("artist:x")?.mbid).toBe(A);
  });
});

describe("syncRecent after a clear", () => {
  it("copies only entries that are new or used again since the last copy", () => {
    const s = memoryStore();
    syncRecent(s, JSON.stringify({ artist: [A] }), 1);
    clearAll(s);
    syncRecent(s, JSON.stringify({ artist: [A] }), 2);
    const m = createMatchStore(s, () => 2);
    expect(m.recent("artist").size).toBe(0);
    syncRecent(s, JSON.stringify({ artist: [B, A] }), 3);
    expect([...m.recent("artist")]).toEqual([B]);
    syncRecent(s, JSON.stringify({ artist: [A, B] }), 4);
    expect([...m.recent("artist")].sort()).toEqual([A, B].sort());
  });

  it("writes nothing when the list did not change", () => {
    const s = memoryStore();
    syncRecent(s, JSON.stringify({ artist: [A] }), 1);
    const set = vi.spyOn(s, "set");
    syncRecent(s, JSON.stringify({ artist: [A] }), 2);
    expect(set).not.toHaveBeenCalled();
  });
});
