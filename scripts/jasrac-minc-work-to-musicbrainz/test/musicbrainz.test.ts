import { createRequestQueue, MB_REQUEST_GAP_MS, type RequestQueue } from "../../../lib/musicbrainz-queue";
import {
  iswcQuery,
  lookupWork,
  MbNotFound,
  parseWorkRef,
  searchByIswc,
  searchEntities,
  searchByTitle,
  titleQuery,
  toMbWork,
  toWorkHit,
} from "../src/musicbrainz";
import { LINK } from "../src/mapping";
import { mbJson } from "./helpers";

const LEMON = "d69ecd96-bb2c-461f-9762-29102d2b50a1";

function fakeFetch(responses: { status: number; body?: unknown }[]) {
  const calls: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    const r = responses.shift() ?? { status: 500 };
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.body,
    } as Response;
  }) as typeof fetch;
  return { fetchFn, calls };
}

const noSleep = async () => {};
const noWait: RequestQueue = (task) => task();

describe("queries", () => {
  it("quotes the formatted ISWC", () => {
    expect(iswcQuery("T-924.390.287-6")).toBe('iswc:"T-924.390.287-6"');
  });
  it("quotes and escapes the title", () => {
    expect(titleQuery('Say "Hi"')).toBe('work:"Say \\"Hi\\""');
  });
});

describe("toWorkHit", () => {
  it("reads the search fixture", () => {
    const hit = toWorkHit((mbJson("mb-work-search-iswc") as { works: unknown[] }).works[0]);
    expect(hit.mbid).toBe(LEMON);
    expect(hit.title).toBe("Lemon");
    expect(hit.type).toBe("Song");
    expect(hit.iswcs).toEqual(["T-924.390.287-6"]);
    expect(hit.writers).toContain("米津玄師 (composer)");
    expect(hit.writers).toContain("米津玄師 (lyricist)");
  });

  it("skips null and other non-object relations and non-string ISWCs", () => {
    const hit = toWorkHit({ id: "x", title: "T", relations: [null, "r", { type: "composer", artist: { name: "A" } }], iswcs: [null, "T-1", 2] });
    expect(hit.writers).toBe("A (composer)");
    expect(hit.iswcs).toEqual(["T-1"]);
  });
});

describe("toMbWork", () => {
  it("reads the lookup fixture", () => {
    const w = toMbWork(mbJson("mb-work-lookup"));
    expect(w.mbid).toBe(LEMON);
    expect(w.title).toBe("Lemon");
    expect(w.type).toBe("Song");
    expect(w.languages).toEqual(["jpn"]);
    expect(w.iswcs).toEqual(["T-924.390.287-6"]);
    expect(w.attributes).toContainEqual({ type: "JASRAC ID", value: "720-5540-5" });
    expect(w.attributes.length).toBe(12);
    const lyr = w.relations.find((r) => r.linkTypeId === LINK.lyricist)!;
    expect(lyr).toEqual({ linkTypeId: LINK.lyricist, targetType: "artist", mbid: "09d4a85c-4916-4b4e-bc96-c4cfcf371046", name: "米津玄師", sortName: "Yonezu, Kenshi", credit: "", attributes: [], attributeIds: [] });
    expect(w.relations.filter((r) => r.linkTypeId === LINK.publishing).map((r) => r.name)).toEqual(["HORIPRO", "リイシューレコーズ", "日音"]);
  });

  it("reads relationship attribute names and ids", () => {
    const w = toMbWork({
      relations: [
        {
          "type-id": LINK.lyricist,
          attributes: ["additional"],
          "attribute-ids": { additional: "0a5341f8-3b1d-4f99-a0c6-26b7f4e42c7f" },
          artist: { name: "A", "sort-name": "A" },
        },
      ],
    });
    expect(w.relations[0].attributes).toEqual(["additional"]);
    expect(w.relations[0].attributeIds).toEqual(["0a5341f8-3b1d-4f99-a0c6-26b7f4e42c7f"]);
  });

  it("reads the credited name of a relationship", () => {
    const w = toMbWork({
      relations: [
        { "type-id": LINK.lyricist, "target-credit": "よねづけんし", artist: { name: "米津玄師", "sort-name": "Yonezu, Kenshi" } },
        { "type-id": LINK.composer, artist: { name: "米津玄師", "sort-name": "Yonezu, Kenshi" } },
      ],
    });
    expect(w.relations.map((r) => r.credit)).toEqual(["よねづけんし", ""]);
  });

  it("skips null members of the work arrays", () => {
    const w = toMbWork({
      id: "x",
      languages: [null, "jpn"],
      iswcs: [null, "T-1"],
      attributes: [null, { type: "JASRAC ID", value: "1" }],
      relations: [
        null,
        {
          "type-id": LINK.lyricist,
          attributes: [null, "additional"],
          "attribute-ids": { additional: "0a5341f8-3b1d-4f99-a0c6-26b7f4e42c7f", bad: null },
          artist: { name: "A", "sort-name": "A" },
        },
      ],
    });
    expect(w.languages).toEqual(["jpn"]);
    expect(w.iswcs).toEqual(["T-1"]);
    expect(w.attributes).toEqual([{ type: "JASRAC ID", value: "1" }]);
    expect(w.relations.length).toBe(1);
    expect(w.relations[0].attributes).toEqual(["additional"]);
    expect(w.relations[0].attributeIds).toEqual(["0a5341f8-3b1d-4f99-a0c6-26b7f4e42c7f"]);
  });
});

