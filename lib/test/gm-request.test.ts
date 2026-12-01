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
