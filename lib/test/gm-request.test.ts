import { gmRequest, isSuccess, successText, type GmDetails } from "../gm-request";

describe("gmRequest", () => {
  it("passes the details on and resolves with the response of any status", async () => {
    let seen: GmDetails | null = null;
    const request = (d: GmDetails) => {
      seen = d;
      d.onload({ status: 404, responseText: "none" });
    };
    const details = { method: "POST" as const, url: "https://x/", data: "a=1", headers: { "X-A": "b" }, timeout: 1234 };
    await expect(gmRequest(details, request)).resolves.toEqual({ status: 404, responseText: "none" });
    expect(seen).toMatchObject(details);
    expect(seen!.overrideMimeType).toBeUndefined();
  });

  it("rejects on a network error and on a timeout", async () => {
    const details = { method: "GET" as const, url: "u", timeout: 1 };
    await expect(gmRequest(details, (d) => d.onerror())).rejects.toThrow("Request failed");
    await expect(gmRequest(details, (d) => d.ontimeout())).rejects.toThrow("Timed out");
  });

  it("aborts the started request and rejects with an AbortError when the signal aborts", async () => {
    let aborted = 0;
    const controller = new AbortController();
    const promise = gmRequest({ method: "GET", url: "u", timeout: 1 }, () => ({ abort: () => (aborted += 1) }), controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(aborted).toBe(1);
  });

  it("rejects on an abort also when the manager gives no abort function", async () => {
    const controller = new AbortController();
    const promise = gmRequest({ method: "GET", url: "u", timeout: 1 }, () => {}, controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });

  it("keeps a null abort reason, before and after the request starts", async () => {
    const early = new AbortController();
    early.abort(null);
    await expect(gmRequest({ method: "GET", url: "u", timeout: 1 }, () => {}, early.signal)).rejects.toBeNull();
    const late = new AbortController();
    const promise = gmRequest({ method: "GET", url: "u", timeout: 1 }, () => {}, late.signal);
    late.abort(null);
    await expect(promise).rejects.toBeNull();
  });

  it("starts no request for a signal that has aborted already", async () => {
    let started = 0;
    const controller = new AbortController();
    controller.abort();
    await expect(gmRequest({ method: "GET", url: "u", timeout: 1 }, () => void (started += 1), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(started).toBe(0);
  });

  it("rejects with the abort reason when the abort handle calls back at once", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    const request = (d: GmDetails) => ({
      abort: () => {
        d.onerror();
        d.onabort?.();
        d.onload({ status: 200, responseText: "late" });
        d.ontimeout();
      },
    });
    const promise = gmRequest({ method: "GET", url: "u", timeout: 1 }, request, controller.signal);
    controller.abort(reason);
    await expect(promise).rejects.toBe(reason);
  });

  it("does not abort a request that has an answer", async () => {
    let aborted = 0;
    const controller = new AbortController();
    const request = (d: GmDetails) => {
      d.onload({ status: 200, responseText: "ok" });
      return { abort: () => (aborted += 1) };
    };
    await expect(gmRequest({ method: "GET", url: "u", timeout: 1 }, request, controller.signal)).resolves.toEqual({ status: 200, responseText: "ok" });
    controller.abort();
    expect(aborted).toBe(0);
  });

  it("rejects and aborts the handle when the signal aborts inside the request call", async () => {
    let aborted = 0;
    const controller = new AbortController();
    const reason = new Error("stop");
    const request = (d: GmDetails) => {
      controller.abort(reason);
      d.onload({ status: 200, responseText: "late" });
      return { abort: () => (aborted += 1) };
    };
    await expect(gmRequest({ method: "GET", url: "u", timeout: 1 }, request, controller.signal)).rejects.toBe(reason);
    expect(aborted).toBe(1);
  });
});

describe("successText", () => {
  it("gives the text of a 2xx response and throws HTTP <n> for others", () => {
    expect(successText({ status: 200, responseText: "ok" })).toBe("ok");
    expect(successText({ status: 299, responseText: "ok" })).toBe("ok");
    expect(() => successText({ status: 199, responseText: "" })).toThrow("HTTP 199");
    expect(() => successText({ status: 300, responseText: "" })).toThrow("HTTP 300");
    expect(() => successText({ status: 503, responseText: "" })).toThrow("HTTP 503");
  });

  it("isSuccess is true for 2xx only", () => {
    expect([199, 200, 204, 299, 300].map(isSuccess)).toEqual([false, true, true, true, false]);
  });
});
