import { createRequestQueue, type RequestQueue } from "../../../lib/musicbrainz-queue";
import {
  artistFromRecordings,
  fetchJson,
  lookupWorkPeople,
  MAX_RECORDING_PAGES,
  mbidFromUrl,
  peopleFromWork,
} from "../src/musicbrainz";
import { mbJson } from "./helpers";

const MBID = "d2364f4b-3c9a-4698-af3e-0ec10eb52cf8";

describe("mbidFromUrl", () => {
  it("reads the MBID from a work edit URL", () => {
    expect(mbidFromUrl(`https://musicbrainz.org/work/${MBID}/edit`)).toBe(MBID);
    expect(mbidFromUrl(`https://beta.musicbrainz.org/work/${MBID.toUpperCase()}/edit?returnto=1`)).toBe(MBID);
    expect(mbidFromUrl("https://musicbrainz.org/work/create")).toBeNull();
    expect(mbidFromUrl(`https://musicbrainz.org/work/${MBID}`)).toBeNull();
  });
});

describe("peopleFromWork", () => {
  it("joins lyricist and composer names from artist relations", () => {
    expect(peopleFromWork(mbJson("mb-work-artist-rels"))).toEqual({ lyricist: "畑亜貴", composer: "伊藤真澄" });
  });

  it("deduplicates names and ignores other relation types", () => {
    const json = {
      relations: [
        { type: "lyricist", artist: { name: "A" } },
        { type: "lyricist", artist: { name: "A" } },
        { type: "lyricist", artist: { name: "B" } },
        { type: "composer", artist: { name: "B" } },
        { type: "publisher", label: { name: "L" } },
      ],
    };
    expect(peopleFromWork(json)).toEqual({ lyricist: "A / B", composer: "B" });
    expect(peopleFromWork({})).toEqual({ lyricist: "", composer: "" });
  });

  it("skips a null or non-object relation", () => {
    const json = { relations: [null, "x", { type: "lyricist", artist: { name: "A" } }, { type: "composer", artist: null }] };
    expect(peopleFromWork(json)).toEqual({ lyricist: "A", composer: "" });
  });
});

describe("artistFromRecordings", () => {
  it("joins the distinct artist credit phrases", () => {
    expect(artistFromRecordings(mbJson("mb-recordings-by-work"))).toBe("結城アイラ");
    const json = {
      recordings: [
        { "artist-credit": [{ name: "A", joinphrase: " feat. " }, { name: "B", joinphrase: "" }] },
        { "artist-credit": [{ name: "A", joinphrase: " feat. " }, { name: "B", joinphrase: "" }] },
        { "artist-credit": [{ name: "C", joinphrase: "" }] },
      ],
    };
    expect(artistFromRecordings(json)).toBe("A feat. B / C");
    expect(artistFromRecordings({})).toBe("");
  });

  it("skips credit members that are not objects", () => {
    expect(artistFromRecordings({ recordings: [{ "artist-credit": [null, { name: "C", joinphrase: "" }] }] })).toBe("C");
  });

  it("skips rows that are not objects", () => {
    expect(artistFromRecordings({ recordings: [null, "x", 3, { "artist-credit": [{ name: "C", joinphrase: "" }] }] })).toBe("C");
  });
});

