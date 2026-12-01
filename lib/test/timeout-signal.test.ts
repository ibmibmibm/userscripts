import { timeoutSignal } from "../timeout-signal";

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
