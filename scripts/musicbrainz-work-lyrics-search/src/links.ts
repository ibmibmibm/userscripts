const EDITOR = "#external-links-editor";

/** True when the element is inside the external links editor, where addLink moves the focus. */
export function inLinksEditor(el: Element | null): boolean {
  return !!el?.closest(EDITOR);
}

function urlInputs(doc: Document): HTMLInputElement[] {
  return Array.from(doc.querySelectorAll<HTMLInputElement>(`${EDITOR} input[type=url]`));
}

/** The links the editor shows as a link, that is every link it has taken. */
function linkAnchors(doc: Document): HTMLAnchorElement[] {
  return Array.from(doc.querySelectorAll<HTMLAnchorElement>(`${EDITOR} a.url`));
}

/**
 * A form of the URL that survives the cleaning the editor does: no http or https scheme, no "www.",
 * a lower case host, no trailing slash on the path, and 歌詞ナビ song pages in one form
 * (song_view.html?<id> and /lyrics/<id>/ name the same page). The query and the fragment stay as
 * they are, so ?id=a/ and ?id=a are other pages. Text without a scheme is read as https.
 */
export function linkKey(url: string): string {
  const text = url.trim();
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    try {
      u = new URL(`https://${text}`);
    } catch {
      return text;
    }
  }
  const scheme = u.protocol === "http:" || u.protocol === "https:" ? "" : `${u.protocol}//`;
  const host = u.host.replace(/^www\./, "");
  let path = u.pathname.replace(/\/+$/, "");
  let query = u.search;
  if (host === "kashinavi.com" && !u.hash) {
    const id = path === "/song_view.html" ? /^\?(\d+)$/.exec(query)?.[1] : !query ? /^\/lyrics\/(\d+)$/.exec(path)?.[1] : undefined;
    if (id) {
      path = `/lyrics/${id}`;
      query = "";
    }
  }
  return `${scheme}${host}${path}${query}${u.hash}`;
}

/**
 * The last of the url inputs. MusicBrainz keeps one empty input at the end of the editor for a new link
 * and adds another one once it takes a URL typed there, so text in this input is a draft, not a link.
 * Index access, not Array.prototype.at, which the ES2020 build target does not supply.
 */
function draftInput(inputs: HTMLInputElement[]): HTMLInputElement | undefined {
  return inputs[inputs.length - 1];
}

/** The links in the external links editor at the time of the call: saved links and typed link rows. */
export interface LinkSet {
  /** True when the editor holds the URL in any form it cleans it into; addLink compares the same way. */
  has(url: string): boolean;
}

/**
 * Reads the editor once, so the rows of one search result list are checked against one read.
 * A link the user adds or removes later shows only in a new read. A draft in the last url input is
 * not a link the editor has taken, so it is left out.
 */
export function readLinks(doc: Document): LinkSet {
  const keys = new Set<string>();
  const add = (url: string) => {
    if (url.trim()) keys.add(linkKey(url));
  };
  for (const a of linkAnchors(doc)) add(a.getAttribute("href") ?? "");
  for (const input of urlInputs(doc).slice(0, -1)) add(input.value);
  return { has: (url) => keys.has(linkKey(url)) };
}

/**
 * True when the editor holds the URL in any form it cleans it into, so a result is not offered again
 * for a page that a saved link already names in another form.
 */
export function hasLink(doc: Document, url: string): boolean {
  return readLinks(doc).has(url);
}

/**
 * What addLink did: the editor took the URL; the URL is still a draft in the editor's empty input
 * after the wait; or nothing was written, or the user changed the draft meanwhile.
 */
export type AddResult = "added" | "unconfirmed" | "failed";

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Writes the URL into the empty url input the way a user would type it, then waits up to one second
 * for the editor to take it.
 *
 * The editor cleans the URL and replaces the input with a link when the input loses the focus, so
 * the focusout event is part of typing a link: without it the row stays a half typed input. The
 * editor can clean the URL into another form (https, no trailing slash, another 歌詞ナビ path), so
 * the URLs are compared by linkKey.
 *
 * Success is tied to the URL we wrote: a new link to that URL, or the typed input still holding it
 * next to a new empty input the editor added. A new link to another URL proves nothing, and the URL
 * in the input alone is our own write. The editor is read once more after the last wait.
 *
 * When the draft input still holds the same URL from an earlier unconfirmed attempt, the events are
 * fired again on the text as it is. A draft holding other text belongs to the user and is not touched.
 */
export async function addLink(doc: Document, url: string, sleep: (ms: number) => Promise<void> = defaultSleep): Promise<AddResult> {
  const win = doc.defaultView;
  const start = urlInputs(doc);
  const before = new Set(start);
  const input = draftInput(start);
  if (!win || !input) return "failed";
  const key = linkKey(url);
  const ours = (): boolean => input.isConnected && input.value !== "" && linkKey(input.value) === key;
  if (input.value !== "" && !ours()) return "failed";
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
  if (!setter) return "failed";
  const oldLinks = new Set(linkAnchors(doc));
  if (input.value === "") setter.call(input, url);
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  input.dispatchEvent(new win.Event("focusout", { bubbles: true }));
  const taken = (): boolean => {
    const inputs = urlInputs(doc);
    if (!inputs.some((x) => x.value === "")) return false;
    const linked = linkAnchors(doc).some((a) => !oldLinks.has(a) && linkKey(a.getAttribute("href") ?? "") === key);
    const typed = inputs.some((x) => x.value !== "" && linkKey(x.value) === key) && inputs.some((x) => x.value === "" && !before.has(x));
    return linked || typed;
  };
  for (let i = 0; i < 10; i++) {
    if (taken()) return "added";
    await sleep(100);
  }
  if (taken()) return "added";
  return ours() && draftInput(urlInputs(doc)) === input ? "unconfirmed" : "failed";
}