describe("lookupWorkPeople", () => {
  it("requests the work and its recordings and merges the names", async () => {
    const urls: string[] = [];
    const fake = async (url: string) => {
      urls.push(url);
      return url.includes("/work/") ? mbJson("mb-work-artist-rels") : mbJson("mb-recordings-by-work");
    };
    await expect(lookupWorkPeople(MBID, fake)).resolves.toEqual({ artist: "結城アイラ", lyricist: "畑亜貴", composer: "伊藤真澄" });
    expect(urls).toEqual([
      `https://musicbrainz.org/ws/2/work/${MBID}?inc=artist-rels&fmt=json`,
      `https://musicbrainz.org/ws/2/recording?work=${MBID}&inc=artist-credits&fmt=json&limit=100&offset=0`,
    ]);
  });

  it("hands over the work credits before it requests the recordings", async () => {
    const urls: string[] = [];
    const fake = async (url: string) => {
      urls.push(url);
      return url.includes("/work/") ? mbJson("mb-work-artist-rels") : mbJson("mb-recordings-by-work");
    };
    const calls: Array<{ credits: unknown; requests: number }> = [];
    await lookupWorkPeople(MBID, fake, (credits) => calls.push({ credits, requests: urls.length }));
    expect(calls).toEqual([{ credits: { title: "SPINDLE STORY", lyricist: "畑亜貴", composer: "伊藤真澄" }, requests: 1 }]);
  });

  it("hands over no credits when the work request fails", async () => {
    let called = false;
    const fake = async () => {
      throw new Error("HTTP 503");
    };
    await expect(lookupWorkPeople(MBID, fake, () => (called = true))).rejects.toThrow("HTTP 503");
    expect(called).toBe(false);
  });

  /** Recordings pages of `total` recordings; `artistAt` gives the credit of the recording at an index. */
  function pagedFake(total: number, artistAt: (i: number) => string) {
    const offsets: number[] = [];
    const fake = async (url: string) => {
      if (url.includes("/work/")) return mbJson("mb-work-artist-rels");
      const offset = Number(new URL(url).searchParams.get("offset"));
      offsets.push(offset);
      const recordings = [];
      for (let i = offset; i < Math.min(total, offset + 100); i++) recordings.push({ "artist-credit": [{ name: artistAt(i), joinphrase: "" }] });
      return { "recording-count": total, "recording-offset": offset, recordings };
    };
    return { fake, offsets };
  }

  it("follows the recordings pages and joins names repeated across pages once", async () => {
    const { fake, offsets } = pagedFake(250, (i) => (i % 2 ? "A" : "B"));
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0, 100, 200]);
    expect(people.artist).toBe("B / A");
    expect(people.artistSampled).toBeUndefined();
  });

  it("finds an artist that only the second page holds", async () => {
    const { fake, offsets } = pagedFake(101, (i) => (i < 100 ? "A" : "C"));
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0, 100]);
    expect(people.artist).toBe("A / C");
    expect(people.artistSampled).toBeUndefined();
  });

  it("stops at the page cap and marks the artist as a sample", async () => {
    const { fake, offsets } = pagedFake(MAX_RECORDING_PAGES * 100 + 1, () => "A");
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual(Array.from({ length: MAX_RECORDING_PAGES }, (_, i) => i * 100));
    expect(people).toEqual({ artist: "A", lyricist: "畑亜貴", composer: "伊藤真澄", artistSampled: true });
  });

  /** pagedFake whose recordings page at `failOffset` throws. */
  function failingFake(total: number, artistAt: (i: number) => string, failOffset: number) {
    const paged = pagedFake(total, artistAt);
    const fake = async (url: string) => {
      if (url.includes("/recording?") && Number(new URL(url).searchParams.get("offset")) === failOffset) throw new Error("MusicBrainz responded with HTTP 503");
      return paged.fake(url);
    };
    return { fake, offsets: paged.offsets };
  }

  it("keeps the work and the artists of the pages read when a later page fails, and marks the artist incomplete", async () => {
    const { fake, offsets } = failingFake(250, (i) => (i < 100 ? "A" : "C"), 100);
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0]);
    expect(people).toEqual({
      artist: "A",
      lyricist: "畑亜貴",
      composer: "伊藤真澄",
      artistIncomplete: true,
      artistError: "MusicBrainz responded with HTTP 503",
      artistPages: 1,
    });
  });

  it("marks the artist incomplete at a page with a recording row that is not an object", async () => {
    const { fake: paged, offsets } = pagedFake(250, (i) => (i < 100 ? "A" : i < 200 ? "B" : "C"));
    const fake = async (url: string) => {
      const json = (await paged(url)) as { recordings?: unknown[] };
      if (url.includes("offset=100")) json.recordings![0] = null;
      return json;
    };
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0, 100]);
    expect(people).toEqual({
      artist: "A",
      lyricist: "畑亜貴",
      composer: "伊藤真澄",
      artistIncomplete: true,
      artistError: expect.stringContaining("recordings page"),
      artistPages: 1,
    });
  });

  it("keeps the artists of earlier pages when reading a later page throws", async () => {
    const { fake: paged } = pagedFake(250, (i) => (i < 100 ? "A" : "C"));
    const fake = async (url: string) => {
      const json = (await paged(url)) as { recordings?: unknown[] };
      if (url.includes("offset=100")) {
        json.recordings![0] = {
          get "artist-credit"(): unknown {
            throw new Error("bad row");
          },
        };
      }
      return json;
    };
    await expect(lookupWorkPeople(MBID, fake)).resolves.toEqual({
      artist: "A",
      lyricist: "畑亜貴",
      composer: "伊藤真澄",
      artistIncomplete: true,
      artistError: "bad row",
      artistPages: 1,
    });
  });

  /** pagedFake of 101 recordings whose second page is replaced by `page2`. */
  function badSecondPage(page2: unknown) {
    const paged = pagedFake(101, (i) => (i < 100 ? "A" : "C"));
    const fake = async (url: string) => {
      const json = await paged.fake(url);
      return url.includes("offset=100") ? page2 : json;
    };
    return { fake, offsets: paged.offsets };
  }

  it.each([
    ["an empty object", {}],
    ["recordings that are not an array", { "recording-count": 101, recordings: { 0: {} } }],
    ["a missing recording count", { recordings: [{ "artist-credit": [{ name: "C", joinphrase: "" }] }] }],
    ["a recording count that is not a number", { "recording-count": "101", recordings: [] }],
  ])("keeps the earlier artists and marks the artist incomplete when a later page is %s", async (_name, page2) => {
    const { fake, offsets } = badSecondPage(page2);
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0, 100]);
    expect(people).toEqual({
      artist: "A",
      lyricist: "畑亜貴",
      composer: "伊藤真澄",
      artistIncomplete: true,
      artistError: expect.stringContaining("recordings page"),
      artistPages: 1,
    });
  });

  it.each([
    ["an empty page before the declared total", { "recording-count": 101, "recording-offset": 100, recordings: [] }],
    ["a page of one null row", { "recording-count": 101, "recording-offset": 100, recordings: [null] }],
  ])("keeps the earlier artists and marks the artist incomplete, not sampled, when a later page is %s", async (_name, page2) => {
    const { fake, offsets } = badSecondPage(page2);
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0, 100]);
    expect(people).toEqual({
      artist: "A",
      lyricist: "畑亜貴",
      composer: "伊藤真澄",
      artistIncomplete: true,
      artistError: expect.stringContaining("recordings page"),
      artistPages: 1,
    });
  });

  it("takes a first page of zero recordings as complete when the count is zero", async () => {
    const { fake, offsets } = pagedFake(0, () => "A");
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0]);
    expect(people).toEqual({ artist: "", lyricist: "畑亜貴", composer: "伊藤真澄" });
  });

  it("marks the artist incomplete when the first page is empty but the count is not zero", async () => {
    const fake = async (url: string) => (url.includes("/work/") ? mbJson("mb-work-artist-rels") : { "recording-count": 5, "recording-offset": 0, recordings: [] });
    await expect(lookupWorkPeople(MBID, fake)).resolves.toMatchObject({ artist: "", artistIncomplete: true, artistPages: 0 });
  });

  it("does not mark a sample when the last planned page ends the recordings", async () => {
    const { fake, offsets } = pagedFake(MAX_RECORDING_PAGES * 100, () => "A");
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toHaveLength(MAX_RECORDING_PAGES);
    expect(people).toEqual({ artist: "A", lyricist: "畑亜貴", composer: "伊藤真澄" });
  });

  it("marks the artist incomplete when the first recordings page is unreadable", async () => {
    const fake = async (url: string) => (url.includes("/work/") ? mbJson("mb-work-artist-rels") : {});
    await expect(lookupWorkPeople(MBID, fake)).resolves.toMatchObject({ artist: "", artistIncomplete: true, artistPages: 0 });
  });

  it("takes an explicit empty last page with a count as the end of a complete lookup", async () => {
    const { fake, offsets } = badSecondPage({ "recording-count": 100, "recording-offset": 100, recordings: [] });
    const people = await lookupWorkPeople(MBID, fake);
    expect(offsets).toEqual([0, 100]);
    expect(people).toEqual({ artist: "A", lyricist: "畑亜貴", composer: "伊藤真澄" });
  });

  it("keeps the work when the first recordings page fails", async () => {
    const { fake } = failingFake(50, () => "A", 0);
    await expect(lookupWorkPeople(MBID, fake)).resolves.toEqual({
      artist: "",
      lyricist: "畑亜貴",
      composer: "伊藤真澄",
      artistIncomplete: true,
      artistError: "MusicBrainz responded with HTTP 503",
      artistPages: 0,
    });
  });

  it("still finds the people when the work response has a null relation", async () => {
    const fake = async (url: string) =>
      url.includes("/work/") ? { title: "T", relations: [null, { type: "lyricist", artist: { name: "A" } }] } : mbJson("mb-recordings-by-work");
    await expect(lookupWorkPeople(MBID, fake)).resolves.toEqual({ artist: "結城アイラ", lyricist: "A", composer: "" });
  });

  it("fails when the work request fails", async () => {
    const fake = async (url: string) => {
      if (url.includes("/work/")) throw new Error("HTTP 503");
      return mbJson("mb-recordings-by-work");
    };
    await expect(lookupWorkPeople(MBID, fake)).rejects.toThrow("HTTP 503");
  });
});

