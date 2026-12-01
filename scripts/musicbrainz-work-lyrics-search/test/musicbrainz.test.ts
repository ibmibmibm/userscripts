import {
  artistFromRecordings,
  fetchJson,
  lookupWorkPeople,
  MAX_RECORDING_PAGES,
  MB_REQUEST_GAP_MS,
  mbidFromUrl,
  peopleFromWork,
  requestScheduler,
  type Schedule,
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

  it("fails when the work request fails", async () => {
    const fake = async (url: string) => {
      if (url.includes("/work/")) throw new Error("HTTP 503");
      return mbJson("mb-recordings-by-work");
    };
    await expect(lookupWorkPeople(MBID, fake)).rejects.toThrow("HTTP 503");
  });
});

const now = () => performance.now();
const direct: Schedule = (request) => request();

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

describe("requestScheduler", () => {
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

  it("starts requests at least one second apart, also when they come at once", async () => {
    const schedule = requestScheduler();
    const { fetchFn, starts } = timedFetch();
    const all = Promise.all(["a", "b", "c"].map((u) => fetchJson(u, { schedule, fetchFn })));
    await vi.advanceTimersByTimeAsync(5000);
    await expect(all).resolves.toEqual([{ url: "a" }, { url: "b" }, { url: "c" }]);
    expect(starts).toEqual(["a@0", "b@1000", "c@2000"]);
    expect(MB_REQUEST_GAP_MS).toBe(1000);
  });

  it("does not wait once the gap has passed", async () => {
    const schedule = requestScheduler();
    const { fetchFn, starts } = timedFetch();
    await fetchJson("a", { schedule, fetchFn });
    await vi.advanceTimersByTimeAsync(3000);
    const b = fetchJson("b", { schedule, fetchFn });
    await vi.advanceTimersByTimeAsync(0);
    await b;
    expect(starts).toEqual(["a@0", "b@3000"]);
  });

  it("gives a retry a turn of its own after the retry delay", async () => {
    const schedule = requestScheduler();
    const { fetchFn, starts } = timedFetch(["a"]);
    const all = Promise.all(["a", "b", "c"].map((u) => fetchJson(u, { schedule, fetchFn })));
    await vi.advanceTimersByTimeAsync(10000);
    await expect(all).resolves.toEqual([{ url: "a" }, { url: "b" }, { url: "c" }]);
    // The retry of a waits two seconds, then for the turn after c.
    expect(starts).toEqual(["a@0", "b@1000", "c@2000", "a@3000"]);
  });

  it("spaces the lookup's work and recordings requests", async () => {
    const schedule = requestScheduler();
    const t0 = now();
    const starts: number[] = [];
    const fetchFn = (async (url: string) => {
      starts.push(now() - t0);
      const json = url.includes("/work/") ? mbJson("mb-work-artist-rels") : mbJson("mb-recordings-by-work");
      return { ok: true, status: 200, json: async () => json } as Response;
    }) as unknown as typeof fetch;
    const people = lookupWorkPeople(MBID, (url) => fetchJson(url, { schedule, fetchFn }));
    await vi.advanceTimersByTimeAsync(5000);
    await expect(people).resolves.toEqual({ artist: "結城アイラ", lyricist: "畑亜貴", composer: "伊藤真澄" });
    expect(starts).toEqual([0, 1000]);
  });
});

describe("requestScheduler with late timers", () => {
  /** A clock the test sets and a sleep that wakes only when the test releases it, as late as it likes. */
  function manualClock() {
    let t = 0;
    const sleeping: Array<() => void> = [];
    return {
      now: () => t,
      sleep: (_ms: number) => new Promise<void>((r) => sleeping.push(r)),
      set: (v: number) => (t = v),
      release: () => sleeping.splice(0).forEach((r) => r()),
    };
  }
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it("measures the gap from the previous actual start when timers fire late together", async () => {
    const clock = manualClock();
    const schedule = requestScheduler(1000, clock.now, clock.sleep);
    const starts: number[] = [];
    const all = Promise.all(["a", "b", "c"].map(() => schedule(async () => void starts.push(clock.now()))));
    await flush();
    expect(starts).toEqual([0]);
    clock.set(3000);
    clock.release();
    await flush();
    clock.release();
    await flush();
    expect(starts).toEqual([0, 3000]);
    clock.set(3999);
    clock.release();
    await flush();
    expect(starts).toEqual([0, 3000]);
    clock.set(4500);
    clock.release();
    await flush();
    await all;
    expect(starts).toEqual([0, 3000, 4500]);
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(1000);
  });

  it("lets the next request start after a failed one", async () => {
    const clock = manualClock();
    const schedule = requestScheduler(1000, clock.now, clock.sleep);
    const a = schedule(async () => {
      throw new Error("boom");
    });
    const b = schedule(async () => "b");
    await expect(a).rejects.toThrow("boom");
    clock.set(1000);
    clock.release();
    await expect(b).resolves.toBe("b");
  });
});