describe("searchByIswc", () => {
  it("requests the quoted ISWC and keeps only hits carrying it", async () => {
    const body = mbJson("mb-work-search-iswc");
    const { fetchFn, calls } = fakeFetch([{ status: 200, body }]);
    const hits = await searchByIswc("T-924.390.287-6", { fetchFn, sleep: noSleep, queue: noWait });
    expect(calls[0]).toBe('https://musicbrainz.org/ws/2/work/?fmt=json&limit=25&query=iswc%3A%22T-924.390.287-6%22');
    expect(hits.map((h) => h.mbid)).toEqual([LEMON]);
    const none = await searchByIswc("T-000.000.000-0", { fetchFn: fakeFetch([{ status: 200, body }]).fetchFn, sleep: noSleep, queue: noWait });
    expect(none).toEqual([]);
  });

  it("retries twice on 503 with a 2 s wait, then throws", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    const { fetchFn, calls } = fakeFetch([{ status: 503 }, { status: 503 }, { status: 200, body: mbJson("mb-work-search-iswc") }]);
    const hits = await searchByIswc("T-924.390.287-6", { fetchFn, sleep, random: () => 0, queue: noWait });
    expect(hits.length).toBe(1);
    expect(calls.length).toBe(3);
    expect(waits).toEqual([2000, 2000]);
    const bad = fakeFetch([{ status: 503 }, { status: 503 }, { status: 503 }]);
    await expect(searchByIswc("T-924.390.287-6", { fetchFn: bad.fetchFn, sleep, random: () => 0, queue: noWait })).rejects.toThrow("MusicBrainz responded with HTTP 503");
    expect(bad.calls.length).toBe(3);
  });
});

describe("searchByTitle", () => {
  it("skips a null work in the search result", async () => {
    const { fetchFn } = fakeFetch([{ status: 200, body: { works: [null, { id: LEMON, title: "Lemon" }] } }]);
    const hits = await searchByTitle("Lemon", { fetchFn, sleep: noSleep, queue: noWait });
    expect(hits.map((h) => h.mbid)).toEqual([LEMON]);
  });

  it("requests the quoted title", async () => {
    const { fetchFn, calls } = fakeFetch([{ status: 200, body: mbJson("mb-work-search-title") }]);
    const hits = await searchByTitle("Lemon", { fetchFn, sleep: noSleep, queue: noWait });
    expect(calls[0]).toBe("https://musicbrainz.org/ws/2/work/?fmt=json&limit=25&query=work%3A%22Lemon%22");
    expect(hits[0].title).toBe("Lemon");
  });
});

