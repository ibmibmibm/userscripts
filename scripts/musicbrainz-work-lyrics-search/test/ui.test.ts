import { enhancePage, MARKER, NAME_INPUT, type UiDeps } from "../src/ui";
import type { PageInfo, Site, WorkCredits, WorkPeople } from "../src/types";
import { kashinavi } from "../src/sites/kashinavi";
import { createDocument, editDocument, fixtureHtml } from "./helpers";

const MBID = "d2364f4b-3c9a-4698-af3e-0ec10eb52cf8";
const editInfo: PageInfo = { kind: "edit", mbid: MBID, title: "Lemon" };
const createInfo: PageInfo = { kind: "create", mbid: null, title: "" };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 8; i++) await tick();
};
const q = <T extends Element>(root: ParentNode, cls: string) => root.querySelector<T>(`.${MARKER}-${cls}`)!;
const qa = (root: ParentNode, cls: string) => Array.from(root.querySelectorAll(`.${MARKER}-${cls}`));

/** Types into a panel field the way a user does: a new value and an input event. */
function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new input.ownerDocument.defaultView!.Event("input", { bubbles: true }));
}

const siteA: Site = {
  id: "a",
  name: "Site A",
  origin: "https://a.invalid",
  buildUrl: (qq) => `https://a.invalid/s?t=${encodeURIComponent(qq.title)}&ar=${encodeURIComponent(qq.artist)}`,
  parse: (doc, origin) =>
    Array.from(doc.querySelectorAll("li")).map((li) => ({
      url: `${origin}${li.getAttribute("data-url")}`,
      title: li.getAttribute("data-title") ?? "",
      artist: li.getAttribute("data-artist") ?? "",
      lyricist: li.getAttribute("data-lyricist") ?? "",
      composer: "",
    })),
};
const siteB: Site = { ...siteA, id: "b", name: "Site B", origin: "https://b.invalid", buildUrl: () => "https://b.invalid/s" };

const PAGE_A = `<ul>
<li data-url="/1" data-title="Lemonade" data-artist="aespa"></li>
<li data-url="/2" data-title="Lemon" data-artist="米津玄師" data-lyricist="米津玄師"></li>
<li data-url="/3" data-title="Lemon" data-artist="島津亜矢"></li>
</ul>`;

function deps(over: Partial<UiDeps> = {}) {
  const fetched: string[] = [];
  const added: string[] = [];
  const d: UiDeps = {
    version: "1.0.0",
    sites: [siteA, siteB],
    fetchText: async (url) => {
      fetched.push(url);
      return url.startsWith("https://a.invalid") ? PAGE_A : "<ul></ul>";
    },
    lookupPeople: async () => ({ artist: "米津玄師", lyricist: "米津玄師", composer: "米津玄師" }),
    readLinks: () => ({ has: () => false }),
    addLink: async (url) => {
      added.push(url);
      return "added";
    },
    ...over,
  };
  return { d, fetched, added };
}

