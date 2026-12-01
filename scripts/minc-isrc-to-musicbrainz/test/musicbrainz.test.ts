import { createRequestQueue, MB_REQUEST_GAP_MS } from "../../../lib/musicbrainz-queue";
import { loadFixture, mbJson as mb } from "./helpers";
import { parseProductModal } from "../src/parser";
import {
  buildQueries,
  catnoForQuery,
  mbSearchUrl,
  searchReleases,
  toReleaseHit,
} from "../src/musicbrainz";

// Starts requests without spacing, for tests that do not check timing.
const unspaced = createRequestQueue({ gap: 0 });

function fakeFetch(responses: Record<string, unknown>, status = 200): typeof fetch {
  const calls: string[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const q = new URL(url).searchParams.get("query") ?? "";
    const body = responses[q];
    if (body === undefined) throw new Error(`unexpected query: ${q}`);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  (fn as unknown as { calls: string[] }).calls = calls;
  return fn;
}

describe("catnoForQuery", () => {
  it("keeps the part before the slash", () => {
    expect(catnoForQuery("TFCC-86851/3")).toBe("TFCC-86851");
    expect(catnoForQuery("RRCX 21017")).toBe("RRCX 21017");
  });
});

describe("buildQueries", () => {
  it("uses barcode first, then catalog number", () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    expect(buildQueries(r)).toEqual(['barcode:4988061868516', 'catno:"TFCC-86851"']);
  });
  it("uses only catalog number when POS is empty", () => {
    const r = parseProductModal(loadFixture("music-list-empty-pos"))!;
    expect(buildQueries(r)).toEqual(['catno:"RRCX 21017"']);
  });
});