describe("lookupWork", () => {
  it("requests artist and label relations", async () => {
    const { fetchFn, calls } = fakeFetch([{ status: 200, body: mbJson("mb-work-lookup") }]);
    const w = await lookupWork(LEMON, { fetchFn, sleep: noSleep, queue: noWait });
    expect(calls[0]).toBe(`https://musicbrainz.org/ws/2/work/${LEMON}?fmt=json&inc=artist-rels+label-rels`);
    expect(w.title).toBe("Lemon");
  });
  it("throws MbNotFound on 404 and a message on other errors", async () => {
    await expect(lookupWork(LEMON, { fetchFn: fakeFetch([{ status: 404 }]).fetchFn, sleep: noSleep, queue: noWait })).rejects.toBeInstanceOf(MbNotFound);
    await expect(lookupWork(LEMON, { fetchFn: fakeFetch([{ status: 500 }]).fetchFn, sleep: noSleep, queue: noWait })).rejects.toThrow("MusicBrainz responded with HTTP 500");
  });

  /** lookupWork of LEMON whose HTTP 200 body is `body`. */
  const lookupBody = (body: unknown) => lookupWork(LEMON, { fetchFn: fakeFetch([{ status: 200, body }]).fetchFn, sleep: noSleep, queue: noWait });
  const lemonJson = () => mbJson("mb-work-lookup") as Record<string, unknown>;

  it("rejects a response without a work id or with another id", async () => {
    await expect(lookupBody({})).rejects.toThrow("MusicBrainz returned no work for this MBID");
    await expect(lookupBody(null)).rejects.toThrow("MusicBrainz returned no work for this MBID");
    await expect(lookupBody({ ...lemonJson(), id: undefined })).rejects.toThrow("MusicBrainz returned no work for this MBID");
    await expect(lookupBody({ ...lemonJson(), id: "11111111-1111-4111-8111-111111111111" })).rejects.toThrow(
      "MusicBrainz returned another work (11111111-1111-4111-8111-111111111111)",
    );
  });

  it("rejects a work whose ISWC, attribute, or relation list is missing, not an array, or has a member it cannot read", async () => {
    for (const field of ["attributes", "iswcs", "relations"]) {
      const msg = `MusicBrainz returned an unreadable ${field} list`;
      await expect(lookupBody({ ...lemonJson(), [field]: undefined })).rejects.toThrow(msg);
      await expect(lookupBody({ ...lemonJson(), [field]: {} })).rejects.toThrow(msg);
      await expect(lookupBody({ ...lemonJson(), [field]: [null] })).rejects.toThrow(msg);
    }
    await expect(lookupBody({ ...lemonJson(), attributes: [{ type: "JASRAC ID", value: "1" }, "x"] })).rejects.toThrow(
      "MusicBrainz returned an unreadable attributes list",
    );
    await expect(lookupBody({ ...lemonJson(), iswcs: ["T-924.390.287-6", 1] })).rejects.toThrow("MusicBrainz returned an unreadable iswcs list");
    const relations = lemonJson().relations as unknown[];
    await expect(lookupBody({ ...lemonJson(), relations: [...relations, null] })).rejects.toThrow("MusicBrainz returned an unreadable relations list");
  });

  it("accepts an empty relation list", async () => {
    const w = await lookupBody({ ...lemonJson(), relations: [] });
    expect(w.relations).toEqual([]);
  });

  it("accepts empty ISWC and attribute lists", async () => {
    const w = await lookupBody({ ...lemonJson(), attributes: [], iswcs: [] });
    expect(w.attributes).toEqual([]);
    expect(w.iswcs).toEqual([]);
  });
});