describe("enhancePage", () => {
  it("inserts the panel after the External links fieldset and returns null without it", () => {
    const doc = editDocument();
    const panel = enhancePage(doc, editInfo, deps().d)!;
    expect(panel.classList.contains(MARKER)).toBe(true);
    expect(panel.tagName).toBe("FIELDSET");
    const legends = Array.from(doc.querySelectorAll("fieldset > legend")).map((l) => l.textContent);
    expect(legends.indexOf("External links") + 1).toBe(legends.findIndex((t) => t!.startsWith("Lyrics search")));
    expect(q(panel, "legend").textContent).toBe("Lyrics search (1.0.0)");
    const doc2 = editDocument();
    doc2.querySelector("#external-links-editor")!.closest("fieldset")!.remove();
    expect(enhancePage(doc2, editInfo, deps().d)).toBeNull();
  });

  it("gives each field a row of its own: a label bound to its input, sized by the panel stylesheet", () => {
    const doc = editDocument();
    const panel = enhancePage(doc, editInfo, deps().d)!;
    const style = doc.getElementById(`${MARKER}-style`)!;
    expect(style.tagName).toBe("STYLE");
    expect(style.parentElement === doc.head).toBe(true);
    expect(panel.querySelector("style")).toBeNull();
    expect(panel.firstElementChild!.tagName).toBe("LEGEND");
    expect(style.textContent).toContain(`fieldset.${MARKER} .${MARKER}-fields`);
    expect(style.textContent).toContain("display: grid");
    const fields = Array.from(q(panel, "fields").children);
    expect(fields.map((e) => e.tagName)).toEqual(["LABEL", "INPUT", "LABEL", "INPUT", "LABEL", "INPUT", "LABEL", "INPUT"]);
    expect(fields.filter((e) => e.tagName === "LABEL").map((e) => e.textContent)).toEqual(["Title:", "Artist:", "Lyricist:", "Composer:"]);
    for (let i = 0; i < fields.length; i += 2) {
      const id = (fields[i] as HTMLLabelElement).htmlFor;
      expect(id).toBe((fields[i + 1] as HTMLInputElement).id);
      expect(doc.getElementById(id)).toBe(fields[i + 1]);
    }
    expect(panel.querySelectorAll("[style]").length).toBe(0);
  });

  it("installs the stylesheet in the head once, with every rule scoped to the panel", () => {
    const doc = editDocument();
    enhancePage(doc, editInfo, deps().d);
    enhancePage(doc, editInfo, deps().d);
    const styles = doc.querySelectorAll(`#${MARKER}-style`);
    expect(styles.length).toBe(1);
    const sheet = (styles[0] as HTMLStyleElement).sheet!;
    expect(sheet.cssRules.length).toBeGreaterThan(0);
    for (const rule of Array.from(sheet.cssRules)) {
      for (const selector of (rule as CSSStyleRule).selectorText.split(",")) expect(selector.trim().startsWith(`fieldset.${MARKER} `)).toBe(true);
    }
  });

  it("prefills the title at once and the people after the lookup, without overwriting typed text", async () => {
    const doc = editDocument();
    let resolvePeople: (p: { artist: string; lyricist: string; composer: string }) => void = () => {};
    const { d } = deps({ lookupPeople: () => new Promise((r) => (resolvePeople = r)) });
    const panel = enhancePage(doc, editInfo, d)!;
    expect(q<HTMLInputElement>(panel, "title").value).toBe("Lemon");
    expect(q(panel, "status").textContent).toBe("Looking up MusicBrainz…");
    expect(q(panel, "status").getAttribute("role")).toBe("status");
    expect(q(panel, "status").getAttribute("aria-live")).toBe("polite");
    q<HTMLInputElement>(panel, "artist").value = "typed";
    resolvePeople({ artist: "米津玄師", lyricist: "L", composer: "C" });
    await settle();
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("typed");
    expect(q<HTMLInputElement>(panel, "lyricist").value).toBe("L");
    expect(q<HTMLInputElement>(panel, "composer").value).toBe("C");
    expect(q(panel, "status").textContent).toBe("");
  });

  it("fills the work credits when the work request returns and shows the artist as pending until the recordings are read", async () => {
    const doc = editDocument();
    let onWork: (c: WorkCredits) => void = () => {};
    let resolvePeople: (p: WorkPeople) => void = () => {};
    const { d } = deps({
      lookupPeople: (_mbid, cb) =>
        new Promise((r) => {
          onWork = cb;
          resolvePeople = r;
        }),
    });
    const panel = enhancePage(doc, { ...editInfo, title: "" }, d)!;
    const artist = q<HTMLInputElement>(panel, "artist");
    onWork({ title: "Lemon", lyricist: "L", composer: "C" });
    expect(q<HTMLInputElement>(panel, "title").value).toBe("Lemon");
    expect(q<HTMLInputElement>(panel, "lyricist").value).toBe("L");
    expect(q<HTMLInputElement>(panel, "composer").value).toBe("C");
    expect(q<HTMLAnchorElement>(panel, "musixmatch").href).toBe("https://www.musixmatch.com/search?query=Lemon");
    expect(q(panel, "status").textContent).toBe("Looking up the artist in the recordings…");
    expect(artist.placeholder).toBe("Looking up…");
    expect(artist.getAttribute("aria-busy")).toBe("true");
    resolvePeople({ artist: "米津玄師", lyricist: "L", composer: "C" });
    await settle();
    expect(artist.value).toBe("米津玄師");
    expect(artist.placeholder).toBe("");
    expect(artist.hasAttribute("aria-busy")).toBe(false);
    expect(q(panel, "status").textContent).toBe("");
  });

  it("does not overwrite a typed title or typed credits with the work credits", async () => {
    const doc = editDocument();
    const { d } = deps({
      lookupPeople: async (_mbid, onWork) => {
        onWork({ title: "Other", lyricist: "L", composer: "C" });
        return { artist: "A", lyricist: "L", composer: "C" };
      },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    expect(q<HTMLInputElement>(panel, "title").value).toBe("Lemon");
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("A");
  });

  it("clears the pending artist when the lookup fails", async () => {
    const doc = editDocument();
    const { d } = deps({
      lookupPeople: async (_mbid, onWork) => {
        onWork({ title: "Lemon", lyricist: "L", composer: "C" });
        throw new Error("HTTP 503");
      },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    const artist = q<HTMLInputElement>(panel, "artist");
    expect(artist.placeholder).toBe("");
    expect(artist.hasAttribute("aria-busy")).toBe(false);
    expect(q(panel, "status").textContent).toBe("MusicBrainz lookup failed: HTTP 503");
  });

  it("reports a failed lookup with a Retry lookup button and does no lookup on the create page", async () => {
    const doc = editDocument();
    let fail = true;
    const { d } = deps({
      lookupPeople: async () => {
        if (fail) throw new Error("HTTP 503");
        return { artist: "A", lyricist: "L", composer: "C" };
      },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(true);
    await settle();
    expect(q(panel, "status").textContent).toBe("MusicBrainz lookup failed: HTTP 503");
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(false);
    fail = false;
    q<HTMLInputElement>(panel, "artist").value = "typed";
    q<HTMLButtonElement>(panel, "lookup-retry").click();
    expect(q(panel, "status").textContent).toBe("Looking up MusicBrainz…");
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(true);
    await settle();
    expect(q(panel, "status").textContent).toBe("");
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("typed");
    expect(q<HTMLInputElement>(panel, "lyricist").value).toBe("L");
    expect(q<HTMLInputElement>(panel, "composer").value).toBe("C");
    let called = false;
    const panel2 = enhancePage(createDocument(), createInfo, deps({ lookupPeople: async () => ((called = true), { artist: "", lyricist: "", composer: "" }) }).d)!;
    await settle();
    expect(called).toBe(false);
    expect(q<HTMLInputElement>(panel2, "title").value).toBe("");
    expect(q(panel2, "status").textContent).toBe("");
  });

  it("keeps the panel title in step with the work name field until the user types in the panel title", async () => {
    const doc = createDocument();
    const { d, fetched } = deps();
    const panel = enhancePage(doc, createInfo, d)!;
    const name = doc.querySelector<HTMLInputElement>(NAME_INPUT)!;
    const title = q<HTMLInputElement>(panel, "title");
    expect(title.value).toBe("");
    typeInto(name, "Lemon");
    expect(title.value).toBe("Lemon");
    expect(q<HTMLAnchorElement>(panel, "musixmatch").href).toBe("https://www.musixmatch.com/search?query=Lemon");
    // A guess-case button changes the value and reports a change event.
    name.value = "LEMON";
    name.dispatchEvent(new doc.defaultView!.Event("change", { bubbles: true }));
    expect(title.value).toBe("LEMON");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=LEMON&ar=");
    typeInto(title, "Lemon (live)");
    typeInto(name, "Lemonade");
    expect(title.value).toBe("Lemon (live)");
  });

  it("keeps a panel title the user cleared blank when the work name changes", () => {
    const doc = editDocument();
    const panel = enhancePage(doc, editInfo, deps().d)!;
    const title = q<HTMLInputElement>(panel, "title");
    typeInto(title, "");
    typeInto(doc.querySelector<HTMLInputElement>(NAME_INPUT)!, "Other");
    expect(title.value).toBe("");
  });

  it("keeps the Musixmatch link in step with title and artist", async () => {
    const doc = editDocument();
    const panel = enhancePage(doc, editInfo, deps().d)!;
    await settle();
    const link = q<HTMLAnchorElement>(panel, "musixmatch");
    expect(link.target).toBe("_blank");
    expect(link.href).toBe("https://www.musixmatch.com/search?query=Lemon%20%E7%B1%B3%E6%B4%A5%E7%8E%84%E5%B8%AB");
    const artist = q<HTMLInputElement>(panel, "artist");
    artist.value = "";
    artist.dispatchEvent(new doc.defaultView!.Event("input"));
    expect(link.href).toBe("https://www.musixmatch.com/search?query=Lemon");
  });

  it("leaves an artist field with alternatives out of the site query and the Musixmatch link, but still ranks with it", async () => {
    const doc = editDocument();
    const { d, fetched } = deps({ lookupPeople: async () => ({ artist: "aespa / 米津玄師", lyricist: "", composer: "" }) });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    expect(q<HTMLAnchorElement>(panel, "musixmatch").href).toBe("https://www.musixmatch.com/search?query=Lemon");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=");
    expect(qa(panel, "hit").map((b) => b.textContent)).toEqual(["Lemon", "米津玄師", "aespa", "Lemon"]);
  });

  it("ranks with a sampled single artist but sends it to no site until the user changes it", async () => {
    const doc = editDocument();
    const { d, fetched } = deps({ lookupPeople: async () => ({ artist: "米津玄師", lyricist: "", composer: "", artistSampled: true }) });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("米津玄師");
    expect(q<HTMLAnchorElement>(panel, "musixmatch").href).toBe("https://www.musixmatch.com/search?query=Lemon");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=");
    const rows = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row");
    expect(qa(rows[0], "hit").map((h) => h.textContent)).toEqual(["Lemon", "米津玄師"]);
    typeInto(q<HTMLInputElement>(panel, "artist"), "島津亜矢");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[2]).toBe("https://a.invalid/s?t=Lemon&ar=%E5%B3%B6%E6%B4%A5%E4%BA%9C%E7%9F%A2");
  });

  it("keeps the people of an incomplete lookup, sends the partial artist to no site, and retries for the rest", async () => {
    const doc = editDocument();
    let complete = false;
    const { d, fetched } = deps({
      lookupPeople: async () =>
        complete
          ? { artist: "米津玄師 / 島津亜矢", lyricist: "L", composer: "C" }
          : { artist: "米津玄師", lyricist: "L", composer: "C", artistIncomplete: true, artistError: "HTTP 503" },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("米津玄師");
    expect(q<HTMLInputElement>(panel, "lyricist").value).toBe("L");
    expect(q<HTMLInputElement>(panel, "composer").value).toBe("C");
    expect(q(panel, "status").textContent).toBe("Some recordings could not be read, the artist list is incomplete: HTTP 503");
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(false);
    expect(q<HTMLAnchorElement>(panel, "musixmatch").href).toBe("https://www.musixmatch.com/search?query=Lemon");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=");
    complete = true;
    q<HTMLButtonElement>(panel, "lookup-retry").click();
    await settle();
    expect(q(panel, "status").textContent).toBe("");
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(true);
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("米津玄師 / 島津亜矢");
    expect(q<HTMLInputElement>(panel, "lyricist").value).toBe("L");
  });

  it("keeps the partial artist when a retry fails on an earlier recordings page, and replaces it when one completes", async () => {
    const doc = editDocument();
    const answers = [
      { artist: "A / B", lyricist: "L", composer: "C", artistIncomplete: true, artistError: "HTTP 503", artistPages: 2 },
      { artist: "", lyricist: "L", composer: "C", artistIncomplete: true, artistError: "HTTP 502", artistPages: 0 },
      { artist: "A / B / D", lyricist: "L", composer: "C" },
    ];
    const { d, fetched } = deps({ lookupPeople: async () => answers.shift()! });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("A / B");
    q<HTMLButtonElement>(panel, "lookup-retry").click();
    await settle();
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("A / B");
    expect(q(panel, "status").textContent).toBe("Some recordings could not be read, the artist list is incomplete: HTTP 502");
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(false);
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=");
    q<HTMLButtonElement>(panel, "lookup-retry").click();
    await settle();
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("A / B / D");
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(true);
  });

  it("keeps an artist the user typed when the retry of an incomplete lookup completes", async () => {
    const doc = editDocument();
    let complete = false;
    const { d, fetched } = deps({
      lookupPeople: async () =>
        complete ? { artist: "A / B", lyricist: "L", composer: "C" } : { artist: "A", lyricist: "L", composer: "C", artistIncomplete: true, artistError: "HTTP 503" },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    typeInto(q<HTMLInputElement>(panel, "artist"), "米津玄師");
    complete = true;
    q<HTMLButtonElement>(panel, "lookup-retry").click();
    await settle();
    expect(q<HTMLInputElement>(panel, "artist").value).toBe("米津玄師");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=%E7%B1%B3%E6%B4%A5%E7%8E%84%E5%B8%AB");
  });

  it("keeps an artist the user cleared blank when the retry of an incomplete lookup completes", async () => {
    const doc = editDocument();
    let complete = false;
    const { d, fetched } = deps({
      lookupPeople: async () =>
        complete ? { artist: "A / B", lyricist: "L", composer: "C" } : { artist: "A", lyricist: "L", composer: "C", artistIncomplete: true, artistError: "HTTP 503" },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    const artist = q<HTMLInputElement>(panel, "artist");
    expect(artist.value).toBe("A");
    complete = true;
    q<HTMLButtonElement>(panel, "lookup-retry").click();
    typeInto(artist, "");
    await settle();
    expect(artist.value).toBe("");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=");
  });

  it("keeps a field the user cleared blank when the work credits and the people arrive", async () => {
    const doc = editDocument();
    let onWork: (c: WorkCredits) => void = () => {};
    let resolvePeople: (p: WorkPeople) => void = () => {};
    const { d } = deps({
      lookupPeople: (_mbid, cb) =>
        new Promise((r) => {
          onWork = cb;
          resolvePeople = r;
        }),
    });
    const panel = enhancePage(doc, editInfo, d)!;
    const field = (f: string) => q<HTMLInputElement>(panel, f);
    typeInto(field("title"), "");
    typeInto(field("lyricist"), "x");
    typeInto(field("lyricist"), "");
    typeInto(field("artist"), "");
    onWork({ title: "Other", lyricist: "L", composer: "C" });
    expect(field("title").value).toBe("");
    expect(field("lyricist").value).toBe("");
    expect(field("composer").value).toBe("C");
    resolvePeople({ artist: "米津玄師", lyricist: "L2", composer: "C2" });
    await settle();
    expect(field("title").value).toBe("");
    expect(field("lyricist").value).toBe("");
    expect(field("artist").value).toBe("");
    expect(field("composer").value).toBe("C");
  });

  it("keeps a credit the user cleared after the early work-credit fill blank when the people arrive", async () => {
    const doc = editDocument();
    let onWork: (c: WorkCredits) => void = () => {};
    let resolvePeople: (p: WorkPeople) => void = () => {};
    const { d } = deps({
      lookupPeople: (_mbid, cb) =>
        new Promise((r) => {
          onWork = cb;
          resolvePeople = r;
        }),
    });
    const panel = enhancePage(doc, editInfo, d)!;
    onWork({ title: "Lemon", lyricist: "L", composer: "C" });
    typeInto(q<HTMLInputElement>(panel, "composer"), "");
    resolvePeople({ artist: "A", lyricist: "L", composer: "C" });
    await settle();
    expect(q<HTMLInputElement>(panel, "composer").value).toBe("");
    expect(q<HTMLInputElement>(panel, "lyricist").value).toBe("L");
  });

  it("sends a sampled artist to the sites once the user has typed it, also when the text is the prefilled one again", async () => {
    const doc = editDocument();
    const { d, fetched } = deps({ lookupPeople: async () => ({ artist: "米津玄師", lyricist: "", composer: "", artistSampled: true }) });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    const artist = q<HTMLInputElement>(panel, "artist");
    typeInto(artist, "米津");
    typeInto(artist, "米津玄師");
    expect(q<HTMLAnchorElement>(panel, "musixmatch").href).toBe("https://www.musixmatch.com/search?query=Lemon%20%E7%B1%B3%E6%B4%A5%E7%8E%84%E5%B8%AB");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=%E7%B1%B3%E6%B4%A5%E7%8E%84%E5%B8%AB");
  });

  it("keeps an artist the user typed back to the partial value when a retry completes", async () => {
    const doc = editDocument();
    let complete = false;
    const { d, fetched } = deps({
      lookupPeople: async () =>
        complete ? { artist: "A / B", lyricist: "L", composer: "C" } : { artist: "A", lyricist: "L", composer: "C", artistIncomplete: true, artistError: "HTTP 503" },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    const artist = q<HTMLInputElement>(panel, "artist");
    typeInto(artist, "");
    typeInto(artist, "A");
    complete = true;
    q<HTMLButtonElement>(panel, "lookup-retry").click();
    await settle();
    expect(artist.value).toBe("A");
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(fetched[0]).toBe("https://a.invalid/s?t=Lemon&ar=A");
  });

  it("searches every site with the current fields, ranks rows, and marks matched fields", async () => {
    const doc = editDocument();
    const { d, fetched } = deps();
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLInputElement>(panel, "composer").value = "";
    q<HTMLButtonElement>(panel, "search").click();
    expect(qa(panel, "site-status").map((s) => s.textContent)).toEqual(["Searching…", "Searching…"]);
    for (const s of qa(panel, "site-status")) {
      expect(s.getAttribute("role")).toBe("status");
      expect(s.getAttribute("aria-live")).toBe("polite");
    }
    await settle();
    expect(fetched).toEqual(["https://a.invalid/s?t=Lemon&ar=%E7%B1%B3%E6%B4%A5%E7%8E%84%E5%B8%AB", "https://b.invalid/s"]);
    const siteEl = panel.querySelector(`.${MARKER}-site[data-site="a"]`)!;
    expect(q(siteEl, "site-status").textContent).toBe("3 results");
    const rows = qa(siteEl, "row");
    expect(rows.map((r) => q<HTMLAnchorElement>(r, "link").href)).toEqual(["https://a.invalid/2", "https://a.invalid/3", "https://a.invalid/1"]);
    expect(rows[0].textContent).toContain("Lemon");
    expect(rows[0].textContent).toContain("米津玄師");
    expect(qa(rows[0], "hit").map((h) => h.textContent)).toEqual(["Lemon", "米津玄師", "米津玄師"]);
    expect(qa(rows[1], "hit").map((h) => h.textContent)).toEqual(["Lemon"]);
    expect(qa(rows[2], "hit").length).toBe(0);
    expect(q<HTMLAnchorElement>(rows[0], "link").target).toBe("_blank");
    expect(q<HTMLAnchorElement>(rows[0], "link").rel).toBe("noreferrer");
    const siteB2 = panel.querySelector(`.${MARKER}-site[data-site="b"]`)!;
    expect(q(siteB2, "site-status").textContent).toBe("No results");
  });

  it("passes the site's charset, emptyStatus and headers to fetchText and shows No results for an empty body", async () => {
    const doc = editDocument();
    const args: unknown[][] = [];
    const siteC: Site = { ...siteA, id: "c", name: "Site C", charset: "shift_jis", emptyStatus: 404, headers: { Referer: "https://a.invalid/" } };
    const { d } = deps({ sites: [siteC], fetchText: async (...a) => ((args.push(a), "")) });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(args).toEqual([["https://a.invalid/s?t=Lemon&ar=%E7%B1%B3%E6%B4%A5%E7%8E%84%E5%B8%AB", "shift_jis", 404, { Referer: "https://a.invalid/" }]]);
    expect(q(panel, "site-status").textContent).toBe("No results");
  });

  it("searches on Enter in a panel field instead of submitting the work edit form", async () => {
    const doc = editDocument();
    const { d, fetched } = deps();
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    const form = doc.querySelector("form")!;
    expect(form.contains(panel)).toBe(true);
    let submits = 0;
    form.addEventListener("submit", (e) => {
      submits += 1;
      e.preventDefault();
    });
    const requestSubmit = vi.spyOn(form, "requestSubmit");
    const win = doc.defaultView!;
    for (const f of ["title", "artist", "lyricist", "composer"]) {
      fetched.length = 0;
      const enter = new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      q<HTMLInputElement>(panel, f).dispatchEvent(enter);
      expect(enter.defaultPrevented).toBe(true);
      await settle();
      expect(fetched.length).toBe(2);
    }
    expect(submits).toBe(0);
    expect(requestSubmit).not.toHaveBeenCalled();
  });

  it("does not search again on a held-down Enter, but still blocks the form submit", async () => {
    const doc = editDocument();
    const { d, fetched } = deps();
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    const win = doc.defaultView!;
    for (let i = 0; i < 3; i++) {
      const e = new win.KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
      q<HTMLInputElement>(panel, "title").dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
      await settle();
    }
    expect(fetched).toEqual([]);
  });

  it("leaves an Enter that confirms an IME composition alone", async () => {
    const doc = editDocument();
    const { d, fetched } = deps();
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    const win = doc.defaultView!;
    const composing = [
      new win.KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
      new win.KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }),
    ];
    for (const e of composing) {
      q<HTMLInputElement>(panel, "title").dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
    await settle();
    expect(fetched).toEqual([]);
  });

  it("says No results parsed for a long page without rows and ignores clicks while searching", async () => {
    const doc = editDocument();
    let count = 0;
    const { d } = deps({ fetchText: async () => ((count += 1), "<p>" + "x".repeat(1200) + "</p>") });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(count).toBe(2);
    expect(qa(panel, "site-status").map((s) => s.textContent)).toEqual(["No results parsed", "No results parsed"]);
  });

  it("says No results for a long page that the site recognizes as its no-hit page", async () => {
    const doc = editDocument();
    const siteC: Site = { ...siteA, id: "c", name: "Site C", noHits: (d) => d.querySelector(".none") !== null };
    const long = "<p>" + "x".repeat(1200) + "</p>";
    const { d } = deps({ sites: [siteC, siteA], fetchText: async () => `${long}<p class="none">No hits</p>` });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(qa(panel, "site-status").map((s) => s.textContent)).toEqual(["No results", "No results parsed"]);
  });

  it("shows the KashiNavi no-hit page as No results", async () => {
    const doc = editDocument();
    const { d } = deps({ sites: [kashinavi], fetchText: async () => fixtureHtml("kashinavi-empty") });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(q(panel, "site-status").textContent).toBe("No results");
  });

  it("shows Request failed with a Retry button that searches that site again", async () => {
    const doc = editDocument();
    let fail = true;
    const { d } = deps({
      fetchText: async (url) => {
        if (url.startsWith("https://b.invalid") && fail) throw new Error("Timed out");
        return url.startsWith("https://a.invalid") ? PAGE_A : "<ul></ul>";
      },
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const siteB2 = panel.querySelector(`.${MARKER}-site[data-site="b"]`)!;
    expect(q(siteB2, "site-status").textContent).toBe("Request failed: Timed out");
    expect(q<HTMLButtonElement>(siteB2, "retry").hidden).toBe(false);
    const siteA2 = panel.querySelector(`.${MARKER}-site[data-site="a"]`)!;
    expect(q<HTMLButtonElement>(siteA2, "retry").hidden).toBe(true);
    fail = false;
    q<HTMLButtonElement>(siteB2, "retry").click();
    expect(q(siteB2, "site-status").textContent).toBe("Searching…");
    await settle();
    expect(q(siteB2, "site-status").textContent).toBe("No results");
    expect(q<HTMLButtonElement>(siteB2, "retry").hidden).toBe(true);
  });

  it("adds a row's URL, marks it added, and marks rows that are already linked", async () => {
    const doc = editDocument();
    let reads = 0;
    const { d, added } = deps({ readLinks: () => ((reads += 1), { has: (url) => url === "https://a.invalid/3" }) });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    expect(reads).toBe(1);
    const rows = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row");
    expect(rows[1].querySelector(`.${MARKER}-add`)).toBeNull();
    expect(q(rows[1], "added").textContent).toBe("added");
    q<HTMLButtonElement>(rows[0], "add").click();
    await settle();
    expect(added).toEqual(["https://a.invalid/2"]);
    expect(reads).toBe(2);
    expect(rows[0].querySelector(`.${MARKER}-add`)).toBeNull();
    expect(q(rows[0], "added").textContent).toBe("added");
  });

  it("announces a successful Add and keeps the keyboard focus in the row", async () => {
    const doc = editDocument();
    const editor = doc.querySelector<HTMLInputElement>("#external-links-editor input[type=url]")!;
    // The real addLink types into the external links editor, which takes the focus.
    const { d } = deps({ addLink: async () => (editor.focus(), "added") });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
    const add = q<HTMLButtonElement>(row, "add");
    add.focus();
    add.click();
    await settle();
    expect(q(panel, "add-status").textContent).toBe("Added https://a.invalid/2");
    expect(doc.activeElement === q(row, "added")).toBe(true);
  });

  it("reports an Add apart from an incomplete lookup, whose explanation stays with Retry lookup", async () => {
    const doc = editDocument();
    const { d } = deps({
      lookupPeople: async () => ({ artist: "米津玄師", lyricist: "L", composer: "C", artistIncomplete: true, artistError: "HTTP 503" }),
    });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    q<HTMLButtonElement>(panel, "add").click();
    await settle();
    expect(q(panel, "status").textContent).toBe("Some recordings could not be read, the artist list is incomplete: HTTP 503");
    expect(q<HTMLButtonElement>(panel, "lookup-retry").hidden).toBe(false);
    const addStatus = q(panel, "add-status");
    expect(addStatus.textContent).toBe("Added https://a.invalid/2");
    expect(addStatus === q(panel, "status")).toBe(false);
    expect(addStatus.getAttribute("role")).toBe("status");
    expect(addStatus.getAttribute("aria-live")).toBe("polite");
  });

  it("leaves the focus where the user moved it while Add waited", async () => {
    for (const result of ["added", "failed"] as const) {
      const doc = editDocument();
      let panel!: HTMLElement;
      const { d } = deps({ addLink: async () => (q<HTMLInputElement>(panel, "title").focus(), result) });
      panel = enhancePage(doc, editInfo, d)!;
      await settle();
      q<HTMLButtonElement>(panel, "search").click();
      await settle();
      const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
      const add = q<HTMLButtonElement>(row, "add");
      add.focus();
      add.click();
      await settle();
      expect(doc.activeElement === q(panel, "title")).toBe(true);
    }
  });

  it("gives the focus back to Add when a failed Add left it nowhere", async () => {
    const doc = editDocument();
    const { d } = deps({ addLink: async () => ((doc.activeElement as HTMLElement | null)?.blur(), "failed") });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
    const add = q<HTMLButtonElement>(row, "add");
    add.focus();
    add.click();
    await settle();
    expect(doc.activeElement === add).toBe(true);
  });

  it("leaves the focus alone when Add was clicked without the focus on it", async () => {
    const doc = editDocument();
    const editor = doc.createElement("input");
    doc.body.appendChild(editor);
    const { d } = deps({ addLink: async () => (editor.focus(), "added") });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
    q<HTMLButtonElement>(row, "add").click();
    await settle();
    expect(doc.activeElement === editor).toBe(true);
  });

  it("reads the editor again on Add and does not add a link the user put there after the results appeared", async () => {
    const doc = editDocument();
    const linked = new Set<string>();
    const { d, added } = deps({ readLinks: () => ({ has: (url) => linked.has(url) }) });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
    linked.add("https://a.invalid/2");
    q<HTMLButtonElement>(row, "add").click();
    await settle();
    expect(added).toEqual([]);
    expect(q(row, "added").textContent).toBe("added");
  });

  it("reports an unconfirmed Add and keeps the button", async () => {
    const doc = editDocument();
    const { d } = deps({ addLink: async () => "unconfirmed" });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
    q<HTMLButtonElement>(row, "add").click();
    await settle();
    expect(q(panel, "add-status").textContent).toBe(
      "Not confirmed: https://a.invalid/2 is still a draft in the external links editor, click Add to try again",
    );
    expect(q<HTMLButtonElement>(row, "add").disabled).toBe(false);
    expect(row.querySelector(`.${MARKER}-added`)).toBeNull();
  });

  it("reports when adding fails and keeps the button", async () => {
    const doc = editDocument();
    const { d } = deps({ addLink: async () => "failed" });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
    q<HTMLButtonElement>(row, "add").click();
    await settle();
    const status = q(panel, "add-status");
    expect(status.textContent).toBe("Could not add, paste the URL by hand");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(q<HTMLButtonElement>(row, "add").disabled).toBe(false);
  });

  it("restores Add and reports the error when adding rejects", async () => {
    const doc = editDocument();
    const { d } = deps({ addLink: async () => ((doc.activeElement as HTMLElement | null)?.blur(), Promise.reject(new Error("boom"))) });
    const panel = enhancePage(doc, editInfo, d)!;
    await settle();
    q<HTMLButtonElement>(panel, "search").click();
    await settle();
    const row = qa(panel.querySelector(`.${MARKER}-site[data-site="a"]`)!, "row")[0];
    const add = q<HTMLButtonElement>(row, "add");
    add.focus();
    add.click();
    await settle();
    expect(q(panel, "add-status").textContent).toBe("Could not add: boom, paste the URL by hand");
    expect(add.disabled).toBe(false);
    expect(doc.activeElement === add).toBe(true);
    expect(row.querySelector(`.${MARKER}-added`)).toBeNull();
  });
});
