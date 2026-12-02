import { createRequestQueue } from "../../../lib/musicbrainz-queue";
import { lookupWork, MbNotFound, searchByTitle, toMbWork, toWorkHit } from "../src/musicbrainz";
import { parseJwid, parseMinc } from "../src/parser";
import { enhancePage, MARKER, type UiDeps } from "../src/ui";
import { createMatchStore } from "../src/store";
import type { MbWork, WorkHit } from "../src/types";
import { jwidDocument, mbJson, memoryStore, mincDocument } from "./helpers";

const LEMON = "d69ecd96-bb2c-461f-9762-29102d2b50a1";
const lemonHit = (): WorkHit => toWorkHit((mbJson("mb-work-search-iswc") as { works: unknown[] }).works[0]);
const lemonWork = (): MbWork => toMbWork(mbJson("mb-work-lookup"));
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};

function deps(over: Partial<UiDeps> = {}) {
  const opened: string[] = [];
  const d: UiDeps = {
    version: "1.0.0",
    searchByIswc: async () => [],
    searchByTitle: async () => [],
    lookupWork: async () => lemonWork(),
    searchEntities: async () => [],
    matches: createMatchStore(memoryStore(), () => 1),
    open: (url) => {
      opened.push(url);
      return {} as Window;
    },
    ...over,
  };
  return { d, opened };
}

const q = <T extends Element>(root: ParentNode, cls: string) => root.querySelector<T>(`.jasrac-minc-mb-${cls}`)!;