const now = () => performance.now();
const direct: RequestQueue = (request) => request();

describe("fetchJson", () => {
  it("sends Accept json, retries once on 503, and throws on other errors", async () => {
    const calls: RequestInit[] = [];
    let status = 503;
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      calls.push(init ?? {});
      const s = status;
      status = 200;
      return { ok: s === 200, status: s, json: async () => ({ ok: true }) } as Response;
    }) as unknown as typeof fetch;
    await expect(fetchJson("https://musicbrainz.org/ws/2/x", { schedule: direct, fetchFn, sleep: async () => {} })).resolves.toEqual({ ok: true });
    expect(calls.length).toBe(2);
    expect((calls[0].headers as Record<string, string>).Accept).toBe("application/json");
    const bad = (async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;
    await expect(fetchJson("https://musicbrainz.org/ws/2/x", { schedule: direct, fetchFn: bad })).rejects.toThrow("HTTP 500");
  });
});

describe("fetchJson with a request queue", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] }));
  afterEach(() => vi.useRealTimers());

  /** A fetch that records when each request starts; the URLs in `busy` answer 503 once. */
  function timedFetch(busy: string[] = []) {
    const t0 = now();
    const starts: string[] = [];
    const fetchFn = (async (url: string) => {
      starts.push(`${url}@${now() - t0}`);
      const s = busy.includes(url) ? 503 : 200;
      busy = busy.filter((u) => u !== url);
      return { ok: s === 200, status: s, json: async () => ({ url }) } as Response;
    }) as unknown as typeof fetch;
    return { fetchFn, starts };
  }

  it("gives a retry a turn of its own after the retry delay", async () => {
    const schedule = createRequestQueue();
    const { fetchFn, starts } = timedFetch(["a"]);
    const all = Promise.all(["a", "b", "c"].map((u) => fetchJson(u, { schedule, fetchFn, random: () => 0 })));
    await vi.advanceTimersByTimeAsync(10000);
    await expect(all).resolves.toEqual([{ url: "a" }, { url: "b" }, { url: "c" }]);
    // The retry of a waits two seconds, then for the turn after c.
    expect(starts).toEqual(["a@0", "b@1000", "c@2000", "a@3000"]);
  });

  it("sends the work request and every recordings page through one queue", async () => {
    const schedule = createRequestQueue();
    const t0 = now();
    const starts: string[] = [];
    const fetchFn = (async (url: string) => {
      const offset = new URL(url).searchParams.get("offset");
      starts.push(`${offset === null ? "work" : `recordings ${offset}`}@${now() - t0}`);
      const recordings = Array.from({ length: offset === "200" ? 50 : 100 }, () => ({ "artist-credit": [{ name: "A", joinphrase: "" }] }));
      const json = offset === null ? mbJson("mb-work-artist-rels") : { "recording-count": 250, recordings };
      return { ok: true, status: 200, json: async () => json } as Response;
    }) as unknown as typeof fetch;
    const people = lookupWorkPeople(MBID, (url) => fetchJson(url, { schedule, fetchFn }));
    await vi.advanceTimersByTimeAsync(5000);
    await expect(people).resolves.toEqual({ artist: "A", lyricist: "畑亜貴", composer: "伊藤真澄" });
    expect(starts).toEqual(["work@0", "recordings 0@1000", "recordings 100@2000", "recordings 200@3000"]);
  });
});
