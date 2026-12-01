const EDITOR = "#external-links-editor";

export function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function urlInputs(doc: Document): HTMLInputElement[] {
  return Array.from(doc.querySelectorAll<HTMLInputElement>(`${EDITOR} input[type=url]`));
}

/** The links the editor shows as a link, that is every link it has taken. */
function linkAnchors(doc: Document): HTMLAnchorElement[] {
  return Array.from(doc.querySelectorAll<HTMLAnchorElement>(`${EDITOR} a.url`));
}

/** URLs already in the external links editor: saved links and typed inputs. */
export function existingLinks(doc: Document): Set<string> {
  const urls = new Set<string>();
  for (const a of linkAnchors(doc)) {
    const href = normalizeUrl(a.getAttribute("href") ?? "");
    if (href) urls.add(href);
  }
  for (const input of urlInputs(doc)) {
    const v = normalizeUrl(input.value);
    if (v) urls.add(v);
  }
  return urls;
}

/**
 * A form of the URL that survives the cleaning the editor does: no scheme, no "www.", no trailing
 * slash, a lower case host, and 歌詞ナビ song pages in one form (song_view.html?<id> and
 * /lyrics/<id>/ name the same page).
 */
function linkKey(url: string): string {
  let key = normalizeUrl(url).replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  key = key.replace(/^[^/?#]*/, (host) => host.toLowerCase());
  return key.replace(/^kashinavi\.com\/(?:song_view\.html\?|lyrics\/)(\d+)$/, "kashinavi.com/lyrics/$1");
}

/**
 * True when the editor holds the URL in any form it cleans it into, so a result is not offered again
 * for a page that a saved link already names in another form. addLink compares the same way.
 */
export function hasLink(doc: Document, url: string): boolean {
  const key = linkKey(url);
  return Array.from(existingLinks(doc)).some((u) => linkKey(u) === key);
}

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
 */
export async function addLink(doc: Document, url: string, sleep: (ms: number) => Promise<void> = defaultSleep): Promise<boolean> {
  const win = doc.defaultView;
  const before = new Set(urlInputs(doc));
  const input = Array.from(before).find((i) => i.value === "");
  if (!win || !input) return false;
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
  if (!setter) return false;
  const key = linkKey(url);
  const oldLinks = new Set(linkAnchors(doc));
  setter.call(input, url);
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
    if (taken()) return true;
    await sleep(100);
  }
  return taken();
}