describe("enhancePage", () => {
  it("places the panel after .baseinfo on J-WID and before #jasrac-area on minc", () => {
    const jw = jwidDocument("jwid-70342415");
    const panel = enhancePage(jw, parseJwid(jw)!, deps().d).element;
    expect(panel.classList.contains(MARKER)).toBe(true);
    expect(jw.querySelector(".baseinfo")!.nextElementSibling).toBe(panel);
    const mc = mincDocument("minc-70342415");
    const panel2 = enhancePage(mc, parseMinc(mc)!, deps().d).element;
    expect(mc.querySelector("#jasrac-area")!.previousElementSibling).toBe(panel2);
  });

  it("labels the target field and makes the message a polite status region", () => {
    const doc = jwidDocument("jwid-70342415");
    const panel = enhancePage(doc, parseJwid(doc)!, deps().d).element;
    const ref = q<HTMLInputElement>(panel, "ref");
    expect(ref.labels?.length).toBe(1);
    expect(ref.labels![0].textContent).toContain("MusicBrainz work");
    const status = q(panel, "status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
  });

  it("shows the summary, mapped relationships, and skipped credits", () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    info.credits.push({ source: "JASRAC", name: "誰か", role: "演奏", trust: null, society: null, note: null });
    const panel = enhancePage(doc, info, deps().d).element;
    expect(q(panel, "summary").textContent).toContain("YOUTHFUL");
    expect(q(panel, "summary").textContent).toContain("703-4241-5");
    expect(q(panel, "summary").textContent).toContain("T-102.054.195-9");
    expect(q(panel, "summary").textContent).toContain("song");
    const rows = Array.from(q(panel, "rels").querySelectorAll("tbody tr")).map((tr) => tr.textContent);
    expect(rows.length).toBe(5);
    expect(rows[0]).toContain("lyricist");
    expect(rows[0]).toContain("堀内孝太");
    expect(rows[4]).toContain("publisher");
    expect(rows[4]).toContain("日本テレビ音楽");
    expect(q(panel, "skipped").textContent).toContain("誰か");
    expect(q(panel, "skipped").textContent).toContain("not mapped");
  });

  it("does not search on creation, then searches by ISWC on click, preselects a single hit, and enables Update", async () => {
    const doc = jwidDocument("jwid-70342415");
    const calls: string[] = [];
    const { d, opened } = deps({
      searchByIswc: async (iswc) => {
        calls.push(iswc);
        return [lemonHit()];
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    await settle();
    expect(calls).toEqual([]);
    expect(q(panel, "status").textContent).toBe("");
    q<HTMLButtonElement>(panel, "search-iswc").click();
    expect(q(panel, "status").textContent).toBe("Searching MusicBrainz by ISWC…");
    await settle();
    expect(calls).toEqual(["T-102.054.195-9"]);
    const radio = q<HTMLInputElement>(panel, "picker").querySelector<HTMLInputElement>("input[type=radio]")!;
    expect(radio.checked).toBe(true);
    expect(radio.value).toBe(LEMON);
    expect(q(panel, "diff").textContent).toContain("Will add:");
    expect(q(panel, "diff").textContent).toContain("T-102.054.195-9");
    expect(q(panel, "diff").textContent).toContain("703-4241-5");
    const update = q<HTMLButtonElement>(panel, "update");
    expect(update.disabled).toBe(false);
    expect(update.textContent).toBe('Update "Lemon"');
    update.click();
    expect(opened.length).toBe(1);
    expect(opened[0].startsWith(`https://musicbrainz.org/work/${LEMON}/edit?`)).toBe(true);
    expect(opened[0]).toContain("edit-work.iswcs.1=T-102.054.195-9");
  });

  it("reports no ISWC hit, clears a pasted target on click, and hides the button when the work has no ISWC", async () => {
    const doc = jwidDocument("jwid-70342415");
    const panel = enhancePage(doc, parseJwid(doc)!, deps().d).element;
    const ref = q<HTMLInputElement>(panel, "ref");
    ref.value = LEMON;
    ref.dispatchEvent(new doc.defaultView!.Event("input"));
    await settle();
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(false);
    q<HTMLButtonElement>(panel, "search-iswc").click();
    await settle();
    expect(ref.value).toBe("");
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(true);
    expect(q(panel, "status").textContent).toBe("No work with this ISWC");
    const doc2 = jwidDocument("jwid-15233952");
    const panel2 = enhancePage(doc2, parseJwid(doc2)!, deps().d).element;
    expect(panel2.querySelector(".jasrac-minc-mb-search-iswc")).toBeNull();
    expect(q(panel2, "status").textContent).toBe("");
  });

  it("searches by title on click without preselecting, and ignores a second click while running", async () => {
    const doc = jwidDocument("jwid-15233952");
    let resolve: (h: WorkHit[]) => void = () => {};
    let calls = 0;
    const { d } = deps({
      searchByTitle: (title) => {
        calls++;
        expect(title).toBe("THE ALMIGHTY");
        return new Promise<WorkHit[]>((r) => (resolve = r));
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search").click();
    q<HTMLButtonElement>(panel, "search").click();
    expect(calls).toBe(1);
    expect(q(panel, "status").textContent).toBe("Searching MusicBrainz by title…");
    resolve([lemonHit(), { ...lemonHit(), mbid: "22222222-2222-4222-8222-222222222222", title: "Lemon (2)" }]);
    await settle();
    const radios = q(panel, "picker").querySelectorAll<HTMLInputElement>("input[type=radio]");
    expect(radios.length).toBe(2);
    expect(Array.from(radios).some((r) => r.checked)).toBe(false);
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(true);
    expect(q(panel, "picker").textContent).toContain("Lemon (2)");
  });

  it("puts the MusicBrainz link of a result next to its label, not inside it", async () => {
    const doc = jwidDocument("jwid-70342415");
    const lookups: string[] = [];
    const other = { ...lemonHit(), mbid: "22222222-2222-4222-8222-222222222222", title: "Lemon (2)" };
    const { d } = deps({
      searchByTitle: async () => [lemonHit(), other],
      lookupWork: async (mbid) => {
        lookups.push(mbid);
        return lemonWork();
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const labels = q(panel, "picker").querySelectorAll("label");
    expect(labels.length).toBe(2);
    const label = labels[1];
    const radio = label.querySelector<HTMLInputElement>("input[type=radio]")!;
    expect(radio.labels?.length).toBe(1);
    expect(label.textContent).toContain("Lemon (2)");
    expect(label.querySelector("a") === null).toBe(true);
    const link = q(panel, "picker").querySelector<HTMLAnchorElement>(`a[href="https://musicbrainz.org/work/${other.mbid}"]`)!;
    expect(link === null).toBe(false);
    expect(label.contains(link)).toBe(false);
    expect(link.closest("label") === null).toBe(true);
    expect(link.parentElement === label.parentElement).toBe(true);
    expect(link.target).toBe("_blank");
    label.click();
    await settle();
    expect(radio.checked).toBe(true);
    expect(lookups).toEqual([other.mbid]);
  });

  it("keeps the focused result in place when it is selected, and when a typed work matches it", async () => {
    const doc = jwidDocument("jwid-70342415");
    const lookups: string[] = [];
    const other = { ...lemonHit(), mbid: "22222222-2222-4222-8222-222222222222", title: "Lemon (2)" };
    const { d } = deps({
      searchByTitle: async () => [lemonHit(), other],
      lookupWork: async (mbid) => {
        lookups.push(mbid);
        return lemonWork();
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const radios = q(panel, "picker").querySelectorAll<HTMLInputElement>("input[type=radio]");
    const second = radios[1];
    second.focus();
    second.checked = true;
    second.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("change"));
    await settle();
    expect(second.isConnected).toBe(true);
    expect(second.checked).toBe(true);
    expect(doc.activeElement === second).toBe(true);
    expect(lookups).toEqual([other.mbid]);
    const ref = q<HTMLInputElement>(panel, "ref");
    ref.value = `https://musicbrainz.org/work/${LEMON}`;
    ref.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    const after = q(panel, "picker").querySelectorAll<HTMLInputElement>("input[type=radio]");
    expect(after[0] === radios[0] && after[1] === second).toBe(true);
    expect(radios[0].checked).toBe(true);
    expect(second.checked).toBe(false);
    expect(lookups).toEqual([other.mbid, LEMON]);
  });

  it("clears a selected target when a title search starts", async () => {
    const doc = jwidDocument("jwid-70342415");
    const { d } = deps({ searchByIswc: async () => [lemonHit()], searchByTitle: async () => [lemonHit()] });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search-iswc").click();
    await settle();
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(false);
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(true);
    const radio = q(panel, "picker").querySelector<HTMLInputElement>("input[type=radio]")!;
    expect(radio.checked).toBe(false);
  });

  it("accepts a pasted work URL, rejects other text, and clears the picker selection", async () => {
    const doc = jwidDocument("jwid-70342415");
    const looked: string[] = [];
    const { d } = deps({
      searchByIswc: async () => [lemonHit()],
      lookupWork: async (mbid) => {
        looked.push(mbid);
        return lemonWork();
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search-iswc").click();
    await settle();
    const input = q<HTMLInputElement>(panel, "ref");
    input.value = "not a work";
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    expect(q(panel, "status").textContent).toBe("Not a MusicBrainz work URL or MBID");
    input.value = "https://musicbrainz.org/work/33333333-3333-4333-8333-333333333333";
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    expect(looked).toEqual([LEMON, "33333333-3333-4333-8333-333333333333"]);
    const radio = q(panel, "picker").querySelector<HTMLInputElement>("input[type=radio]")!;
    expect(radio.checked).toBe(false);
  });

  it("shows Nothing to add and disables Update when the diff is empty", async () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    info.iswc = "T-924.390.287-6";
    info.jasracCode = "720-5540-5";
    info.credits = [];
    const { d } = deps({ searchByIswc: async () => [lemonHit()] });
    const panel = enhancePage(doc, info, d).element;
    q<HTMLButtonElement>(panel, "search-iswc").click();
    await settle();
    expect(q(panel, "diff").textContent).toBe("Nothing to add");
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(true);
  });

  it("shows Work not found on 404 and a Retry button on other errors", async () => {
    const doc = jwidDocument("jwid-70342415");
    let fail: Error = new MbNotFound();
    const { d } = deps({
      searchByIswc: async () => [lemonHit()],
      lookupWork: async () => {
        throw fail;
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search-iswc").click();
    await settle();
    expect(q(panel, "status").textContent).toBe("Work not found");
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(true);
    fail = new Error("MusicBrainz responded with HTTP 503");
    const input = q<HTMLInputElement>(panel, "ref");
    input.value = LEMON;
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    expect(q(panel, "status").textContent).toContain("MusicBrainz responded with HTTP 503");
    const retry = q<HTMLButtonElement>(panel, "retry");
    // The button sits right after the status region, not inside it, so it is not read out as status text.
    expect(q(panel, "status").contains(retry)).toBe(false);
    expect(q(panel, "status").nextElementSibling).toBe(retry);
    fail = new MbNotFound();
    retry.click();
    await settle();
    expect(q(panel, "status").textContent).toBe("Work not found");
  });

  it("discards a lookup result that arrives after the target changed", async () => {
    const doc = jwidDocument("jwid-70342415");
    const pending: ((w: MbWork) => void)[] = [];
    const { d } = deps({
      searchByIswc: async () => [lemonHit()],
      lookupWork: () => new Promise<MbWork>((r) => pending.push(r)),
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search-iswc").click();
    await settle();
    const input = q<HTMLInputElement>(panel, "ref");
    input.value = "33333333-3333-4333-8333-333333333333";
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    expect(pending.length).toBe(2);
    pending[0]({ ...lemonWork(), title: "STALE" });
    await settle();
    expect(q(panel, "status").textContent).toBe("Loading work…");
    expect(q<HTMLButtonElement>(panel, "update").disabled).toBe(true);
    pending[1]({ ...lemonWork(), title: "FRESH" });
    await settle();
    expect(q<HTMLButtonElement>(panel, "update").textContent).toBe('Update "FRESH"');
  });

  it("keeps Update disabled and shows the error when MusicBrainz returns no usable work", async () => {
    const lemon = mbJson("mb-work-lookup") as Record<string, unknown>;
    const bodies: [unknown, string][] = [
      [{}, "MusicBrainz returned no work for this MBID"],
      [{ ...lemon, id: "11111111-1111-4111-8111-111111111111" }, "MusicBrainz returned another work"],
      [{ ...lemon, attributes: [null, ...(lemon.attributes as unknown[])] }, "MusicBrainz returned an unreadable attributes list"],
    ];
    for (const [body, message] of bodies) {
      const doc = jwidDocument("jwid-70342415");
      const fetchFn = (async () => ({ ok: true, status: 200, json: async () => body }) as Response) as typeof fetch;
      const queue = createRequestQueue({ gap: 0 });
      const { d, opened } = deps({ lookupWork: (mbid, signal) => lookupWork(mbid, { fetchFn, queue, signal }) });
      const panel = enhancePage(doc, parseJwid(doc)!, d).element;
      const input = q<HTMLInputElement>(panel, "ref");
      input.value = LEMON;
      input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
      await settle();
      expect(q(panel, "status").textContent).toContain(message);
      const update = q<HTMLButtonElement>(panel, "update");
      expect(update.disabled).toBe(true);
      update.click();
      expect(opened).toEqual([]);
    }
  });

  it("sends a request only for the newest of several fast target changes", async () => {
    const doc = jwidDocument("jwid-70342415");
    const requested: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return { ok: true, status: 200, json: async () => mbJson("mb-work-lookup") } as Response;
    }) as typeof fetch;
    const queue = createRequestQueue({ gap: 1000, sleep: async () => {} });
    const { d } = deps({ lookupWork: (mbid, signal) => lookupWork(mbid, { fetchFn, queue, signal }) });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    const input = q<HTMLInputElement>(panel, "ref");
    for (const id of ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", LEMON]) {
      input.value = id;
      input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    }
    await settle();
    expect(requested.length).toBe(1);
    expect(requested[0]).toContain(LEMON);
    expect(q<HTMLButtonElement>(panel, "update").textContent).toContain("Update");
    expect(q(panel, "status").textContent).toBe("");
  });

  it("cancels a started request when the target is cleared and shows no abort error", async () => {
    const doc = jwidDocument("jwid-70342415");
    const signals: AbortSignal[] = [];
    const fetchFn = ((_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init!.signal!;
      signals.push(signal);
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }) as typeof fetch;
    const queue = createRequestQueue({ gap: 0 });
    const { d } = deps({ lookupWork: (mbid, signal) => lookupWork(mbid, { fetchFn, queue, signal }) });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    const input = q<HTMLInputElement>(panel, "ref");
    const Event = (doc.defaultView as Window & typeof globalThis).Event;
    input.value = LEMON;
    input.dispatchEvent(new Event("input"));
    await settle();
    expect(signals.length).toBe(1);
    expect(signals[0].aborted).toBe(false);
    input.value = "";
    input.dispatchEvent(new Event("input"));
    await settle();
    expect(signals[0].aborted).toBe(true);
    expect(q(panel, "status").textContent).toBe("");
  });

  it("shows no abort error when disposal cancels the lookup of a panel still on the page", async () => {
    const doc = jwidDocument("jwid-70342415");
    const fetchFn = ((_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init!.signal!;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }) as typeof fetch;
    const queue = createRequestQueue({ gap: 0 });
    const { d } = deps({ lookupWork: (mbid, signal) => lookupWork(mbid, { fetchFn, queue, signal }) });
    const dispose = new AbortController();
    const panel = enhancePage(doc, parseJwid(doc)!, d, dispose.signal).element;
    const input = q<HTMLInputElement>(panel, "ref");
    input.value = LEMON;
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    dispose.abort();
    await settle();
    expect(q(panel, "status").textContent).toBe("Loading work…");
  });

  it("drops a search result that arrives after the host page removed the panel", async () => {
    const doc = jwidDocument("jwid-70342415");
    const pending: ((hits: WorkHit[]) => void)[] = [];
    const lookups: string[] = [];
    const { d } = deps({
      searchByIswc: () => new Promise<WorkHit[]>((r) => pending.push(r)),
      lookupWork: async (mbid) => {
        lookups.push(mbid);
        return lemonWork();
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search-iswc").click();
    panel.remove();
    pending[0]([lemonHit()]);
    await settle();
    expect(lookups).toEqual([]);
    expect(q(panel, "picker").childElementCount).toBe(0);
    expect(q(panel, "status").textContent).toBe("Searching MusicBrainz by ISWC…");
  });

  /** A queue whose next request waits until `release` is called. */
  async function heldQueue() {
    let t = 0;
    let wake: () => void = () => {};
    const queue = createRequestQueue({ gap: 1000, now: () => t, sleep: () => new Promise<void>((r) => (wake = r)) });
    await queue(async () => {});
    const release = () => {
      t += 1000;
      wake();
    };
    return { queue, release };
  }

  function recordingFetch() {
    const requested: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return { ok: true, status: 200, json: async () => mbJson("mb-work-search-title") } as Response;
    }) as typeof fetch;
    return { requested, fetchFn };
  }

  it("does not start a held title search after its panel is removed and retired", async () => {
    const doc = jwidDocument("jwid-15233952");
    const { requested, fetchFn } = recordingFetch();
    const { queue, release } = await heldQueue();
    const { d } = deps({ searchByTitle: (title, signal) => searchByTitle(title, { fetchFn, queue, signal }) });
    const dispose = new AbortController();
    const panel = enhancePage(doc, parseJwid(doc)!, d, dispose.signal).element;
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    panel.remove();
    dispose.abort();
    release();
    await settle();
    expect(requested).toEqual([]);
    expect(q(panel, "status").textContent).toBe("Searching MusicBrainz by title…");
  });

  it("aborts a running search when a pasted target replaces it, and can search again", async () => {
    const doc = jwidDocument("jwid-15233952");
    const signals: AbortSignal[] = [];
    const { d } = deps({
      searchByTitle: (_title, signal) => {
        signals.push(signal!);
        return new Promise<WorkHit[]>(() => {});
      },
    });
    const panel = enhancePage(doc, parseJwid(doc)!, d).element;
    q<HTMLButtonElement>(panel, "search").click();
    expect(signals.length).toBe(1);
    const input = q<HTMLInputElement>(panel, "ref");
    input.value = LEMON;
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    expect(signals[0].aborted).toBe(true);
    q<HTMLButtonElement>(panel, "search").click();
    expect(signals.length).toBe(2);
    expect(signals[1].aborted).toBe(false);
  });

  it("aborts a pending title search and drops its result when an update changes the title", async () => {
    const doc = jwidDocument("jwid-15233952");
    const info = parseJwid(doc)!;
    const signals: AbortSignal[] = [];
    let resolve: (h: WorkHit[]) => void = () => {};
    const { d } = deps({
      searchByTitle: (_title, signal) => {
        signals.push(signal!);
        return new Promise<WorkHit[]>((r) => (resolve = r));
      },
    });
    const panel = enhancePage(doc, info, d);
    q<HTMLButtonElement>(panel.element, "search").click();
    expect(signals.length).toBe(1);
    panel.update({ ...info, title: "OTHER" });
    expect(signals[0].aborted).toBe(true);
    expect(q(panel.element, "status").textContent).toBe("");
    resolve([lemonHit()]);
    await settle();
    expect(q(panel.element, "picker").querySelectorAll("input[type=radio]").length).toBe(0);
    q<HTMLButtonElement>(panel.element, "search").click();
    expect(signals.length).toBe(2);
  });

  it("keeps a pending title search when an update leaves the normalized title the same", () => {
    const doc = jwidDocument("jwid-15233952");
    const info = parseJwid(doc)!;
    const signals: AbortSignal[] = [];
    const { d } = deps({
      searchByTitle: (_title, signal) => {
        signals.push(signal!);
        return new Promise<WorkHit[]>(() => {});
      },
    });
    const panel = enhancePage(doc, info, d);
    q<HTMLButtonElement>(panel.element, "search").click();
    panel.update({ ...info, title: `${info.title}　` });
    expect(signals[0].aborted).toBe(false);
    expect(q(panel.element, "status").textContent).toBe("Searching MusicBrainz by title…");
  });

  it("clears title results when an update changes the title, but keeps the chosen target", async () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    const other = { ...lemonHit(), mbid: "22222222-2222-4222-8222-222222222222", title: "Lemon (2)" };
    const { d } = deps({ searchByTitle: async () => [lemonHit(), other] });
    const panel = enhancePage(doc, info, d);
    q<HTMLButtonElement>(panel.element, "search").click();
    await settle();
    const radio = q(panel.element, "picker").querySelector<HTMLInputElement>("input[type=radio]")!;
    radio.checked = true;
    radio.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("change"));
    await settle();
    const update = q<HTMLButtonElement>(panel.element, "update");
    expect(update.disabled).toBe(false);
    panel.update({ ...info, title: "OTHER" });
    expect(q(panel.element, "picker").querySelectorAll("input[type=radio]").length).toBe(0);
    expect(update.disabled).toBe(false);
    expect(update.textContent).toBe('Update "Lemon"');
  });

  it("clears the no-title-hit message when an update changes the title", async () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    const panel = enhancePage(doc, info, deps().d);
    q<HTMLButtonElement>(panel.element, "search").click();
    await settle();
    expect(q(panel.element, "status").textContent).toBe("No work with this title");
    panel.update({ ...info, title: "OTHER" });
    expect(q(panel.element, "status").textContent).toBe("");
  });

  it("keeps ISWC results when an update changes the title", async () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    const other = { ...lemonHit(), mbid: "22222222-2222-4222-8222-222222222222", title: "Lemon (2)" };
    const { d } = deps({ searchByIswc: async () => [lemonHit(), other] });
    const panel = enhancePage(doc, info, d);
    q<HTMLButtonElement>(panel.element, "search-iswc").click();
    await settle();
    expect(q(panel.element, "picker").querySelectorAll("input[type=radio]").length).toBe(2);
    panel.update({ ...info, title: "OTHER" });
    expect(q(panel.element, "picker").querySelectorAll("input[type=radio]").length).toBe(2);
  });

  it("creates with a seeded URL and shows a link when the popup is blocked", () => {
    const doc = mincDocument("minc-25707965-N00913658");
    const { d, opened } = deps({ open: () => null });
    const panel = enhancePage(doc, parseMinc(doc)!, d).element;
    q<HTMLButtonElement>(panel, "create").click();
    expect(opened.length).toBe(0);
    const link = q(panel, "notice").querySelector("a")!;
    expect(link.textContent).toBe("Popup blocked, open this link");
    expect(link.href.startsWith("https://musicbrainz.org/work/create?")).toBe(true);
    expect(link.href).toContain("edit-work.attributes.1.value=N00913658");
    expect(link.target).toBe("_blank");
  });

  it("removes the popup fallback link when the page changes, the info is updated, or the target changes", async () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    const { d } = deps({ open: () => null });
    const panel = enhancePage(doc, info, d);
    const notice = q(panel.element, "notice");
    const block = () => {
      q<HTMLButtonElement>(panel.element, "create").click();
      expect(notice.querySelector("a") === null).toBe(false);
    };
    block();
    panel.setPageChanged(true);
    expect(notice.querySelector("a") === null).toBe(true);
    panel.setPageChanged(false);
    block();
    panel.update({ ...info, title: "ＯＴＨＥＲ" });
    expect(notice.querySelector("a") === null).toBe(true);
    const input = q<HTMLInputElement>(panel.element, "ref");
    input.value = LEMON;
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    q<HTMLButtonElement>(panel.element, "update").click();
    expect(notice.querySelector("a")!.href).toContain(`/work/${LEMON}/edit?`);
    input.value = "";
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    expect(notice.querySelector("a") === null).toBe(true);
  });

  it("toggles Update for a page change without rebuilding the preview", async () => {
    const doc = jwidDocument("jwid-70342415");
    const panel = enhancePage(doc, parseJwid(doc)!, deps().d);
    const input = q<HTMLInputElement>(panel.element, "ref");
    input.value = LEMON;
    input.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event("input"));
    await settle();
    const diffBox = q(panel.element, "diff");
    const update = q<HTMLButtonElement>(panel.element, "update");
    const preview = diffBox.firstElementChild;
    expect(diffBox.textContent).toContain("Will add:");
    expect(update.disabled).toBe(false);
    panel.setPageChanged(true);
    expect(update.disabled).toBe(true);
    expect(update.textContent).toBe('Update "Lemon"');
    expect(diffBox.firstElementChild === preview).toBe(true);
    panel.setPageChanged(false);
    expect(update.disabled).toBe(false);
    expect(diffBox.firstElementChild === preview).toBe(true);
  });

  it("tells when the edit note was shortened", () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    info.artists = Array.from({ length: 10 }, (_, i) => `名前${i}`.repeat(300));
    const { d, opened } = deps();
    const panel = enhancePage(doc, info, d).element;
    q<HTMLButtonElement>(panel, "create").click();
    expect(opened[0].length).toBeLessThanOrEqual(8000);
    expect(q(panel, "notice").textContent).toBe("Edit note shortened: artists");
  });

  it("does not open an oversized URL and says why", () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    info.credits = Array.from({ length: 60 }, (_, i) => ({
      source: "JASRAC" as const,
      name: `作詞家${i}`.repeat(20),
      role: "作詞",
      trust: null,
      society: null,
      note: null,
    }));
    const { d, opened } = deps();
    const panel = enhancePage(doc, info, d).element;
    q<HTMLButtonElement>(panel, "create").click();
    expect(opened).toEqual([]);
    const text = q(panel, "notice").textContent!;
    expect(text).toMatch(/^Not opened: the MusicBrainz URL would be \d+ characters, over the 8000 limit/);
    expect(q(panel, "notice").querySelector("a")).toBeNull();
    expect(q(panel, "rels").querySelectorAll("tbody tr").length).toBe(60);
  });

  it("lists relationships with other attributes on MusicBrainz apart and does not seed them", async () => {
    const doc = jwidDocument("jwid-70342415");
    const info = parseJwid(doc)!;
    info.credits = [
      { source: "JASRAC", name: "米津　玄師", role: "補詞", trust: null, society: null, note: null },
      { source: "JASRAC", name: "日音　株式会社", role: "サブ出版", trust: null, society: null, note: null },
      { source: "JASRAC", name: "ホリプロ", role: "出版者", trust: null, society: null, note: null },
    ];
    const { d, opened } = deps({ searchByIswc: async () => [lemonHit()] });
    const panel = enhancePage(doc, info, d).element;
    q<HTMLButtonElement>(panel, "search-iswc").click();
    await settle();
    const items = Array.from(q(panel, "mismatch").querySelectorAll("li")).map((li) => li.textContent);
    expect(items).toEqual([
      "additional lyricist: 米津玄師 (MusicBrainz has lyricist)",
      "sub-publisher: 日音 (MusicBrainz has publisher)",
    ]);
    expect(q(panel, "mismatch").textContent).toContain("Not added");
    const willAdd = q(panel, "diff").querySelector("ul")!.textContent;
    expect(willAdd).toContain("publisher: ホリプロ");
    expect(willAdd).not.toContain("米津玄師");
    q<HTMLButtonElement>(panel, "update").click();
    const p = new URL(opened[0]).searchParams;
    expect(Array.from(p.keys()).filter((k) => /^rels\.\d+\.target$/.test(k)).map((k) => p.get(k))).toEqual(["ホリプロ"]);
  });
});
