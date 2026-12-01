import { enhance, productionDeps, RECHECK_DELAY_MS, siteOf, watch } from "../src/main";
import { createRequestQueue } from "../../../lib/musicbrainz-queue";
import { lookupWork, searchByTitle } from "../src/musicbrainz";
import type { UiDeps } from "../src/ui";
import { emptyDocument, jwidDocument, mbJson, mincDocument } from "./helpers";

const deps: UiDeps = {
  version: "1.0.0",
  searchByIswc: async () => [],
  searchByTitle: async () => [],
  lookupWork: async () => {
    throw new Error("unused");
  },
  open: () => null,
};

describe("siteOf", () => {
  it("maps hostnames to sites", () => {
    expect(siteOf("www2.jasrac.or.jp")).toBe("jwid");
    expect(siteOf("www.minc.or.jp")).toBe("minc");
    expect(siteOf("musicbrainz.org")).toBeNull();
  });
});

describe("enhance", () => {
  it("adds one panel to a J-WID page and never a second", () => {
    const doc = jwidDocument("jwid-70342415");
    expect(enhance(doc, "jwid", deps)).toBe("added");
    expect(enhance(doc, "jwid", deps)).toBe("present");
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
  });

  it("adds one panel to a minc page", () => {
    const doc = mincDocument("minc-25707965-N00913658");
    expect(enhance(doc, "minc", deps)).toBe("added");
    expect(enhance(doc, "minc", deps)).toBe("present");
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
  });

  it("returns none and warns once when the page has no work", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = emptyDocument("https://www2.jasrac.or.jp/eJwid/main?trxID=F20101");
    expect(enhance(doc, "jwid", deps)).toBe("none");
    expect(enhance(doc, "jwid", deps)).toBe("none");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("jwid");
    warn.mockRestore();
  });
});

