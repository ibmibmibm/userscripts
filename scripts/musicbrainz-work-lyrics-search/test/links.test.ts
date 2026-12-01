import { addLink, hasLink, readLinks } from "../src/links";
import { createDocument, editDocument, emptyDocument } from "./helpers";

const JL = "https://j-lyric.net/artist/a04d770/l01afdb.html";
const NEW = "https://utaten.com/lyric/sa18020902/";

/** Makes the fixture editor behave like MusicBrainz: on input, add a new empty url input. */
function reactLikeEditor(doc: Document): void {
  doc.querySelector("#external-links-editor")!.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    if (!input.value) return;
    const tr = doc.createElement("tr");
    tr.className = "external-link-item";
    tr.innerHTML = '<td></td><td class="link-actions"></td><td><input class="value with-button" placeholder="Add another link" type="url" value=""></td>';
    input.closest("tbody")!.appendChild(tr);
  });
}

/** MusicBrainz also cleans the URL on focus out and replaces the input with the link. */
function committingEditor(doc: Document, clean: (url: string) => string = (u) => u): void {
  reactLikeEditor(doc);
  doc.querySelector("#external-links-editor")!.addEventListener("focusout", (e) => {
    const input = e.target as HTMLInputElement;
    if (!input.value) return;
    const a = doc.createElement("a");
    a.className = "url";
    a.setAttribute("href", clean(input.value));
    input.replaceWith(a);
  });
}

/** Adds a saved link with the given href to the editor. */
function addAnchor(doc: Document, href: string): void {
  const a = doc.createElement("a");
  a.className = "url";
  a.setAttribute("href", href);
  doc.querySelector("#external-links-editor tbody")!.appendChild(a);
}

describe("readLinks", () => {
  it("holds link hrefs and non-empty url inputs of link rows, with or without a trailing slash on the path", () => {
    const doc = editDocument();
    const input = doc.querySelector<HTMLInputElement>("#external-links-editor input[type=url]")!;
    input.closest("tbody")!.appendChild(input.closest("tr")!.cloneNode(true));
    input.value = "https://typed.invalid/x/";
    const links = readLinks(doc);
    expect(links.has(JL)).toBe(true);
    expect(links.has("https://www.uta-net.com/song/96028")).toBe(true);
    expect(links.has("https://www.uta-net.com/song/96028//")).toBe(true);
    expect(links.has("https://typed.invalid/x")).toBe(true);
    expect(links.has(NEW)).toBe(false);
    expect(hasLink(doc, JL)).toBe(true);
    expect(hasLink(doc, "https://www.uta-net.com/song/96028/")).toBe(true);
    expect(readLinks(emptyDocument()).has(JL)).toBe(false);
  });

  it("does not hold a draft in the last url input, the one the editor keeps empty for a new link", () => {
    const doc = editDocument();
    doc.querySelector<HTMLInputElement>("#external-links-editor input[type=url]")!.value = "https://typed.invalid/x/";
    expect(hasLink(doc, "https://typed.invalid/x")).toBe(false);
  });

  it("keeps the query and the fragment as they are", () => {
    const doc = editDocument();
    addAnchor(doc, "https://x.invalid/p?id=a/");
    addAnchor(doc, "https://y.invalid/p/#s/");
    expect(hasLink(doc, "https://x.invalid/p?id=a/")).toBe(true);
    expect(hasLink(doc, "https://x.invalid/p/?id=a/")).toBe(true);
    expect(hasLink(doc, "https://x.invalid/p?id=a")).toBe(false);
    expect(hasLink(doc, "https://x.invalid/p?id=A/")).toBe(false);
    expect(hasLink(doc, "https://y.invalid/p#s/")).toBe(true);
    expect(hasLink(doc, "https://y.invalid/p#s")).toBe(false);
    expect(hasLink(doc, "https://y.invalid/P#s/")).toBe(false);
  });

  it("matches a URL that the editor holds in the form MusicBrainz cleans it into", () => {
    const doc = editDocument();
    addAnchor(doc, "https://kashinavi.com/lyrics/12345/");
    addAnchor(doc, "https://kashinavi.com/song_view.html?777");
    expect(hasLink(doc, "https://kashinavi.com/song_view.html?12345")).toBe(true);
    expect(hasLink(doc, "https://kashinavi.com/song_view.html?99999")).toBe(false);
    expect(hasLink(doc, "http://j-lyric.net/artist/a04d770/l01afdb.html")).toBe(true);
    expect(hasLink(doc, "https://uta-net.com/song/96028")).toBe(true);
    expect(hasLink(doc, "https://WWW.Uta-Net.com/song/96028/")).toBe(true);
    expect(hasLink(doc, "j-lyric.net/artist/a04d770/l01afdb.html")).toBe(true);
    expect(hasLink(doc, "https://kashinavi.com/lyrics/777/")).toBe(true);
    expect(hasLink(doc, "https://www.kashinavi.com/lyrics/777")).toBe(true);
    expect(hasLink(doc, "https://kashinavi.com/song_view.html?777/")).toBe(false);
    expect(hasLink(doc, "https://kashinavi.com/lyrics/12345/?p=2")).toBe(false);
  });
});

