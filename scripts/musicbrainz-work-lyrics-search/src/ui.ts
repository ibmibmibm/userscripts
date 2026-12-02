import { el, statusRegion } from "../../../lib/dom";
import { type AddResult, inLinksEditor, type LinkSet } from "./links";
import { searchQuery } from "./query";
import { rankRows } from "./rank";
import { MUSIXMATCH_SEARCH } from "./sites";
import { FIELDS, type Field, type PageInfo, type Query, type ScoredRow, type Site, type WorkCredits, type WorkPeople } from "./types";

export const MARKER = "mb-lyrics";

/** The work name field of the MusicBrainz edit form. */
export const NAME_INPUT = "#id-edit-work\\.name";

export interface UiDeps {
  version: string;
  sites: Site[];
  /** GET a lyrics site page through the userscript manager. */
  fetchText: (url: string, charset?: string, emptyStatus?: number, headers?: Record<string, string>) => Promise<string>;
  /** Looks up the work's people; onWork gets the work credits before the slower recordings lookup ends. */
  lookupPeople: (mbid: string, onWork: (credits: WorkCredits) => void) => Promise<WorkPeople>;
  /** Reads the external links editor once; the set tells whether it already holds a URL. */
  readLinks: () => LinkSet;
  /** Writes the URL into the external links editor; "unconfirmed" when it stays a draft there. */
  addLink: (url: string) => Promise<AddResult>;
}

const LABELS: Record<Field, string> = { title: "Title", artist: "Artist", lyricist: "Lyricist", composer: "Composer" };

/**
 * The panel brings its own styles instead of borrowing the MusicBrainz form styles, which give a
 * text input a fixed width wide enough to push the next label onto the line of the previous input.
 * Every rule names the panel class, so it wins over the page styles without !important.
 */
const STYLE = `
fieldset.${MARKER} .${MARKER}-fields {
  display: grid;
  grid-template-columns: max-content minmax(8em, 28em);
  gap: 4px 8px;
  align-items: center;
  margin: 4px 0 6px;
}
fieldset.${MARKER} .${MARKER}-fields > label {
  display: block;
  float: none;
  clear: none;
  width: auto;
  margin: 0;
  padding: 0;
  text-align: right;
  font-weight: normal;
}
fieldset.${MARKER} .${MARKER}-fields > input {
  display: block;
  float: none;
  width: 100%;
  margin: 0;
  box-sizing: border-box;
}
fieldset.${MARKER} .${MARKER}-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
fieldset.${MARKER} .${MARKER}-site {
  margin-top: 6px;
}
fieldset.${MARKER} .${MARKER}-site-name {
  font-weight: bold;
}
fieldset.${MARKER} .${MARKER}-site-status,
fieldset.${MARKER} .${MARKER}-retry {
  margin-left: 8px;
}
fieldset.${MARKER} .${MARKER}-rows {
  margin: 2px 0 0 16px;
  padding: 0;
  list-style: disc outside;
}
`;

const STYLE_ID = `${MARKER}-style`;

/** Puts the panel stylesheet into the document head once. */
function installStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = el(doc, "style", STYLE_ID, STYLE);
  style.id = STYLE_ID;
  (doc.head ?? doc.documentElement).appendChild(style);
}

interface SiteView {
  site: Site;
  status: HTMLElement;
  retry: HTMLButtonElement;
  rows: HTMLUListElement;
  seq: number;
}