describe("watch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it.each([
    ["jwid", () => jwidDocument("jwid-70342415")],
    ["minc", () => mincDocument("minc-25707965-N00913658")],
  ] as const)("adds the panel at once and keeps it when a page change leaves the %s work data alone", async (site, load) => {
    const doc = load();
    const observer = watch(doc, site, deps);
    const panel = doc.querySelector(".jasrac-minc-mb");
    expect(panel).not.toBeNull();
    doc.body.appendChild(doc.createElement("div"));
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    expect(doc.querySelector(".jasrac-minc-mb")).toBe(panel);
    observer.disconnect();
  });

  it("refreshes the panel when credits load after the title", async () => {
    const doc = jwidDocument("jwid-70342415");
    // The credits arrive later: take the rows out of the credit table and put them back after the panel is up.
    const table = doc.querySelector("div#tab-def .PC table.detail")!;
    const rowsOf = Array.from(table.querySelectorAll("tr"));
    const homes = rowsOf.map((tr) => tr.parentNode!);
    for (const tr of rowsOf) tr.remove();
    const observer = watch(doc, "jwid", deps);
    const rows = () => doc.querySelectorAll(".jasrac-minc-mb-rels tbody tr").length;
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    expect(rows()).toBe(0);
    rowsOf.forEach((tr, i) => homes[i].appendChild(tr));
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    expect(rows()).toBe(5);
    observer.disconnect();
  });

  it("aborts the queued lookup of a panel that it rebuilds", async () => {
    const doc = jwidDocument("jwid-70342415");
    const table = doc.querySelector("div#tab-def .PC table.detail")!;
    const rowsOf = Array.from(table.querySelectorAll("tr"));
    const homes = rowsOf.map((tr) => tr.parentNode!);
    for (const tr of rowsOf) tr.remove();
    const requested: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return { ok: true, status: 200, json: async () => mbJson("mb-work-lookup") } as Response;
    }) as typeof fetch;
    const spacing = 5 * RECHECK_DELAY_MS;
    const queue = createRequestQueue({ gap: spacing, now: () => Date.now() });
    await queue(async () => {}); // Another request just took a turn, so the next lookup has to wait in the queue.
    const observer = watch(doc, "jwid", {
      ...deps,
      lookupWork: (mbid, signal) => lookupWork(mbid, { fetchFn, queue, signal }),
    });
    const old = doc.querySelector(".jasrac-minc-mb")!;
    const input = old.querySelector<HTMLInputElement>(".jasrac-minc-mb-ref")!;
    input.value = "d69ecd96-bb2c-461f-9762-29102d2b50a1";
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    rowsOf.forEach((tr, i) => homes[i].appendChild(tr));
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelector(".jasrac-minc-mb")).not.toBe(old);
    await vi.advanceTimersByTimeAsync(spacing);
    expect(requested).toEqual([]);
    observer.disconnect();
  });

  it("does not start a held title search of a panel that the host removed", async () => {
    const doc = jwidDocument("jwid-70342415");
    const requested: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return { ok: true, status: 200, json: async () => mbJson("mb-work-search-title") } as Response;
    }) as typeof fetch;
    const spacing = 5 * RECHECK_DELAY_MS;
    const queue = createRequestQueue({ gap: spacing, now: () => Date.now() });
    await queue(async () => {});
    const observer = watch(doc, "jwid", {
      ...deps,
      searchByTitle: (title, signal) => searchByTitle(title, { fetchFn, queue, signal }),
    });
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    panel.querySelector<HTMLButtonElement>(".jasrac-minc-mb-search")!.click();
    panel.remove();
    await vi.advanceTimersByTimeAsync(spacing);
    expect(requested).toEqual([]);
    observer.disconnect();
  });

  it("removes the panel and aborts its lookup when the work leaves the page", async () => {
    const doc = mincDocument("minc-25707965-N00913658");
    const signals: AbortSignal[] = [];
    const observer = watch(doc, "minc", {
      ...deps,
      lookupWork: (_mbid, signal) => {
        signals.push(signal!);
        return new Promise(() => {});
      },
    });
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    const input = panel.querySelector<HTMLInputElement>(".jasrac-minc-mb-ref")!;
    input.value = "d69ecd96-bb2c-461f-9762-29102d2b50a1";
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    expect(signals.length).toBe(1);
    doc.querySelector("#jasrac-area")!.remove();
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(panel.isConnected).toBe(false);
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    expect(signals[0].aborted).toBe(true);
    observer.disconnect();
  });

  it("refreshes the panel when the host edits the text of the work", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    const text = doc.querySelector(".baseinfo--name")!.firstChild as Text;
    text.data = "ＯＴＨＥＲ";
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(panel.isConnected).toBe(false);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
  });

  it("does not recheck the page for text edits inside the panel", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    const walker = doc.createTreeWalker(panel, 4 /* NodeFilter.SHOW_TEXT */);
    const text = walker.nextNode() as Text;
    expect(text).not.toBeNull();
    text.data += "!";
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    observer.disconnect();
  });

  it("does not recheck the page for changes the panel makes to itself", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    panel.querySelector(".jasrac-minc-mb-status")!.textContent = "Loading work…";
    panel.querySelector(".jasrac-minc-mb-picker")!.appendChild(doc.createElement("label"));
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(doc.querySelector(".jasrac-minc-mb")).toBe(panel);
    observer.disconnect();
  });

  it("adds the panel again after the host replaces the content", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    doc.body.innerHTML = jwidDocument("jwid-70342415").body.innerHTML;
    await flush();
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
  });

  it("adds the panel once the work shows up on a page that had none", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = emptyDocument("https://www.minc.or.jp/saku/detail/?jcd=25707965");
    const observer = watch(doc, "minc", deps);
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    doc.body.innerHTML = mincDocument("minc-25707965-N00913658").body.innerHTML;
    await flush();
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
    warn.mockRestore();
  });
});

describe("productionDeps", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("passes the abort signal of a lookup on to the request", async () => {
    const sent: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(init?.signal);
      return new Promise<Response>(() => {});
    });
    const lookup = new AbortController();
    const done = productionDeps().lookupWork("d69ecd96-bb2c-461f-9762-29102d2b50a1", lookup.signal);
    done.catch(() => {});
    await vi.waitFor(() => expect(sent.length).toBe(1));
    expect(sent[0]!.aborted).toBe(false);
    lookup.abort();
    expect(sent[0]!.aborted).toBe(true);
  });
});