describe("parseWorkRef", () => {
  it("accepts a bare MBID or a work URL", () => {
    expect(parseWorkRef(` ${LEMON} `)).toBe(LEMON);
    expect(parseWorkRef(`https://musicbrainz.org/work/${LEMON}`)).toBe(LEMON);
    expect(parseWorkRef(`https://beta.musicbrainz.org/work/${LEMON}/edit`)).toBe(LEMON);
    expect(parseWorkRef(LEMON.toUpperCase())).toBe(LEMON);
    expect(parseWorkRef(`https://test.musicbrainz.org/work/${LEMON}`)).toBe(LEMON);
    expect(parseWorkRef(`https://www.musicbrainz.org/work/${LEMON.toUpperCase()}?x=1#y`)).toBe(LEMON);
    expect(parseWorkRef(`http://MusicBrainz.org/work/${LEMON}`)).toBe(LEMON);
  });
  it("rejects other text", () => {
    expect(parseWorkRef("")).toBeNull();
    expect(parseWorkRef("Lemon")).toBeNull();
    expect(parseWorkRef(`https://musicbrainz.org/artist/${LEMON}`)).toBeNull();
  });
  it("rejects URLs on other hosts or with the work path elsewhere", () => {
    expect(parseWorkRef(`https://evil.example/musicbrainz.org/work/${LEMON}`)).toBeNull();
    expect(parseWorkRef(`https://notmusicbrainz.org/work/${LEMON}`)).toBeNull();
    expect(parseWorkRef(`https://musicbrainz.org.evil.example/work/${LEMON}`)).toBeNull();
    expect(parseWorkRef(`https://example.com/?u=https://musicbrainz.org/work/${LEMON}`)).toBeNull();
    expect(parseWorkRef(`https://musicbrainz.org/artist/x/work/${LEMON}`)).toBeNull();
    expect(parseWorkRef(`https://musicbrainz.org/work/${LEMON}x`)).toBeNull();
    expect(parseWorkRef(`ftp://musicbrainz.org/work/${LEMON}`)).toBeNull();
    expect(parseWorkRef(`see musicbrainz.org/work/${LEMON}`)).toBeNull();
  });
});

describe("request spacing", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A fetch that records the fake-clock time of each request start. */
  function timedFetch(responses: { status: number; body?: unknown }[]) {
    const starts: number[] = [];
    const fake = fakeFetch(responses);
    const fetchFn = ((input: RequestInfo | URL) => {
      starts.push(Date.now());
      return fake.fetchFn(input);
    }) as typeof fetch;
    return { fetchFn, starts };
  }

  it("spaces successive requests by at least the spacing", async () => {
    const queue = createRequestQueue();
    const body = mbJson("mb-work-search-title");
    const { fetchFn, starts } = timedFetch([{ status: 200, body }, { status: 200, body }, { status: 200, body: mbJson("mb-work-lookup") }]);
    const t0 = Date.now();
    const all = Promise.all([
      searchByTitle("Lemon", { fetchFn, queue }),
      searchByIswc("T-924.390.287-6", { fetchFn, queue }),
      lookupWork(LEMON, { fetchFn, queue }),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toEqual([t0]);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS - 1);
    expect(starts.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(starts.length).toBe(2);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS);
    await all;
    expect(starts).toEqual([t0, t0 + 1000, t0 + 2000]);
  });

  it("spaces a retry even when the retry wait is shorter", async () => {
    const queue = createRequestQueue();
    const { fetchFn, starts } = timedFetch([{ status: 503 }, { status: 200, body: mbJson("mb-work-search-title") }]);
    const t0 = Date.now();
    const p = searchByTitle("Lemon", { fetchFn, sleep: noSleep, queue });
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS);
    await p;
    expect(starts).toEqual([t0, t0 + 1000]);
  });

  it("does not wait when the last request started long enough ago", async () => {
    const queue = createRequestQueue();
    const body = mbJson("mb-work-search-title");
    const { fetchFn, starts } = timedFetch([{ status: 200, body }, { status: 200, body }]);
    const t0 = Date.now();
    await searchByTitle("Lemon", { fetchFn, queue });
    await vi.advanceTimersByTimeAsync(5000);
    await searchByTitle("Lemon", { fetchFn, queue });
    expect(starts).toEqual([t0, t0 + 5000]);
  });

  it("ignores a change of the system clock", async () => {
    const queue = createRequestQueue();
    const body = mbJson("mb-work-search-title");
    const { fetchFn, starts } = timedFetch([{ status: 200, body }, { status: 200, body }]);
    await searchByTitle("Lemon", { fetchFn, queue });
    vi.setSystemTime(Date.now() - 60_000);
    const t1 = Date.now();
    const p = searchByTitle("Lemon", { fetchFn, queue });
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS - 1);
    expect(starts.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(starts[1]).toBe(t1 + MB_REQUEST_GAP_MS);
  });
});