describe("toReleaseHit", () => {
  it("maps a full search result", () => {
    const hit = toReleaseHit(mb("barcode-two-cd-dvd").releases![0]);
    expect(hit).toEqual({
      mbid: hit.mbid,
      title: "Mr.Children 2011–2015",
      artist: "Mr.Children",
      date: "2022-05-10",
      country: "JP",
      catalogNumbers: ["TFCC-86853", "TFCC-86852", "TFCC-86851"],
      barcode: "4988061868516",
      media: [
        { position: 1, format: "CD", trackCount: 14 },
        { position: 2, format: "CD", trackCount: 13 },
        { position: 3, format: "DVD-Video", trackCount: 1 },
      ],
    });
    expect(hit.mbid).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("tolerates missing fields", () => {
    const hit = toReleaseHit({ id: "x", title: "T" });
    expect(hit).toEqual({ mbid: "x", title: "T", artist: "", date: null, country: null, catalogNumbers: [], barcode: null, media: [] });
  });

  it("skips null members of the release arrays", () => {
    const hit = toReleaseHit({
      id: "x",
      title: "T",
      "artist-credit": [null, { name: "A" }],
      "label-info": [null, { "catalog-number": "C-1" }],
      media: [null, { format: "CD", "track-count": 3 }],
    });
    expect(hit.artist).toBe("A");
    expect(hit.catalogNumbers).toEqual(["C-1"]);
    expect(hit.media).toEqual([{ position: 2, format: "CD", trackCount: 3 }]);
  });
});

describe("searchReleases", () => {
  it("returns the barcode hit and stops", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    const f = fakeFetch({ "barcode:4988021823012": mb("barcode-single-cd") });
    const hits = await searchReleases(r, f, unspaced);
    expect(hits).toHaveLength(1);
    expect(hits[0].title).toBe("YOUTHFUL");
    expect((f as unknown as { calls: string[] }).calls).toHaveLength(1);
  });

  it("drops barcode hits whose barcode differs", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    const f = fakeFetch({ "barcode:4988021823012": mb("barcode-none"), 'catno:"VPCC-82301"': mb("catno-rrcx-21017") });
    const hits = await searchReleases(r, f, unspaced);
    expect(hits).toEqual([]);
    expect((f as unknown as { calls: string[] }).calls).toHaveLength(2);
  });

  it("falls back to catalog number and returns several hits", async () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    const f = fakeFetch({ "barcode:4988061868516": { releases: [] }, 'catno:"TFCC-86851"': mb("catno-multi") });
    const hits = await searchReleases(r, f, unspaced);
    expect(hits).toHaveLength(2);
  });

  it("goes on to the catalog number when the barcode hit has no usable media", async () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    const empty = { id: "e", title: "Empty", barcode: "4988061868516", media: [] };
    const f = fakeFetch({ "barcode:4988061868516": { releases: [empty] }, 'catno:"TFCC-86851"': mb("catno-multi") });
    const hits = await searchReleases(r, f, unspaced);
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.media.length > 0)).toBe(true);
    expect((f as unknown as { calls: string[] }).calls).toHaveLength(2);
  });

  it("gives the hits without usable media of every query, each once, when no query finds usable media", async () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    const a = { id: "a", title: "A", barcode: "4988061868516", media: [] };
    const b = { id: "b", title: "B" };
    const f = fakeFetch({ "barcode:4988061868516": { releases: [a] }, 'catno:"TFCC-86851"': { releases: [a, b] } });
    const hits = await searchReleases(r, f, unspaced);
    expect(hits.map((h) => h.mbid)).toEqual(["a", "b"]);
  });

  it("skips a null release in the search result", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    const x = { id: "x", title: "T", barcode: "4988021823012", media: [{ format: "CD", "track-count": 3 }] };
    const f = fakeFetch({ "barcode:4988021823012": { releases: [null, x] } });
    const hits = await searchReleases(r, f, unspaced);
    expect(hits.map((h) => h.mbid)).toEqual(["x"]);
  });

  it("rejects on HTTP error", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    const f = fakeFetch({ "barcode:4988021823012": { error: "busy" } }, 503);
    await expect(searchReleases(r, f, unspaced)).rejects.toThrow(/503/);
  });

  it("sends fmt=json, limit=25, and an Accept header", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    let seenInit: RequestInit | undefined;
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenInit = init;
      const u = new URL(String(input));
      expect(u.origin + u.pathname).toBe("https://musicbrainz.org/ws/2/release/");
      expect(u.searchParams.get("fmt")).toBe("json");
      expect(u.searchParams.get("limit")).toBe("25");
      return new Response(JSON.stringify(mb("barcode-single-cd")), { status: 200 });
    }) as unknown as typeof fetch;
    await searchReleases(r, f, unspaced);
    expect((seenInit?.headers as Record<string, string>)["Accept"]).toBe("application/json");
  });

  it("aborts the request after a timeout", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    let seenInit: RequestInit | undefined;
    const f = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenInit = init;
      return new Response(JSON.stringify(mb("barcode-single-cd")), { status: 200 });
    }) as unknown as typeof fetch;
    await searchReleases(r, f, unspaced);
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("request spacing", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A fake fetch that records the clock time of each request start. */
  function timedFetch(responses: Record<string, unknown>, status = 200) {
    const starts: number[] = [];
    const f = (async (input: RequestInfo | URL) => {
      starts.push(Date.now());
      const q = new URL(String(input)).searchParams.get("query") ?? "";
      return new Response(JSON.stringify(responses[q] ?? { releases: [] }), { status });
    }) as unknown as typeof fetch;
    return { f, starts };
  }

  it("waits the spacing before the catalog-number fallback", async () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    const { f, starts } = timedFetch({ 'catno:"TFCC-86851"': mb("catno-multi") });
    const search = searchReleases(r, f, createRequestQueue());
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS - 1);
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(starts).toHaveLength(2);
    expect(await search).toHaveLength(2);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(MB_REQUEST_GAP_MS);
  });

  it("does not send the queued catalog-number search after its signal aborts", async () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    const { f, starts } = timedFetch({ 'catno:"TFCC-86851"': mb("catno-multi") });
    const controller = new AbortController();
    const search = searchReleases(r, f, createRequestQueue(), controller.signal);
    const rejected = expect(search).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toHaveLength(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS * 2);
    await rejected;
    expect(starts).toHaveLength(1);
  });

  it("searches with a signal that has no throwIfAborted method, as in older browsers", async () => {
    const r = parseProductModal(loadFixture("two-cd-dvd"))!;
    const { f } = timedFetch({ 'catno:"TFCC-86851"': mb("catno-multi") });
    const signal = new AbortController().signal;
    Object.defineProperty(signal, "throwIfAborted", { value: undefined });
    const search = searchReleases(r, f, createRequestQueue(), signal);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS * 2);
    expect(await search).toHaveLength(2);
  });

  it("spaces a retry after a failed search", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    const schedule = createRequestQueue();
    const failing = timedFetch({}, 503);
    const first = searchReleases(r, failing.f, schedule);
    const failed = expect(first).rejects.toThrow(/503/);
    await vi.advanceTimersByTimeAsync(0);
    await failed;
    const ok = timedFetch({ "barcode:4988021823012": mb("barcode-single-cd") });
    const retry = searchReleases(r, ok.f, schedule);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS - 1);
    expect(ok.starts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await retry).toHaveLength(1);
    expect(ok.starts[0] - failing.starts[0]).toBeGreaterThanOrEqual(MB_REQUEST_GAP_MS);
  });

  it("spaces searches started at the same time", async () => {
    const a = parseProductModal(loadFixture("single-cd"))!;
    const b = parseProductModal(loadFixture("music-list-empty-pos"))!;
    const { f, starts } = timedFetch({
      "barcode:4988021823012": mb("barcode-single-cd"),
      'catno:"RRCX 21017"': mb("catno-rrcx-21017"),
    });
    const schedule = createRequestQueue();
    const both = Promise.all([searchReleases(a, f, schedule), searchReleases(b, f, schedule)]);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS);
    await both;
    expect(starts).toHaveLength(2);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(MB_REQUEST_GAP_MS);
  });

  it("keeps the spacing when the system clock jumps forward", async () => {
    const r = parseProductModal(loadFixture("single-cd"))!;
    const schedule = createRequestQueue();
    const first = timedFetch({ "barcode:4988021823012": mb("barcode-single-cd") });
    await searchReleases(r, first.f, schedule);
    vi.setSystemTime(Date.now() + 60_000);
    const second = timedFetch({ "barcode:4988021823012": mb("barcode-single-cd") });
    const next = searchReleases(r, second.f, schedule);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS - 1);
    expect(second.starts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toHaveLength(1);
  });
});

describe("mbSearchUrl", () => {
  it("links to the advanced release search by catalog number", () => {
    expect(mbSearchUrl("TFCC-86851/3")).toBe(
      'https://musicbrainz.org/search?type=release&method=advanced&query=catno%3A%22TFCC-86851%22',
    );
  });
});