export function enhancePage(doc: Document, info: PageInfo, deps: UiDeps): HTMLElement | null {
  const editor = doc.querySelector("#external-links-editor");
  const anchor = editor?.closest("fieldset");
  if (!anchor) return null;

  installStyle(doc);
  const panel = el(doc, "fieldset", `${MARKER}-panel`);
  panel.classList.add(MARKER);
  // The legend stays the first child; a browser reads only that one as the caption of the fieldset.
  panel.appendChild(el(doc, "legend", `${MARKER}-legend`, `Lyrics search (${deps.version})`));

  const fields = el(doc, "div", `${MARKER}-fields`);
  const inputs = {} as Record<Field, HTMLInputElement>;
  for (const f of FIELDS) {
    const id = `${MARKER}-field-${f}`;
    const label = el(doc, "label", "", `${LABELS[f]}:`);
    label.htmlFor = id;
    const input = el(doc, "input", `${MARKER}-${f}`);
    input.type = "text";
    input.id = id;
    fields.append(label, input);
    inputs[f] = input;
  }
  inputs.title.value = info.title;
  panel.appendChild(fields);

  const controls = el(doc, "div", `${MARKER}-controls`);
  const search = el(doc, "button", `${MARKER}-search`, "Search lyrics");
  search.type = "button";
  const musixmatch = el(doc, "a", `${MARKER}-musixmatch`, "Search on Musixmatch");
  musixmatch.target = "_blank";
  musixmatch.rel = "noreferrer";
  /** MusicBrainz lookup feedback; Retry lookup belongs to it. */
  const status = statusRegion(doc, `${MARKER}-status`);
  const lookupRetry = el(doc, "button", `${MARKER}-lookup-retry`, "Retry lookup");
  lookupRetry.type = "button";
  lookupRetry.hidden = true;
  /** Add feedback, apart from the lookup, so an Add never hides why Retry lookup is there. */
  const addStatus = statusRegion(doc, `${MARKER}-add-status`);
  controls.append(search, musixmatch, status, lookupRetry, addStatus);
  panel.appendChild(controls);

  const query = (): Query => ({
    title: inputs.title.value.trim(),
    artist: inputs.artist.value.trim(),
    lyricist: inputs.lyricist.value.trim(),
    composer: inputs.composer.value.trim(),
  });
  /**
   * Fields the user has typed in, an explicit clear too. A lookup never writes into such a field,
   * whatever text it holds, so a field the user cleared stays blank.
   */
  const edited: Record<Field, boolean> = { title: false, artist: false, lyricist: false, composer: false };
  /**
   * An artist read from only some of the recordings (a sample of a large work, or the pages read
   * before a request failed) may miss the singer a site lists, so while the field holds that
   * prefilled value it ranks the results but goes to no site, and a later lookup may replace it.
   * True from that fill until the user types in the field or a lookup fills it with a full list.
   */
  let artistPartial = false;
  /** Recordings pages the partial artist of an incomplete lookup comes from; 0 for other artists. */
  let partialPages = 0;
  const siteQuery = (q: Query): Query => {
    const out = searchQuery(q);
    if (artistPartial) out.artist = "";
    return out;
  };
  const updateMusixmatch = () => {
    const q = siteQuery(query());
    musixmatch.href = `${MUSIXMATCH_SEARCH}?query=${encodeURIComponent([q.title, q.artist].filter(Boolean).join(" "))}`;
  };
  for (const f of FIELDS) {
    inputs[f].addEventListener("input", () => {
      edited[f] = true;
      if (f === "artist") {
        artistPartial = false;
        partialPages = 0;
      }
      updateMusixmatch();
    });
  }
  // On a new work the user types the name after the panel appears, so the panel title follows the
  // name field of the form until the user types in the panel title. The listener sits on the
  // document, so it still hears a name field the page renders again.
  const followName = (e: Event) => {
    const target = e.target as Element | null;
    if (edited.title || !target || typeof target.matches !== "function" || !target.matches(NAME_INPUT)) return;
    inputs.title.value = (target as HTMLInputElement).value;
    updateMusixmatch();
  };
  doc.addEventListener("input", followName, true);
  doc.addEventListener("change", followName, true);
  /** Writes a lookup value into a field the user has not typed in and that is still empty. */
  const fillEmpty = (f: Field, value: string) => {
    if (!edited[f] && !inputs[f].value) inputs[f].value = value;
  };
  updateMusixmatch();

  const views: SiteView[] = deps.sites.map((site) => {
    const box = el(doc, "div", `${MARKER}-site`);
    box.dataset.site = site.id;
    const name = el(doc, "span", `${MARKER}-site-name`, site.name);
    const siteStatus = statusRegion(doc, `${MARKER}-site-status`);
    const retry = el(doc, "button", `${MARKER}-retry`, "Retry");
    retry.type = "button";
    retry.hidden = true;
    const rows = el(doc, "ul", `${MARKER}-rows`);
    box.append(name, siteStatus, retry, rows);
    panel.appendChild(box);
    const view: SiteView = { site, status: siteStatus, retry, rows, seq: 0 };
    retry.addEventListener("click", () => void searchSite(view, query()));
    return view;
  });

  /** One row; `links` is the editor as read once for the whole result list. */
  function renderRow(scored: ScoredRow, links: LinkSet): HTMLLIElement {
    const li = el(doc, "li", `${MARKER}-row`);
    const link = el(doc, "a", `${MARKER}-link`);
    link.href = scored.row.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    const parts: Array<[Field, string]> = [
      ["title", ""],
      ["artist", ""],
      ["lyricist", "作詞 "],
      ["composer", "作曲 "],
    ];
    let first = true;
    for (const [field, prefix] of parts) {
      const value = scored.row[field];
      if (!value) continue;
      if (!first) link.append(" — ");
      first = false;
      if (prefix) link.append(prefix);
      if (scored.matched.includes(field)) link.appendChild(el(doc, "b", `${MARKER}-hit`, value));
      else link.append(value);
    }
    li.appendChild(link);
    li.append(" ");
    if (links.has(scored.row.url)) {
      li.appendChild(el(doc, "span", `${MARKER}-added`, "added"));
    } else {
      const add = el(doc, "button", `${MARKER}-add`, "Add");
      add.type = "button";
      add.addEventListener("click", async () => {
        // Adding types into the external links editor, which takes the focus. A keyboard user gets it back,
        // unless they moved the focus somewhere else while Add waited.
        const hadFocus = doc.activeElement === add;
        add.disabled = true;
        addStatus.textContent = "";
        // The user may have added the link by hand since the results appeared, so read the editor again.
        // An error of the editor operation is reported like a failed Add, so the button never stays disabled.
        let result: AddResult;
        let error = "";
        try {
          result = deps.readLinks().has(scored.row.url) ? "added" : await deps.addLink(scored.row.url);
        } catch (e) {
          result = "failed";
          error = e instanceof Error ? e.message : String(e);
        }
        const now = doc.activeElement;
        const giveBack = hadFocus && (now === add || now === null || now === doc.body || inLinksEditor(now));
        if (result === "added") {
          const done = el(doc, "span", `${MARKER}-added`, "added");
          done.tabIndex = -1;
          add.replaceWith(done);
          addStatus.textContent = `Added ${scored.row.url}`;
          if (giveBack) done.focus();
        } else {
          addStatus.textContent =
            result === "unconfirmed"
              ? `Not confirmed: ${scored.row.url} is still a draft in the external links editor, click Add to try again`
              : error
                ? `Could not add: ${error}, paste the URL by hand`
                : "Could not add, paste the URL by hand";
          add.disabled = false;
          if (giveBack) add.focus();
        }
      });
      li.appendChild(add);
    }
    return li;
  }

  async function searchSite(view: SiteView, q: Query): Promise<void> {
    const seq = ++view.seq;
    view.retry.hidden = true;
    view.status.textContent = "Searching…";
    view.rows.replaceChildren();
    try {
      const text = await deps.fetchText(view.site.buildUrl(siteQuery(q)), view.site.charset, view.site.emptyStatus, view.site.headers);
      if (seq !== view.seq) return;
      const parsed = new (doc.defaultView as Window & typeof globalThis).DOMParser().parseFromString(text, "text/html");
      const rows = view.site.parse(parsed, view.site.origin);
      if (rows.length === 0) {
        view.status.textContent = text.length > 1000 && !view.site.noHits?.(parsed) ? "No results parsed" : "No results";
        return;
      }
      view.status.textContent = `${rows.length} result${rows.length === 1 ? "" : "s"}`;
      const links = deps.readLinks();
      for (const scored of rankRows(q, rows)) view.rows.appendChild(renderRow(scored, links));
    } catch (e) {
      if (seq !== view.seq) return;
      view.status.textContent = `Request failed: ${(e as Error).message}`;
      view.retry.hidden = false;
    }
  }

  let searching = false;
  const runSearch = async () => {
    if (searching) return;
    searching = true;
    const q = query();
    try {
      await Promise.all(views.map((v) => searchSite(v, q)));
    } finally {
      searching = false;
    }
  };
  search.addEventListener("click", () => void runSearch());
  // The panel sits inside the work edit form, where Enter in a text input submits the edit.
  // Enter searches instead; an Enter that confirms an IME composition is left to the IME.
  // A held-down Enter repeats keydown; only the first press searches.
  fields.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!e.repeat) void runSearch();
  });

  /** Marks the artist field as waiting for the recordings lookup, or clears that mark. */
  const setArtistPending = (pending: boolean) => {
    inputs.artist.placeholder = pending ? "Looking up…" : "";
    if (pending) inputs.artist.setAttribute("aria-busy", "true");
    else inputs.artist.removeAttribute("aria-busy");
  };

  /** Fills the empty title, lyricist, and composer fields as soon as the work request returns. */
  const fillWorkCredits = (credits: WorkCredits) => {
    for (const f of ["title", "lyricist", "composer"] as const) fillEmpty(f, credits[f]);
    status.textContent = "Looking up the artist in the recordings…";
    setArtistPending(true);
    updateMusixmatch();
  };

  /**
   * Fills the empty people fields from the web service, and replaces an artist that an earlier
   * incomplete lookup prefilled, unless this lookup is incomplete too and read fewer recordings
   * pages. A field the user has typed in is never filled. On failure, or when the artist is
   * incomplete, offers a retry. The work credits come
   * first; the artist field shows that it is pending until the recordings are read.
   */
  async function lookup(mbid: string): Promise<void> {
    lookupRetry.hidden = true;
    status.textContent = "Looking up MusicBrainz…";
    try {
      const people = await deps.lookupPeople(mbid, fillWorkCredits);
      setArtistPending(false);
      for (const f of ["lyricist", "composer"] as const) fillEmpty(f, people[f]);
      const fewer = artistPartial && people.artistIncomplete === true && (people.artistPages ?? 0) < partialPages;
      if (!edited.artist && (!inputs.artist.value || artistPartial) && !fewer) {
        inputs.artist.value = people.artist;
        artistPartial = people.artistSampled === true || people.artistIncomplete === true;
        partialPages = people.artistIncomplete ? (people.artistPages ?? 0) : 0;
      }
      if (people.artistIncomplete) {
        status.textContent = `Some recordings could not be read, the artist list is incomplete: ${people.artistError ?? ""}`;
        lookupRetry.hidden = false;
      } else {
        status.textContent = "";
      }
      updateMusixmatch();
    } catch (e) {
      setArtistPending(false);
      status.textContent = `MusicBrainz lookup failed: ${e instanceof Error ? e.message : String(e)}`;
      lookupRetry.hidden = false;
    }
  }

  if (info.mbid) {
    const mbid = info.mbid;
    lookupRetry.addEventListener("click", () => void lookup(mbid));
    void lookup(mbid);
  }

  anchor.after(panel);
  return panel;
}
