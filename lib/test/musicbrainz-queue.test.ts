import { createRequestQueue, MB_REQUEST_GAP_MS } from "../musicbrainz-queue";

/** A clock the test sets and a sleep that wakes only when the test releases it, as early or late as it likes. */
function manualClock() {
  let t = 0;
  const sleeping: Array<() => void> = [];
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: (ms: number) => {
      sleeps.push(ms);
      return new Promise<void>((r) => sleeping.push(r));
    },
    sleeps,
    set: (v: number) => (t = v),
    release: () => sleeping.splice(0).forEach((r) => r()),
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("createRequestQueue", () => {
  it("waits one second between starts by default", () => {
    expect(MB_REQUEST_GAP_MS).toBe(1000);
  });

  it("starts the first task at once and spaces the next ones by the gap", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    const starts: number[] = [];
    const all = Promise.all([1, 2, 3].map((n) => queue(async () => (starts.push(clock.now()), n))));
    await flush();
    expect(starts).toEqual([0]);
    expect(clock.sleeps).toEqual([1000]);
    clock.set(1000);
    clock.release();
    await flush();
    clock.set(2000);
    clock.release();
    await expect(all).resolves.toEqual([1, 2, 3]);
    expect(starts).toEqual([0, 1000, 2000]);
  });

  it("does not wait once the gap has passed", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    await queue(async () => {});
    clock.set(3000);
    await queue(async () => {});
    expect(clock.sleeps).toEqual([]);
  });

  it("measures the wait again when the timer wakes before the gap has passed", async () => {
    let t = 0;
    const sleeps: number[] = [];
    // The first sleep wakes 400 ms early, later ones on time.
    const sleep = async (ms: number) => {
      t += sleeps.length === 0 ? ms - 400 : ms;
      sleeps.push(ms);
    };
    const queue = createRequestQueue({ gap: 1000, now: () => t, sleep });
    await queue(async () => {});
    await queue(async () => {});
    expect(sleeps).toEqual([1000, 400]);
    expect(t).toBe(1000);
  });

  it("measures the gap from the previous actual start when timers fire late together", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    const starts: number[] = [];
    const all = Promise.all(["a", "b", "c"].map(() => queue(async () => void starts.push(clock.now()))));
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
  });

  it("lets the next task start after a failed one", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    const a = queue(async () => {
      throw new Error("boom");
    });
    const b = queue(async () => "b");
    await expect(a).rejects.toThrow("boom");
    clock.set(1000);
    clock.release();
    await expect(b).resolves.toBe("b");
  });

  it("does not wait for a task to finish before the next turn", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    void queue(() => new Promise<never>(() => {}));
    const b = queue(async () => "b");
    await flush();
    clock.set(1000);
    clock.release();
    await expect(b).resolves.toBe("b");
  });

  it("starts tasks without a wait when the gap is 0", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 0, now: clock.now, sleep: clock.sleep });
    await expect(Promise.all([queue(async () => 1), queue(async () => 2)])).resolves.toEqual([1, 2]);
    expect(clock.sleeps).toEqual([]);
  });
});

