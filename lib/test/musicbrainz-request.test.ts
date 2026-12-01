import type { RequestQueue } from "../musicbrainz-queue";
import { mbGetJson } from "../musicbrainz-request";
import { throwIfAborted } from "../timeout-signal";

const direct: RequestQueue = (task, signal) => {
  throwIfAborted(signal);
  return task();
};

function fakeFetch(statuses: number[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  let i = 0;
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const status = statuses[Math.min(i++, statuses.length - 1)];
    return new Response(status === 200 ? JSON.stringify({ ok: true }) : null, { status });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

describe("mbGetJson", () => {
  it("sends Accept: application/json and resolves with the body", async () => {
    const f = fakeFetch([200]);
    await expect(mbGetJson("https://musicbrainz.org/ws/2/x", { queue: direct, fetchFn: f.fetchFn })).resolves.toEqual({ ok: true });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe("https://musicbrainz.org/ws/2/x");
    expect(f.calls[0].init.headers).toEqual({ Accept: "application/json" });
    expect(f.calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("does not retry a 503 when retries503 is 0, the default", async () => {
    const f = fakeFetch([503, 200]);
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, sleep })).rejects.toThrow("MusicBrainz responded with HTTP 503");
    expect(f.calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries a 503 retries503 times, waiting retryDelayMs each time", async () => {
    const f = fakeFetch([503, 503, 503]);
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, sleep, random: () => 0, retries503: 2, retryDelayMs: 1234 })).rejects.toThrow(
      "MusicBrainz responded with HTTP 503",
    );
    expect(f.calls).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[1234], [1234]]);
  });

  it("adds up to one second of random jitter to each 503 retry wait", async () => {
    const f = fakeFetch([503, 503, 503, 200]);
    const sleep = vi.fn(async (_ms: number) => {});
    const rolls = [0, 0.5, 0.999];
    const random = () => rolls.shift()!;
    await expect(mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, sleep, random, retries503: 3 })).resolves.toEqual({ ok: true });
    expect(sleep.mock.calls).toEqual([[2000], [2500], [2999]]);
  });

  it("uses Math.random for the jitter when neither sleep nor random is given", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.25);
    try {
      const f = fakeFetch([503, 200]);
      const p = mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, retries503: 1, retryDelayMs: 100 });
      await vi.advanceTimersByTimeAsync(349);
      expect(f.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(p).resolves.toEqual({ ok: true });
      expect(f.calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("waits 2000 ms by default and resolves when a retry succeeds", async () => {
    const f = fakeFetch([503, 200]);
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, sleep, random: () => 0, retries503: 1 })).resolves.toEqual({ ok: true });
    expect(sleep.mock.calls).toEqual([[2000]]);
  });

  it("sends every attempt through the queue", async () => {
    const f = fakeFetch([503, 200]);
    let turns = 0;
    const queue: RequestQueue = (task, signal) => {
      turns++;
      return direct(task, signal);
    };
    await mbGetJson("x", { queue, fetchFn: f.fetchFn, sleep: async () => {}, retries503: 1 });
    expect(turns).toBe(2);
  });

  it("rejects other statuses with the HTTP error text", async () => {
    await expect(mbGetJson("x", { queue: direct, fetchFn: fakeFetch([500]).fetchFn })).rejects.toThrow("MusicBrainz responded with HTTP 500");
    await expect(mbGetJson("x", { queue: direct, fetchFn: fakeFetch([404]).fetchFn })).rejects.toThrow("MusicBrainz responded with HTTP 404");
  });

  it("uses the notFound error for a 404 only", async () => {
    const notFound = () => new Error("gone");
    await expect(mbGetJson("x", { queue: direct, fetchFn: fakeFetch([404]).fetchFn, notFound })).rejects.toThrow("gone");
    await expect(mbGetJson("x", { queue: direct, fetchFn: fakeFetch([500]).fetchFn, notFound })).rejects.toThrow("MusicBrainz responded with HTTP 500");
  });

  it("passes the caller signal to the queue and into the fetch signal", async () => {
    const f = fakeFetch([200]);
    const caller = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const queue: RequestQueue = (task, signal) => {
      seen.push(signal);
      return task();
    };
    await mbGetJson("x", { queue, fetchFn: f.fetchFn, signal: caller.signal });
    expect(seen).toEqual([caller.signal]);
    const fetchSignal = f.calls[0].init.signal as AbortSignal;
    expect(fetchSignal.aborted).toBe(false);
    caller.abort(new Error("stale"));
    expect(fetchSignal.aborted).toBe(true);
    expect(fetchSignal.reason).toEqual(new Error("stale"));
  });

  it("sends nothing when the signal has already aborted", async () => {
    const f = fakeFetch([200]);
    await expect(mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });

  it("rejects at once with the abort reason when the signal aborts during a 503 retry wait", async () => {
    vi.useFakeTimers();
    try {
      const f = fakeFetch([503, 200]);
      const caller = new AbortController();
      const removeListener = vi.spyOn(caller.signal, "removeEventListener");
      const clear = vi.spyOn(globalThis, "clearTimeout");
      const p = mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, random: () => 0, retries503: 1, retryDelayMs: 5000, signal: caller.signal });
      const settled = vi.fn();
      p.then(settled, settled);
      await vi.advanceTimersByTimeAsync(100);
      expect(f.calls).toHaveLength(1);
      const reason = new Error("stale");
      caller.abort(reason);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toHaveBeenCalledWith(reason);
      expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(clear).toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(f.calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("races an injected sleep against the abort", async () => {
    const f = fakeFetch([503, 200]);
    const caller = new AbortController();
    const add = vi.spyOn(caller.signal, "addEventListener");
    const remove = vi.spyOn(caller.signal, "removeEventListener");
    const sleep = vi.fn((_ms: number) => new Promise<void>(() => {}));
    const p = mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, sleep, retries503: 1, signal: caller.signal });
    await vi.waitFor(() => expect(sleep).toHaveBeenCalled());
    caller.abort(new Error("stale"));
    await expect(p).rejects.toThrow("stale");
    expect(f.calls).toHaveLength(1);
    const listeners = add.mock.calls.filter(([type]) => type === "abort").map(([, l]) => l);
    for (const l of listeners) expect(remove).toHaveBeenCalledWith("abort", l);
  });

  it("removes its abort listener after a retry wait that ends normally", async () => {
    const f = fakeFetch([503, 200]);
    const caller = new AbortController();
    const add = vi.spyOn(caller.signal, "addEventListener");
    const remove = vi.spyOn(caller.signal, "removeEventListener");
    await expect(mbGetJson("x", { queue: direct, fetchFn: f.fetchFn, sleep: async () => {}, retries503: 1, signal: caller.signal })).resolves.toEqual({ ok: true });
    expect(f.calls).toHaveLength(2);
    const listeners = add.mock.calls.filter(([type]) => type === "abort").map(([, l]) => l);
    expect(listeners.length).toBeGreaterThan(0);
    for (const l of listeners) expect(remove).toHaveBeenCalledWith("abort", l);
  });
});