describe("addLink", () => {
  it("writes the URL into the empty input, fires input, and resolves true when the editor reacts", async () => {
    const doc = editDocument();
    reactLikeEditor(doc);
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("added");
    const inputs = Array.from(doc.querySelectorAll<HTMLInputElement>("#external-links-editor input[type=url]")).map((i) => i.value);
    expect(inputs).toEqual([NEW, ""]);
    expect(hasLink(doc, NEW)).toBe(true);
  });

  it("works without Array.prototype.at, which the ES2020 build target does not supply", async () => {
    const proto = Array.prototype as unknown as { at?: unknown };
    const at = Object.getOwnPropertyDescriptor(proto, "at");
    delete proto.at;
    try {
      const doc = editDocument();
      committingEditor(doc);
      await expect(addLink(doc, NEW, async () => {})).resolves.toBe("added");
      expect(hasLink(doc, NEW)).toBe(true);
    } finally {
      if (at) Object.defineProperty(proto, "at", at);
    }
  });

  it("fires focus out, so an editor that turns the input into a link takes the URL", async () => {
    const doc = editDocument();
    committingEditor(doc);
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("added");
    const hrefs = Array.from(doc.querySelectorAll("#external-links-editor a.url")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain(NEW);
    const inputs = Array.from(doc.querySelectorAll<HTMLInputElement>("#external-links-editor input[type=url]")).map((i) => i.value);
    expect(inputs).toEqual([""]);
    expect(hasLink(doc, NEW)).toBe(true);
  });

  it("does not count a link that is another URL after cleaning as taken", async () => {
    const doc = editDocument();
    committingEditor(doc, (url) => url.replace("https://utaten.com/lyric/", "https://utaten.com/lyric/x/"));
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("failed");
  });

  it("accepts the URL the editor reformatted in the row it wrote", async () => {
    for (const [url, cleaned] of [
      ["http://utaten.com/lyric/sa18020902", "https://utaten.com/lyric/sa18020902/"],
      ["https://www.utaten.com/lyric/sa18020902/", "https://utaten.com/lyric/sa18020902"],
      ["https://kashinavi.com/song_view.html?12345", "https://kashinavi.com/lyrics/12345/"],
      ["https://kashinavi.com/lyrics/12345/", "https://kashinavi.com/song_view.html?12345"],
      ["https://x.invalid/p?id=a/", "https://x.invalid/p/?id=a/"],
    ]) {
      const doc = editDocument();
      committingEditor(doc, () => cleaned);
      await expect(addLink(doc, url, async () => {})).resolves.toBe("added");
    }
  });

  it("does not count a link whose query lost a trailing slash as taken", async () => {
    const doc = editDocument();
    committingEditor(doc, () => "https://x.invalid/p?id=a");
    await expect(addLink(doc, "https://x.invalid/p?id=a/", async () => {})).resolves.toBe("failed");
  });

  it("does not count an unrelated new link next to an emptied input as taken", async () => {
    const doc = editDocument();
    doc.querySelector("#external-links-editor")!.addEventListener("focusout", (e) => {
      const input = e.target as HTMLInputElement;
      input.value = "";
      const a = doc.createElement("a");
      a.className = "url";
      a.setAttribute("href", "https://example.invalid/other");
      input.closest("tbody")!.appendChild(a);
    });
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("failed");
  });

  it("reads the editor once more after the last wait", async () => {
    const doc = editDocument();
    const input = doc.querySelector<HTMLInputElement>("#external-links-editor input[type=url]")!;
    let waited = 0;
    const sleep = async () => {
      if (++waited < 10) return;
      reactLikeEditor(doc);
      input.dispatchEvent(new doc.defaultView!.Event("input", { bubbles: true }));
    };
    await expect(addLink(doc, NEW, sleep)).resolves.toBe("added");
    expect(waited).toBe(10);
  });

  it("reports a URL the editor did not take as an unconfirmed draft, and fails when the editor is missing", async () => {
    let waited = 0;
    const doc = editDocument();
    await expect(addLink(doc, NEW, async () => void waited++)).resolves.toBe("unconfirmed");
    expect(waited).toBe(10);
    expect(hasLink(doc, NEW)).toBe(false);
    await expect(addLink(emptyDocument(), NEW, async () => {})).resolves.toBe("failed");
  });

  it("does not count two empty inputs that were there before as taken", async () => {
    const doc = editDocument();
    const input = doc.querySelector<HTMLInputElement>("#external-links-editor input[type=url]")!;
    input.closest("tbody")!.appendChild(input.closest("tr")!.cloneNode(true));
    expect(doc.querySelectorAll("#external-links-editor input[type=url]").length).toBe(2);
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("unconfirmed");
  });

  it("retries an unconfirmed draft of the same URL without rewriting it, and never reports it added untaken", async () => {
    const doc = editDocument();
    const draft = doc.querySelector<HTMLInputElement>("#external-links-editor input[type=url]")!;
    const typed = "http://utaten.com/lyric/sa18020902";
    await expect(addLink(doc, typed, async () => {})).resolves.toBe("unconfirmed");
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("unconfirmed");
    expect(draft.value).toBe(typed);
    committingEditor(doc);
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("added");
    expect(hasLink(doc, NEW)).toBe(true);
  });

  it("leaves a draft the user edited alone", async () => {
    const doc = editDocument();
    const draft = doc.querySelector<HTMLInputElement>("#external-links-editor input[type=url]")!;
    const edit = async () => {
      draft.value = "https://user.invalid/x";
    };
    await expect(addLink(doc, NEW, edit)).resolves.toBe("failed");
    expect(draft.value).toBe("https://user.invalid/x");
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("failed");
    expect(draft.value).toBe("https://user.invalid/x");
  });

  it("works on the create page fixture", async () => {
    const doc = createDocument();
    committingEditor(doc);
    await expect(addLink(doc, NEW, async () => {})).resolves.toBe("added");
  });
});