describe("createRequestQueue with a signal", () => {
  it("skips a task whose signal aborts before its turn and gives its slot to the next one", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    const ran: string[] = [];
    const stale = new AbortController();
    const first = queue(async () => void ran.push("first"));
    const second = queue(async () => void ran.push("second"), stale.signal);
    const third = queue(async () => void ran.push("third"));
    const secondFailed = expect(second).rejects.toThrow();
    stale.abort();
    await flush();
    clock.set(1000);
    clock.release();
    await Promise.all([first, third, secondFailed]);
    expect(ran).toEqual(["first", "third"]);
    expect(clock.sleeps).toEqual([1000]);
  });

  it("gives up when the signal aborts while the turn waits for the gap", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    const ran: string[] = [];
    await queue(async () => void ran.push("first"));
    const stale = new AbortController();
    const second = queue(async () => void ran.push("second"), stale.signal);
    const third = queue(async () => void ran.push("third"));
    await flush();
    expect(clock.sleeps).toEqual([1000]);
    stale.abort(new Error("stale"));
    clock.set(500);
    clock.release();
    await expect(second).rejects.toThrow("stale");
    await flush();
    // The third task still keeps the gap from the first start.
    expect(ran).toEqual(["first"]);
    clock.set(1000);
    clock.release();
    await third;
    expect(ran).toEqual(["first", "third"]);
  });

  it("never starts a task that had not started when its signal aborted", async () => {
    // Abort after each number of microtask ticks in turn. The abort must win unless the task had
    // already started, and a task that did not start must leave the gap free for the next one.
    for (let ticks = 0; ticks < 8; ticks++) {
      const clock = manualClock();
      const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
      const ctrl = new AbortController();
      let started = false;
      const p = queue(async () => void (started = true), ctrl.signal);
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      const startedBeforeAbort = started;
      ctrl.abort(new Error("stale"));
      await p.catch(() => {});
      await flush();
      expect({ ticks, started }).toEqual({ ticks, started: startedBeforeAbort });
      if (!startedBeforeAbort) {
        await expect(p).rejects.toThrow("stale");
        await queue(async () => {});
        expect(clock.sleeps).toEqual([]);
      }
    }
  });

  it("works where signals have no throwIfAborted method", async () => {
    const clock = manualClock();
    const queue = createRequestQueue({ gap: 1000, now: clock.now, sleep: clock.sleep });
    const open = new AbortController();
    Object.defineProperty(open.signal, "throwIfAborted", { value: undefined });
    await expect(queue(async () => "ran", open.signal)).resolves.toBe("ran");
    const stale = new AbortController();
    Object.defineProperty(stale.signal, "throwIfAborted", { value: undefined });
    const p = queue(async () => "ran", stale.signal);
    await flush();
    stale.abort(new Error("stale"));
    clock.set(1000);
    clock.release();
    await expect(p).rejects.toThrow("stale");
  });

  it("runs nothing for a signal that is already aborted", async () => {
    const queue = createRequestQueue();
    let ran = false;
    await expect(queue(async () => void (ran = true), AbortSignal.abort())).rejects.toThrow();
    expect(ran).toBe(false);
  });
});

describe("createRequestQueue with the default clock", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] }));
  afterEach(() => vi.useRealTimers());

  it("rejects a caller at once when its signal aborts while its turn sleeps, and keeps the gap", async () => {
    const queue = createRequestQueue();
    const starts: number[] = [];
    await queue(async () => void starts.push(performance.now()));
    const ctrl = new AbortController();
    const canceled = queue(async () => void starts.push(-1), ctrl.signal);
    const next = queue(async () => void starts.push(performance.now()));
    await vi.advanceTimersByTimeAsync(100);
    let outcome: unknown = "pending";
    canceled.catch((e) => (outcome = e));
    ctrl.abort(new Error("stale"));
    await Promise.resolve();
    await Promise.resolve();
    expect(outcome).toEqual(new Error("stale"));
    await vi.advanceTimersByTimeAsync(0);
    // The canceled turn cleared its timer; only the wait of the next turn is left.
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS - 101);
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(starts).toEqual([starts[0], starts[0] + MB_REQUEST_GAP_MS]);
  });

  it("rejects a caller at once when its signal aborts before its turn, and skips the turn", async () => {
    const queue = createRequestQueue();
    const starts: number[] = [];
    const record = async () => void starts.push(performance.now());
    await queue(record);
    const second = queue(record);
    const ctrl = new AbortController();
    const canceled = queue(async () => void starts.push(-1), ctrl.signal);
    const fourth = queue(record);
    let outcome: unknown = "pending";
    canceled.catch((e) => (outcome = e));
    ctrl.abort();
    await Promise.resolve();
    expect(outcome).toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(2 * MB_REQUEST_GAP_MS);
    await Promise.all([second, fourth]);
    expect(starts.map((t) => t - starts[0])).toEqual([0, MB_REQUEST_GAP_MS, 2 * MB_REQUEST_GAP_MS]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores an abort after the task has started", async () => {
    const queue = createRequestQueue();
    const ctrl = new AbortController();
    const remove = vi.spyOn(ctrl.signal, "removeEventListener");
    let finish = (_: string) => {};
    const p = queue(() => new Promise<string>((r) => (finish = r)), ctrl.signal);
    await Promise.resolve();
    expect(remove).toHaveBeenCalled();
    ctrl.abort(new Error("late"));
    finish("done");
    await expect(p).resolves.toBe("done");
  });

  it("ignores a change of the system clock", async () => {
    const queue = createRequestQueue();
    const starts: number[] = [];
    await queue(async () => void starts.push(performance.now()));
    vi.setSystemTime(Date.now() - 60_000);
    const next = queue(async () => void starts.push(performance.now()));
    await vi.advanceTimersByTimeAsync(MB_REQUEST_GAP_MS - 1);
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(starts[1] - starts[0]).toBe(MB_REQUEST_GAP_MS);
  });
});
