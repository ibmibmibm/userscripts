import { abortableSleep, abortReason as reasonOf, throwIfAborted, timeoutSignal } from "../timeout-signal";

/** Resolves with the abort reason of `signal`. */
function abortReason(signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) return Promise.resolve(signal.reason);
  return new Promise((r) => signal.addEventListener("abort", () => r(signal.reason), { once: true }));
}

function describeTimeoutSignal(name: string, setup: () => void) {
  describe(name, () => {
    const saved = { timeout: AbortSignal.timeout, any: AbortSignal.any };
    beforeEach(setup);
    afterEach(() => Object.assign(AbortSignal, saved));

    it("aborts with a TimeoutError after the time", async () => {
      const signal = timeoutSignal(10);
      expect(signal.aborted).toBe(false);
      const reason = await abortReason(signal);
      expect(reason).toBeInstanceOf(DOMException);
      expect((reason as DOMException).name).toBe("TimeoutError");
    });

    it("aborts with the reason of the caller signal when it aborts first", async () => {
      const caller = new AbortController();
      const signal = timeoutSignal(60_000, caller.signal);
      expect(signal.aborted).toBe(false);
      caller.abort(new Error("stale"));
      await expect(abortReason(signal)).resolves.toEqual(new Error("stale"));
    });

    it("is aborted at once when the caller signal already is", () => {
      const signal = timeoutSignal(60_000, AbortSignal.abort(new Error("gone")));
      expect(signal.aborted).toBe(true);
      expect(signal.reason).toEqual(new Error("gone"));
    });

    it("times out while the caller signal stays open", async () => {
      const caller = new AbortController();
      const signal = timeoutSignal(10, caller.signal);
      const reason = await abortReason(signal);
      expect((reason as DOMException).name).toBe("TimeoutError");
      expect(caller.signal.aborted).toBe(false);
    });
  });
}

describeTimeoutSignal("timeoutSignal with AbortSignal.timeout and AbortSignal.any", () => {
  expect(typeof AbortSignal.timeout).toBe("function");
  expect(typeof AbortSignal.any).toBe("function");
});

describeTimeoutSignal("timeoutSignal without AbortSignal.timeout and AbortSignal.any", () => {
  Object.assign(AbortSignal, { timeout: undefined, any: undefined });
});

describe("timeoutSignal with AbortSignal.timeout only", () => {
  const saved = AbortSignal.any;
  afterEach(() => Object.assign(AbortSignal, { any: saved }));

  it("still follows the caller signal", async () => {
    Object.assign(AbortSignal, { any: undefined });
    const caller = new AbortController();
    const signal = timeoutSignal(60_000, caller.signal);
    caller.abort(new Error("stale"));
    await expect(abortReason(signal)).resolves.toEqual(new Error("stale"));
  });
});

describe("timeoutSignal native use", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns the AbortSignal.timeout signal itself when there is no caller signal", () => {
    const native = AbortSignal.timeout(1000);
    const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(native);
    expect(timeoutSignal(1000)).toBe(native);
    expect(spy).toHaveBeenCalledWith(1000);
  });
});

/** A signal like the one of a browser that has no AbortSignal.prototype.throwIfAborted. */
function withoutThrowIfAborted(signal: AbortSignal): AbortSignal {
  Object.defineProperty(signal, "throwIfAborted", { value: undefined });
  return signal;
}

describe("throwIfAborted", () => {
  it("does nothing without a signal or with an open signal", () => {
    expect(() => throwIfAborted()).not.toThrow();
    expect(() => throwIfAborted(withoutThrowIfAborted(new AbortController().signal))).not.toThrow();
  });

  it("throws the abort reason without AbortSignal.prototype.throwIfAborted", () => {
    const ctrl = new AbortController();
    const signal = withoutThrowIfAborted(ctrl.signal);
    ctrl.abort(new Error("stale"));
    expect(() => throwIfAborted(signal)).toThrow("stale");
  });

  it("throws an AbortError when the signal has no reason", () => {
    const signal = { aborted: true, reason: undefined } as AbortSignal;
    let thrown: unknown;
    try {
      throwIfAborted(signal);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(DOMException);
    expect((thrown as DOMException).name).toBe("AbortError");
  });
});

describe("abortReason", () => {
  it("keeps any reason the signal has, null too", () => {
    const ctrl = new AbortController();
    ctrl.abort(null);
    expect(reasonOf(ctrl.signal)).toBeNull();
    expect(() => throwIfAborted(ctrl.signal)).toThrow();
    let thrown: unknown = "nothing";
    try {
      throwIfAborted(ctrl.signal);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeNull();
  });

  it("gives an AbortError only when the reason is undefined", () => {
    const reason = reasonOf({ aborted: true, reason: undefined } as AbortSignal);
    expect(reason).toBeInstanceOf(DOMException);
    expect((reason as DOMException).name).toBe("AbortError");
  });
});

describe("abortableSleep", () => {
  afterEach(() => vi.useRealTimers());

  it("resolves after the time and removes its abort listener", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const remove = vi.spyOn(caller.signal, "removeEventListener");
    let done = false;
    const p = abortableSleep(1000, caller.signal).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("rejects at once with the abort reason and clears its timer", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const p = abortableSleep(60_000, caller.signal);
    caller.abort(new Error("stale"));
    await expect(p).rejects.toEqual(new Error("stale"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects at once when the signal has already aborted", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    caller.abort();
    await expect(abortableSleep(1000, caller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits with the given sleep in place of a timer, and an abort still ends it", async () => {
    const sleep = vi.fn((_ms: number) => new Promise<void>(() => {}));
    const caller = new AbortController();
    const p = abortableSleep(1234, caller.signal, sleep);
    expect(sleep).toHaveBeenCalledWith(1234);
    caller.abort(new Error("gone"));
    await expect(p).rejects.toEqual(new Error("gone"));
  });

  it("passes on a rejection of the given sleep", async () => {
    await expect(abortableSleep(1, undefined, () => Promise.reject(new Error("bad")))).rejects.toEqual(new Error("bad"));
  });

  it("removes its abort listener when the given sleep rejects or throws", async () => {
    for (const sleep of [() => Promise.reject(new Error("bad")), (): Promise<void> => { throw new Error("bad"); }]) {
      const caller = new AbortController();
      const add = vi.spyOn(caller.signal, "addEventListener");
      const remove = vi.spyOn(caller.signal, "removeEventListener");
      await expect(abortableSleep(1, caller.signal, sleep)).rejects.toEqual(new Error("bad"));
      expect(remove.mock.calls.length).toBe(add.mock.calls.length);
    }
  });
});