describe("obsolete requests", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips a request whose signal aborts before its turn and gives its slot to the next one", async () => {
    const queue = createRequestQueue();
    const body = mbJson("mb-work-lookup");
    const starts: number[] = [];
    const fake = fakeFetch([{ status: 200, body }, { status: 200, body: { ...(body as object), id: "22222222-2222-4222-8222-222222222222" } }]);
    const fetchFn = ((input: RequestInfo | URL) => {
      starts.push(Date.now());
      return fake.fetchFn(input);
    }) as typeof fetch;
    const t0 = Date.now();
    const first = lookupWork(LEMON, { fetchFn, queue });
    const stale = new AbortController();
    const second = lookupWork("11111111-1111-4111-8111-111111111111", { fetchFn, queue, signal: stale.signal });
    const third = lookupWork("22222222-2222-4222-8222-222222222222", { fetchFn, queue });
    const secondFailed = expect(second).rejects.toThrow();
    stale.abort();
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS);
    await Promise.all([first, third, secondFailed]);
    expect(fake.calls.length).toBe(2);
    expect(fake.calls[1]).toContain("22222222-2222-4222-8222-222222222222");
    expect(starts).toEqual([t0, t0 + MB_REQUEST_GAP_MS]);
  });

  it("sends nothing for a signal that is already aborted", async () => {
    const { fetchFn, calls } = fakeFetch([]);
    await expect(lookupWork(LEMON, { fetchFn, queue: createRequestQueue(), signal: AbortSignal.abort() })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("toMbWork target MBIDs", () => {
  it("keeps the target MBID of each relation", () => {
    const w = toMbWork(mbJson("mb-work-lookup"));
    expect(w.relations.length).toBeGreaterThan(0);
    expect(w.relations.every((r) => /^[0-9a-f-]{36}$/.test(r.mbid))).toBe(true);
    expect(w.relations[0].mbid).toBe("09d4a85c-4916-4b4e-bc96-c4cfcf371046");
  });
});

describe("searchEntities", () => {
  const ROCKY = "72b58017-692f-46ed-96de-13c9f7f5b766";
  const opts = (fetchFn: typeof fetch) => ({ fetchFn, sleep: noSleep, queue: noWait });

  it("searches artists with the quoted name", async () => {
    const { fetchFn, calls } = fakeFetch([{ status: 200, body: { artists: [] } }]);
    await searchEntities("artist", "ROCKY CHACK", opts(fetchFn));
    expect(calls[0]).toBe("https://musicbrainz.org/ws/2/artist/?fmt=json&limit=10&query=%22ROCKY%20CHACK%22");
  });

  it("reads name, sort name, aliases, disambiguation, type and area", async () => {
    const artist = {
      id: ROCKY.toUpperCase(),
      name: "ROCKY CHACK",
      "sort-name": "CHACK, ROCKY",
      disambiguation: "Japanese producer",
      type: "Person",
      area: { name: "Japan" },
      aliases: [{ name: "ロッキーチャック", "sort-name": "ロッキー チャック" }],
    };
    const { fetchFn } = fakeFetch([{ status: 200, body: { artists: [artist, null] } }]);
    expect(await searchEntities("artist", "ROCKY CHACK", opts(fetchFn))).toEqual([
      {
        mbid: ROCKY,
        name: "ROCKY CHACK",
        sortName: "CHACK, ROCKY",
        aliases: ["ロッキーチャック", "ロッキー チャック"],
        disambiguation: "Japanese producer",
        type: "Person",
        area: "Japan",
      },
    ]);
  });

  it("reads labels from the labels list", async () => {
    const { fetchFn, calls } = fakeFetch([{ status: 200, body: { labels: [{ id: ROCKY, name: "ホリプロ", "sort-name": "Horipro" }] } }]);
    const hits = await searchEntities("label", "ホリプロ", opts(fetchFn));
    expect(calls[0]).toContain("/ws/2/label/?fmt=json&limit=10&query=");
    expect(hits.map((h) => [h.name, h.aliases, h.area])).toEqual([["ホリプロ", [], null]]);
  });

  it("gives an empty list when the list is missing", async () => {
    const { fetchFn } = fakeFetch([{ status: 200, body: {} }]);
    expect(await searchEntities("artist", "x", opts(fetchFn))).toEqual([]);
  });
});
