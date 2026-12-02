import { JSDOM } from "jsdom";
import { isMusicBrainz, productionDeps, RECHECK_DELAY_MS, siteOf, watch, watchRecent } from "../src/main";
import { createRequestQueue } from "../../../lib/musicbrainz-queue";
import { lookupWork, searchByTitle, toMbWork } from "../src/musicbrainz";
import { createMatchStore, inMemoryStore } from "../src/store";
import type { UiDeps } from "../src/ui";
import { emptyDocument, jwidDocument, mbJson, memoryStore, mincDocument } from "./helpers";

const deps: UiDeps = {
  version: "1.0.0",
  searchByIswc: async () => [],
  searchByTitle: async () => [],
  lookupWork: async () => {
    throw new Error("unused");
  },
  searchEntities: async () => [],
  matches: createMatchStore(inMemoryStore(), () => 1),
  open: () => null,
};

describe("siteOf", () => {
  it("maps hostnames to sites", () => {
    expect(siteOf("www2.jasrac.or.jp")).toBe("jwid");
    expect(siteOf("www.minc.or.jp")).toBe("minc");
    expect(siteOf("musicbrainz.org")).toBeNull();
  });
});

describe("watch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it.each([
    ["jwid", () => jwidDocument("jwid-70342415")],
    ["minc", () => mincDocument("minc-25707965-N00913658")],
  ] as const)("adds one panel to a %s page", (site, load) => {
    const doc = load();
    const observer = watch(doc, site, deps);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
  });

  it("adds no panel and warns once when the page has no work", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = emptyDocument("https://www2.jasrac.or.jp/eJwid/main?trxID=F20101");
    watch(doc, "jwid", deps).disconnect();
    watch(doc, "jwid", deps).disconnect();
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("jwid");
    warn.mockRestore();
  });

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
    expect(doc.querySelector(".jasrac-minc-mb") === panel).toBe(true);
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

  /** Pastes the Lemon work into the panel's target field; its lookup returns the fixture at once. */
  const LEMON = "d69ecd96-bb2c-461f-9762-29102d2b50a1";
  const lemonDeps: UiDeps = { ...deps, lookupWork: async () => toMbWork(mbJson("mb-work-lookup")) };
  function pasteTarget(doc: Document) {
    const input = doc.querySelector<HTMLInputElement>(".jasrac-minc-mb-ref")!;
    input.value = LEMON;
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
  }

  it("keeps the panel and its target when only a field the panel does not use changes", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", lemonDeps);
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    pasteTarget(doc);
    await flush();
    const update = panel.querySelector<HTMLButtonElement>(".jasrac-minc-mb-update")!;
    expect(update.disabled).toBe(false);
    const dd = Array.from(doc.querySelectorAll(".baseinfo--status dd")).find((e) => e.textContent!.includes("内国作品"))!;
    dd.textContent = "外国作品";
    dd.parentElement!.parentElement!.className = "";
    await flush();
    // The parser does not read the domestic/foreign status, so its changes start no recheck.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelector(".jasrac-minc-mb") === panel).toBe(true);
    expect(panel.querySelector<HTMLInputElement>(".jasrac-minc-mb-ref")!.value).toBe(LEMON);
    expect(update.disabled).toBe(false);
    observer.disconnect();
  });

  it("keeps the target and updates the relationships and the diff when the credits change", async () => {
    const doc = jwidDocument("jwid-70342415");
    const opened: string[] = [];
    const observer = watch(doc, "jwid", {
      ...lemonDeps,
      open: (url) => {
        opened.push(url);
        return {} as Window;
      },
    });
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    pasteTarget(doc);
    await flush();
    const rows = () => panel.querySelectorAll(".jasrac-minc-mb-rels tbody tr").length;
    expect(rows()).toBe(5);
    expect(panel.querySelector(".jasrac-minc-mb-diff")!.textContent).not.toContain("新人作家");
    const table = doc.querySelector("div#tab-def .PC table.detail")!;
    const row = Array.from(table.querySelectorAll("tr")).find((tr) => tr.querySelectorAll("td").length >= 3)!;
    const added = row.cloneNode(true) as HTMLTableRowElement;
    added.querySelectorAll("td")[1].textContent = "新人　作家";
    added.querySelectorAll("td")[2].textContent = "作曲";
    row.parentNode!.appendChild(added);
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelector(".jasrac-minc-mb") === panel).toBe(true);
    expect(panel.querySelector<HTMLInputElement>(".jasrac-minc-mb-ref")!.value).toBe(LEMON);
    expect(rows()).toBe(6);
    expect(panel.querySelector(".jasrac-minc-mb-diff")!.textContent).toContain("composer: 新人作家");
    panel.querySelector<HTMLButtonElement>(".jasrac-minc-mb-update")!.click();
    expect(opened.length).toBe(1);
    expect(opened[0].startsWith(`https://musicbrainz.org/work/${LEMON}/edit?`)).toBe(true);
    expect(opened[0]).toContain(encodeURIComponent("新人作家"));
    observer.disconnect();
  });

  it("aborts the queued lookup of a panel that it rebuilds for another work", async () => {
    const doc = jwidDocument("jwid-70342415");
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
    doc.querySelector(".baseinfo--code strong")!.textContent = "720-5540-5";
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelector(".jasrac-minc-mb") === old).toBe(false);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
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

  it("updates the panel in place when the host edits the title of the work", async () => {
    const doc = jwidDocument("jwid-70342415");
    const opened: string[] = [];
    const observer = watch(doc, "jwid", {
      ...deps,
      open: (url) => {
        opened.push(url);
        return {} as Window;
      },
    });
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    const text = doc.querySelector(".baseinfo--name")!.firstChild as Text;
    text.data = "ＯＴＨＥＲ";
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelector(".jasrac-minc-mb") === panel).toBe(true);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    expect(panel.querySelector(".jasrac-minc-mb-summary")!.textContent).toContain("OTHER");
    panel.querySelector<HTMLButtonElement>(".jasrac-minc-mb-create")!.click();
    expect(new URL(opened[0]).searchParams.get("edit-work.name")).toBe("OTHER");
    observer.disconnect();
  });

  it("disables Create and Update from a page change until the work is read again", async () => {
    const doc = jwidDocument("jwid-70342415");
    const opened: string[] = [];
    const observer = watch(doc, "jwid", {
      ...lemonDeps,
      open: (url) => {
        opened.push(url);
        return {} as Window;
      },
    });
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    pasteTarget(doc);
    await flush();
    const create = panel.querySelector<HTMLButtonElement>(".jasrac-minc-mb-create")!;
    const update = panel.querySelector<HTMLButtonElement>(".jasrac-minc-mb-update")!;
    const changed = panel.querySelector(".jasrac-minc-mb-page-changed")!;
    expect(create.disabled).toBe(false);
    expect(update.disabled).toBe(false);
    expect(changed.textContent).toBe("");
    (doc.querySelector(".baseinfo--name")!.firstChild as Text).data = "ＯＴＨＥＲ";
    await flush();
    expect(create.disabled).toBe(true);
    expect(update.disabled).toBe(true);
    expect(changed.textContent).toBe("Page changed, reading again…");
    expect(changed.getAttribute("role")).toBe("status");
    create.click();
    update.click();
    expect(opened).toEqual([]);
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelector(".jasrac-minc-mb") === panel).toBe(true);
    expect(create.disabled).toBe(false);
    expect(update.disabled).toBe(false);
    expect(changed.textContent).toBe("");
    create.click();
    expect(new URL(opened[0]).searchParams.get("edit-work.name")).toBe("OTHER");
    observer.disconnect();
  });

  it("drops the popup fallback link with the old title when the host edits the title", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    const panel = doc.querySelector(".jasrac-minc-mb")!;
    panel.querySelector<HTMLButtonElement>(".jasrac-minc-mb-create")!.click();
    const notice = panel.querySelector(".jasrac-minc-mb-notice")!;
    expect(new URL(notice.querySelector("a")!.href).searchParams.get("edit-work.name")).toBe("YOUTHFUL");
    (doc.querySelector(".baseinfo--name")!.firstChild as Text).data = "ＯＴＨＥＲ";
    await flush();
    expect(notice.querySelector("a") === null).toBe(true);
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(notice.querySelector("a") === null).toBe(true);
    observer.disconnect();
  });

  it("enables Create again when a page change leaves the work as it was", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    const create = doc.querySelector<HTMLButtonElement>(".jasrac-minc-mb-create")!;
    const text = doc.querySelector(".baseinfo--name")!.firstChild as Text;
    text.data += " ";
    await flush();
    expect(create.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(create.disabled).toBe(false);
    observer.disconnect();
  });

  it("adds the panel when an element on a J-WID page gets the .baseinfo--name class", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = jwidDocument("jwid-70342415");
    const name = doc.querySelector(".baseinfo--name")!;
    name.classList.remove("baseinfo--name");
    const observer = watch(doc, "jwid", deps);
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    name.classList.add("baseinfo--name");
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
    warn.mockRestore();
  });

  it("adds the panel when an element on a minc page gets the jasrac-area id", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = mincDocument("minc-25707965-N00913658");
    const area = doc.querySelector("#jasrac-area")!;
    area.removeAttribute("id");
    const observer = watch(doc, "minc", deps);
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    area.id = "jasrac-area";
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
    warn.mockRestore();
  });

  it("removes the panel when the J-WID name element loses its class", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    doc.querySelector(".baseinfo--name")!.classList.remove("baseinfo--name");
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    observer.disconnect();
  });

  it.each([
    ["jwid", () => jwidDocument("jwid-70342415")],
    ["minc", () => mincDocument("minc-25707965-N00913658")],
  ] as const)("does not recheck the %s page for changes outside the parts that the parser reads", async (site, load) => {
    const doc = load();
    const observer = watch(doc, site, deps);
    const create = doc.querySelector<HTMLButtonElement>(".jasrac-minc-mb-create")!;
    const extra = doc.createElement("section");
    doc.body.appendChild(extra);
    extra.textContent = "広告";
    extra.className = "banner";
    doc.body.classList.add("scrolled");
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(create.disabled).toBe(false);
    extra.setAttribute("data-role", "artist");
    await flush();
    expect(vi.getTimerCount()).toBe(site === "jwid" ? 1 : 0);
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
    expect(doc.querySelector(".jasrac-minc-mb") === panel).toBe(true);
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

describe("isMusicBrainz", () => {
  it("is true for musicbrainz.org and beta only", () => {
    expect(isMusicBrainz("musicbrainz.org")).toBe(true);
    expect(isMusicBrainz("beta.musicbrainz.org")).toBe(true);
    expect(isMusicBrainz("www.minc.or.jp")).toBe(false);
    expect(isMusicBrainz("evilmusicbrainz.org")).toBe(false);
  });
});

describe("watchRecent", () => {
  const A = "72b58017-692f-46ed-96de-13c9f7f5b766";
  const B = "e7c8d5ae-2d21-4544-9c80-835a977e9c41";

  it("copies the list now and on pagehide", () => {
    const win = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://musicbrainz.org/work/create" }).window as unknown as Window;
    win.localStorage.setItem("recentAutocompleteEntities", JSON.stringify({ artist: [A] }));
    const store = memoryStore();
    let now = 1000;
    watchRecent(win, store, () => now);
    expect(store.data.recentEntities).toEqual({ artist: { [A]: 1000 }, label: {} });
    win.localStorage.setItem("recentAutocompleteEntities", JSON.stringify({ artist: [B], label: [A] }));
    now = 2000;
    win.dispatchEvent(new (win as Window & typeof globalThis).Event("pagehide"));
    expect(store.data.recentEntities).toEqual({ artist: { [A]: 1000, [B]: 2000 }, label: { [A]: 2000 } });
  });

  it("survives broken JSON and a throwing localStorage", () => {
    const win = new JSDOM("", { url: "https://musicbrainz.org/" }).window as unknown as Window;
    win.localStorage.setItem("recentAutocompleteEntities", "{");
    const store = memoryStore();
    expect(() => watchRecent(win, store, () => 1)).not.toThrow();
    expect(store.data.recentEntities).toBeUndefined();
    const broken = { addEventListener: () => {}, document: { visibilityState: "visible", addEventListener: () => {} }, get localStorage(): Storage { throw new Error("denied"); } } as unknown as Window;
    expect(() => watchRecent(broken, store, () => 1)).not.toThrow();
  });
});
