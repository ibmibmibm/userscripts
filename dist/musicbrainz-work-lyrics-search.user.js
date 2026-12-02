// ==UserScript==
// @name         MusicBrainz work lyrics search
// @namespace    https://github.com/ibmibmibm/userscripts
// @version      1.0.7
// @description  Search Japanese lyrics sites from a MusicBrainz work edit page and add the lyrics page to the external links
// @author       Shen-Ta Hsieh
// @downloadURL  https://github.com/ibmibmibm/userscripts/raw/main/dist/musicbrainz-work-lyrics-search.user.js
// @updateURL    https://github.com/ibmibmibm/userscripts/raw/main/dist/musicbrainz-work-lyrics-search.user.js
// @match        https://musicbrainz.org/work/*/edit*
// @match        https://musicbrainz.org/work/create*
// @match        https://beta.musicbrainz.org/work/*/edit*
// @match        https://beta.musicbrainz.org/work/create*
// @grant        GM_xmlhttpRequest
// @connect      j-lyric.net
// @connect      utaten.com
// @connect      www.uta-net.com
// @connect      kashinavi.com
// @connect      petitlyrics.com
// @connect      www.joysound.com
// @run-at       document-end
// ==/UserScript==
"use strict";
(() => {
  // lib/timeout-signal.ts
  function timeoutSignal(ms, signal) {
    const timeout = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : fallbackTimeout(ms);
    if (!signal) return timeout;
    if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
    return fallbackAny([signal, timeout]);
  }
  function fallbackTimeout(ms) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return controller.signal;
  }
  function fallbackAny(signals) {
    const controller = new AbortController();
    const aborted = signals.find((s) => s.aborted);
    if (aborted) {
      controller.abort(aborted.reason);
      return controller.signal;
    }
    const listeners = signals.map((s) => {
      const listener = () => {
        controller.abort(s.reason);
        signals.forEach((t, i) => t.removeEventListener("abort", listeners[i]));
      };
      s.addEventListener("abort", listener);
      return listener;
    });
    return controller.signal;
  }
  function abortReason(signal) {
    return signal.reason !== void 0 ? signal.reason : new DOMException("The operation was aborted.", "AbortError");
  }
  function abortableSleep(ms, signal, sleep) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      let timer;
      const cleanUp = () => {
        if (timer !== void 0) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanUp();
        reject(abortReason(signal));
      };
      signal?.addEventListener("abort", onAbort);
      const wait = sleep ? new Promise((r) => r(sleep(ms))) : new Promise((r) => timer = setTimeout(r, ms));
      wait.then(
        () => {
          cleanUp();
          resolve();
        },
        (e) => {
          cleanUp();
          reject(e);
        }
      );
    });
  }

  // lib/gm-request.ts
  function isSuccess(status) {
    return status >= 200 && status < 300;
  }
  function gmRequest(details, request, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      let control = void 0;
      let starting = true;
      let abortOnReturn = false;
      let done = false;
      const settle = () => {
        if (done) return false;
        done = true;
        signal?.removeEventListener("abort", onAbort);
        return true;
      };
      const onAbort = () => {
        if (!settle()) return;
        reject(abortReason(signal));
        if (starting) abortOnReturn = true;
        else control?.abort?.();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        control = request({
          ...details,
          onload: (r) => {
            if (settle()) resolve({ status: r.status, responseText: r.responseText });
          },
          onerror: () => {
            if (settle()) reject(new Error("Request failed"));
          },
          ontimeout: () => {
            if (settle()) reject(new Error("Timed out"));
          },
          onabort: () => {
            if (settle()) reject(new DOMException("The request was aborted.", "AbortError"));
          }
        });
      } catch (e) {
        if (settle()) reject(e);
        return;
      } finally {
        starting = false;
      }
      if (abortOnReturn) control?.abort?.();
    });
  }
  function successText(r) {
    if (isSuccess(r.status)) return r.responseText;
    throw new Error(`HTTP ${r.status}`);
  }

  // scripts/musicbrainz-work-lyrics-search/src/fetch.ts
  async function gmFetchText(url, charset, request, emptyStatus, headers) {
    const details = { method: "GET", url, timeout: 15e3 };
    if (charset) details.overrideMimeType = `text/html; charset=${charset}`;
    if (headers) details.headers = headers;
    const r = await gmRequest(details, request);
    if (!isSuccess(r.status) && r.status === emptyStatus) return "";
    return successText(r);
  }

  // scripts/musicbrainz-work-lyrics-search/src/links.ts
  var EDITOR = "#external-links-editor";
  function inLinksEditor(el2) {
    return !!el2?.closest(EDITOR);
  }
  function urlInputs(doc) {
    return Array.from(doc.querySelectorAll(`${EDITOR} input[type=url]`));
  }
  function linkAnchors(doc) {
    return Array.from(doc.querySelectorAll(`${EDITOR} a.url`));
  }
  function linkKey(url) {
    const text2 = url.trim();
    let u;
    try {
      u = new URL(text2);
    } catch {
      try {
        u = new URL(`https://${text2}`);
      } catch {
        return text2;
      }
    }
    const scheme = u.protocol === "http:" || u.protocol === "https:" ? "" : `${u.protocol}//`;
    const host = u.host.replace(/^www\./, "");
    let path = u.pathname.replace(/\/+$/, "");
    let query = u.search;
    if (host === "kashinavi.com" && !u.hash) {
      const id = path === "/song_view.html" ? /^\?(\d+)$/.exec(query)?.[1] : !query ? /^\/lyrics\/(\d+)$/.exec(path)?.[1] : void 0;
      if (id) {
        path = `/lyrics/${id}`;
        query = "";
      }
    }
    return `${scheme}${host}${path}${query}${u.hash}`;
  }
  function draftInput(inputs) {
    return inputs[inputs.length - 1];
  }
  function readLinks(doc) {
    const keys = /* @__PURE__ */ new Set();
    const add = (url) => {
      if (url.trim()) keys.add(linkKey(url));
    };
    for (const a of linkAnchors(doc)) add(a.getAttribute("href") ?? "");
    for (const input of urlInputs(doc).slice(0, -1)) add(input.value);
    return { has: (url) => keys.has(linkKey(url)) };
  }
  var defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function addLink(doc, url, sleep = defaultSleep) {
    const win = doc.defaultView;
    const start2 = urlInputs(doc);
    const before = new Set(start2);
    const input = draftInput(start2);
    if (!win || !input) return "failed";
    const key = linkKey(url);
    const ours = () => input.isConnected && input.value !== "" && linkKey(input.value) === key;
    if (input.value !== "" && !ours()) return "failed";
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
    if (!setter) return "failed";
    const oldLinks = new Set(linkAnchors(doc));
    if (input.value === "") setter.call(input, url);
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    input.dispatchEvent(new win.Event("focusout", { bubbles: true }));
    const taken = () => {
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

  // lib/musicbrainz-queue.ts
  var MB_REQUEST_GAP_MS = 1e3;
  function defaultSleep2(ms, signal) {
    return abortableSleep(ms, signal).catch(() => {
    });
  }
  function createRequestQueue(opts = {}) {
    const gap = opts.gap ?? MB_REQUEST_GAP_MS;
    const now = opts.now ?? (() => performance.now());
    const sleep = opts.sleep ?? defaultSleep2;
    let lastStart = -Infinity;
    let queue = Promise.resolve();
    return (task, signal) => new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      let settled = false;
      let wake = () => {
      };
      const aborted = new Promise((r) => wake = r);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(abortReason(signal));
        wake();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const turn = queue.then(async () => {
        if (settled) return;
        for (let wait = lastStart + gap - now(); wait > 0; wait = lastStart + gap - now()) {
          await (signal ? Promise.race([sleep(wait, signal), aborted]) : sleep(wait));
          if (settled) return;
        }
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        lastStart = now();
        let started;
        try {
          started = task();
        } catch (e) {
          started = Promise.reject(e);
        }
        started.then(resolve, reject);
      });
      turn.catch((e) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        reject(e);
      });
      queue = turn.catch(() => {
      });
    });
  }

  // lib/musicbrainz-json.ts
  function arr(v) {
    return Array.isArray(v) ? v : [];
  }
  function isJson(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  function objects(v) {
    return arr(v).filter(isJson);
  }
  var MBID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  function artistCreditPhrase(credit) {
    const s = (v) => typeof v === "string" ? v : "";
    return objects(credit).map((c) => s(c.name) + s(c.joinphrase)).join("");
  }

  // lib/musicbrainz-request.ts
  var TIMEOUT_MS = 15e3;
  var RETRY_JITTER_MS = 1e3;
  async function mbGetJson(url, opts) {
    const fetchFn = opts.fetchFn ?? fetch;
    const retries = opts.retries503 ?? 0;
    const delay = opts.retryDelayMs ?? 2e3;
    const random = opts.random ?? Math.random;
    for (let attempt = 0; ; attempt++) {
      const res = await opts.queue(
        () => fetchFn(url, { headers: { Accept: "application/json" }, signal: timeoutSignal(TIMEOUT_MS, opts.signal) }),
        opts.signal
      );
      if (res.status === 503 && attempt < retries) {
        await abortableSleep(delay + Math.floor(random() * RETRY_JITTER_MS), opts.signal, opts.sleep);
        continue;
      }
      if (res.status === 404 && opts.notFound) throw opts.notFound();
      if (!res.ok) throw new Error(`MusicBrainz responded with HTTP ${res.status}`);
      return res.json();
    }
  }

  // scripts/musicbrainz-work-lyrics-search/src/musicbrainz.ts
  var WS = "https://musicbrainz.org/ws/2/";
  var EDIT_PATH = new RegExp(`^/work/(${MBID_PATTERN})/edit$`, "i");
  function str(v) {
    return typeof v === "string" ? v : "";
  }
  function mbidFromUrl(href) {
    let path;
    try {
      path = new URL(href).pathname;
    } catch {
      return null;
    }
    const m = EDIT_PATH.exec(path);
    return m ? m[1].toLowerCase() : null;
  }
  function fetchJson(url, opts) {
    return mbGetJson(url, { queue: opts.schedule, fetchFn: opts.fetchFn, sleep: opts.sleep, random: opts.random, retries503: 1, retryDelayMs: 2e3 });
  }
  function addNames(set, names) {
    for (const n of names) if (n) set.add(n);
    return set;
  }
  var joinNames = (set) => Array.from(set).join(" / ");
  function peopleFromWork(json) {
    const rels = objects(json?.relations);
    const names = (type) => joinNames(addNames(/* @__PURE__ */ new Set(), rels.filter((r) => str(r.type) === type && isJson(r.artist)).map((r) => str(r.artist.name))));
    return { lyricist: names("lyricist"), composer: names("composer") };
  }
  function creditPhrases(rows) {
    return rows.filter(isJson).map((rec) => artistCreditPhrase(rec["artist-credit"]));
  }
  var RECORDINGS_PAGE_SIZE = 100;
  var MAX_RECORDING_PAGES = 5;
  async function lookupWorkPeople(mbid, fetchJsonFn, onWork) {
    const work = await fetchJsonFn(`${WS}work/${mbid}?inc=artist-rels&fmt=json`);
    const credits = peopleFromWork(work);
    onWork?.({ title: str(work?.title), ...credits });
    const phrases = /* @__PURE__ */ new Set();
    let read = 0;
    let total = 0;
    let error = null;
    let page = 0;
    for (; page < MAX_RECORDING_PAGES; page++) {
      const offset = page * RECORDINGS_PAGE_SIZE;
      let got;
      let count;
      let pagePhrases;
      try {
        const json = await fetchJsonFn(`${WS}recording?work=${mbid}&inc=artist-credits&fmt=json&limit=${RECORDINGS_PAGE_SIZE}&offset=${offset}`);
        const recordings = json?.recordings;
        const pageCount = json?.["recording-count"];
        if (!Array.isArray(recordings) || typeof pageCount !== "number" || !recordings.every(isJson)) {
          throw new Error(`MusicBrainz sent a recordings page that could not be read (offset ${offset})`);
        }
        if (recordings.length === 0 && read < pageCount) {
          throw new Error(`MusicBrainz sent an empty recordings page after ${read} of ${pageCount} recordings`);
        }
        got = recordings;
        count = pageCount;
        pagePhrases = creditPhrases(got);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        break;
      }
      addNames(phrases, pagePhrases);
      read += got.length;
      total = count;
      if (read >= total) break;
    }
    const people = { artist: joinNames(phrases), ...credits };
    if (error !== null) {
      people.artistIncomplete = true;
      people.artistError = error;
      people.artistPages = page;
    } else if (read < total) {
      people.artistSampled = true;
    }
    return people;
  }

  // scripts/musicbrainz-work-lyrics-search/src/sites/util.ts
  function text(el2) {
    return (el2?.textContent ?? "").replace(/\s+/g, " ").trim();
  }
  function abs(origin, href) {
    if (!href) return "";
    try {
      const u = new URL(href, origin);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.toString();
    } catch {
      return "";
    }
  }
  function withParams(base, params, encode) {
    if (encode) {
      const parts = [];
      for (const [k, v] of Object.entries(params)) {
        const trimmed = v.trim();
        if (trimmed) parts.push(`${k}=${encode(trimmed)}`);
      }
      return parts.length ? `${base}?${parts.join("&")}` : base;
    }
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v.trim()) p.set(k, v.trim());
    const s = p.toString();
    return s ? `${base}?${s}` : base;
  }
  function row(partial) {
    return { title: "", artist: "", lyricist: "", composer: "", ...partial };
  }

  // scripts/musicbrainz-work-lyrics-search/src/sites/j-lyric.ts
  function searchTitle(title) {
    return title.replace(/[^\p{L}\p{N}\p{M}]\p{M}*/gu, "") || title;
  }
  var jLyric = {
    id: "j-lyric",
    name: "J-Lyric",
    origin: "https://j-lyric.net",
    buildUrl(q) {
      const params = { kt: searchTitle(q.title), ct: "2" };
      if (q.artist.trim()) {
        params.ka = q.artist;
        params.ca = "2";
      }
      return withParams("https://j-lyric.net/search.php", params);
    },
    parse(doc, origin) {
      const rows = [];
      for (const bdy of Array.from(doc.querySelectorAll("div.bdy"))) {
        const link = bdy.querySelector("p.mid a");
        if (!link) continue;
        const url = abs(origin, link.getAttribute("href"));
        if (!url) continue;
        const singer = Array.from(bdy.querySelectorAll("p.sml")).find((p) => text(p).startsWith("歌："));
        rows.push(row({ url, title: text(link), artist: text(singer?.querySelector("a")) }));
      }
      return rows;
    }
  };

  // scripts/musicbrainz-work-lyrics-search/src/sites/joysound.ts
  var joysound = {
    id: "joysound",
    name: "JOYSOUND",
    origin: "https://www.joysound.com",
    buildUrl(q) {
      return withParams("https://www.joysound.com/web/search/song", { keyword: q.title, match: "1" });
    },
    parse(doc, origin) {
      const rows = [];
      for (const link of Array.from(doc.querySelectorAll("li a[href^='/web/search/song/']"))) {
        const title = link.querySelector("p");
        if (!title) continue;
        const url = abs(origin, link.getAttribute("href"));
        if (!url) continue;
        rows.push(row({ url, title: text(title), artist: text(title.parentElement?.nextElementSibling) }));
      }
      return rows;
    }
  };

  // scripts/musicbrainz-work-lyrics-search/src/sites/shift-jis.ts
  var table = null;
  var NEC_IBM_FIRST = 8272;
  var NEC_IBM_LAST = 8835;
  var SPECIAL = [
    ["", [128]],
    ["¥", [92]],
    ["‾", [126]],
    // U+2212 MINUS SIGN is encoded as U+FF0D FULLWIDTH HYPHEN-MINUS.
    ["−", [129, 124]]
  ];
  function pointer(lead, trail) {
    return (lead - (lead < 160 ? 129 : 193)) * 188 + trail - (trail < 127 ? 64 : 65);
  }
  function buildTable() {
    const decoder = new TextDecoder("shift_jis");
    const map = new Map(SPECIAL);
    const setIfNew = (ch, bytes) => {
      if (Array.from(ch).length !== 1 || ch === "�" || map.has(ch)) return;
      const cp = ch.codePointAt(0);
      if (cp >= 57344 && cp <= 63743) return;
      map.set(ch, bytes);
    };
    for (let b = 0; b <= 127; b++) setIfNew(decoder.decode(new Uint8Array([b])), [b]);
    for (let b = 161; b <= 223; b++) setIfNew(decoder.decode(new Uint8Array([b])), [b]);
    for (let lead = 129; lead <= 252; lead++) {
      if (!(lead >= 129 && lead <= 159 || lead >= 224 && lead <= 252)) continue;
      for (let trail = 64; trail <= 252; trail++) {
        if (!(trail >= 64 && trail <= 126 || trail >= 128 && trail <= 252)) continue;
        const p = pointer(lead, trail);
        if (p >= NEC_IBM_FIRST && p <= NEC_IBM_LAST) continue;
        setIfNew(decoder.decode(new Uint8Array([lead, trail])), [lead, trail]);
      }
    }
    return map;
  }
  function toPercentByte(b) {
    return `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  function shiftJisEncode(value) {
    if (!table) table = buildTable();
    let out = "";
    for (const ch of value) {
      const bytes = table.get(ch) ?? [63];
      for (const b of bytes) out += toPercentByte(b);
    }
    return out;
  }

  // scripts/musicbrainz-work-lyrics-search/src/sites/kashinavi.ts
  var RESULT_HEADERS = ["曲名", "歌手名", "歌い出し", "ミニ情報"];
  function stripHeaderPrefix(s) {
    return s.replace(/^[-\s]*◆\s*/, "");
  }
  function ownRows(table2) {
    return Array.from(table2.querySelectorAll(":scope > tr, :scope > thead > tr, :scope > tbody > tr"));
  }
  function isHeaderRow(tr) {
    const headers = Array.from(tr.querySelectorAll(":scope > td")).map((td) => stripHeaderPrefix(text(td)));
    return RESULT_HEADERS.every((h) => headers.includes(h));
  }
  function findResultTable(doc) {
    for (const table2 of Array.from(doc.querySelectorAll("table"))) {
      if (ownRows(table2).some(isHeaderRow)) return table2;
    }
    return null;
  }
  function oldLyricsUrl(origin, url) {
    const m = /\/lyrics\/(\d+)\/?$/.exec(url);
    return m ? `${origin}/song_view.html?${m[1]}` : url;
  }
  var NO_HITS = "該当データがありませんでした";
  var kashinavi = {
    id: "kashinavi",
    name: "歌詞ナビ",
    origin: "https://kashinavi.com",
    charset: "shift_jis",
    buildUrl(q) {
      return withParams(
        "https://kashinavi.com/search.php",
        { kyoku: q.title, kashu: q.artist, sakushi: q.lyricist, sakkyoku: q.composer, start: "1" },
        shiftJisEncode
      );
    },
    parse(doc, origin) {
      const table2 = findResultTable(doc);
      if (!table2) return [];
      const rows = [];
      for (const tr of ownRows(table2)) {
        const cells = tr.querySelectorAll(":scope > td");
        const link = cells[1]?.querySelector("a[href*='/lyrics/']");
        if (!link) continue;
        const url = abs(origin, link.getAttribute("href"));
        if (!url) continue;
        rows.push(row({ url: oldLyricsUrl(origin, url), title: text(link), artist: text(cells[2]?.querySelector("a")) }));
      }
      return rows;
    },
    noHits(doc) {
      return !findResultTable(doc) && Array.from(doc.querySelectorAll("p")).some((p) => text(p).startsWith(NO_HITS));
    }
  };

  // scripts/musicbrainz-work-lyrics-search/src/sites/petitlyrics.ts
  var petitlyrics = {
    id: "petitlyrics",
    name: "プチリリ",
    origin: "https://petitlyrics.com",
    buildUrl(q) {
      return withParams("https://petitlyrics.com/search_lyrics", { title: q.title, artist: q.artist });
    },
    parse(doc, origin) {
      const rows = [];
      for (const title of Array.from(doc.querySelectorAll("#lyrics_list .lyrics-list-title"))) {
        const link = title.closest("a");
        const cell = title.closest("td");
        if (!link || !cell) continue;
        const url = abs(origin, link.getAttribute("href"));
        if (!url) continue;
        rows.push(row({ url, title: text(title), artist: text(cell.querySelector(".lyrics-list-artist")) }));
      }
      return rows;
    }
  };

  // scripts/musicbrainz-work-lyrics-search/src/sites/uta-net.ts
  var utaNet = {
    id: "uta-net",
    name: "歌ネット",
    origin: "https://www.uta-net.com",
    emptyStatus: 404,
    buildUrl(q) {
      return withParams("https://www.uta-net.com/search/", { target: "songtitle", type: "in", Keyword: q.title });
    },
    parse(doc, origin) {
      const rows = [];
      for (const tr of Array.from(doc.querySelectorAll("table tbody tr"))) {
        const title = tr.querySelector(".songlist-title");
        const link = tr.querySelector("td a");
        if (!title || !link) continue;
        const url = abs(origin, link.getAttribute("href"));
        if (!url) continue;
        const cells = tr.querySelectorAll("td");
        rows.push(
          row({
            url,
            title: text(title),
            artist: text(cells[1]),
            lyricist: text(cells[2]),
            composer: text(cells[3])
          })
        );
      }
      return rows;
    }
  };

  // scripts/musicbrainz-work-lyrics-search/src/sites/utaten.ts
  function writers(cell, label) {
    if (!cell) return "";
    const p = Array.from(cell.querySelectorAll("p")).find((x) => text(x).startsWith(label));
    return p ? Array.from(p.querySelectorAll(".songWriters a")).map(text).filter(Boolean).join(" / ") : "";
  }
  var TIE_IN = /\s*[(（][^()（）]*(?:主題歌|挿入歌|テーマ|オープニング|エンディング|イメージソング|CMソング|CM曲|タイアップ|応援ソング)[^()（）]*[)）]\s*$/;
  function stripTieIn(title) {
    let out = title;
    for (let next = out.replace(TIE_IN, ""); next !== out && next; next = out.replace(TIE_IN, "")) out = next;
    return out;
  }
  var utaten = {
    id: "utaten",
    name: "UtaTen",
    origin: "https://utaten.com",
    // UtaTen answers a search that has no Referer with an empty page. The userscript manager sends
    // none, so the request names the site itself.
    headers: { Referer: "https://utaten.com/" },
    buildUrl(q) {
      return withParams("https://utaten.com/search", { title: q.title, artist_name: q.artist, lyricist: q.lyricist, composer: q.composer });
    },
    parse(doc, origin) {
      const rows = [];
      for (const tr of Array.from(doc.querySelectorAll("table.searchResult tr"))) {
        const link = tr.querySelector(".searchResult__title a");
        if (!link) continue;
        const url = abs(origin, link.getAttribute("href"));
        if (!url) continue;
        const writersCell = tr.querySelector(".searchResult__lyricist");
        const title = text(link);
        const matchTitle = stripTieIn(title);
        rows.push(
          row({
            url,
            title,
            ...matchTitle !== title ? { matchTitle } : {},
            artist: text(tr.querySelector(".searchResult__artist > p a")),
            lyricist: writers(writersCell, "作詞"),
            composer: writers(writersCell, "作曲")
          })
        );
      }
      return rows;
    }
  };

  // scripts/musicbrainz-work-lyrics-search/src/sites/index.ts
  var SITES = [jLyric, utaten, utaNet, kashinavi, petitlyrics, joysound];
  var MUSIXMATCH_SEARCH = "https://www.musixmatch.com/search";

  // lib/dom.ts
  function el(doc, tag, className = "", text2 = "") {
    const e = doc.createElement(tag);
    if (className) e.className = className;
    if (text2) e.textContent = text2;
    return e;
  }
  function statusRegion(doc, className) {
    const e = el(doc, "span", className);
    e.setAttribute("role", "status");
    e.setAttribute("aria-live", "polite");
    return e;
  }

  // scripts/musicbrainz-work-lyrics-search/src/normalize.ts
  var STRIP = /[\s　・･·,，、]/g;
  function fold(s) {
    return s.normalize("NFKC").toLowerCase().replace(STRIP, "");
  }
  function splitNames(s) {
    return s.split(" / ").map((n) => n.trim()).filter((n) => n.length > 0);
  }
  function swapped(s) {
    const parts = s.normalize("NFKC").trim().split(/\s+/);
    return parts.length === 2 ? `${parts[1]} ${parts[0]}` : null;
  }
  function prepareName(n) {
    const sw = swapped(n);
    return { folded: fold(n), swapped: sw === null ? null : fold(sw) };
  }
  function prepareNames(s) {
    return splitNames(s).map(prepareName);
  }
  function preparedMatch(a, b) {
    if (!a.folded || !b.folded) return false;
    return a.folded === b.folded || a.swapped !== null && a.swapped === b.folded || b.swapped !== null && b.swapped === a.folded;
  }
  function preparedNamesOverlap(a, b) {
    const bs = prepareNames(b);
    return a.some((x) => bs.some((y) => preparedMatch(x, y)));
  }

  // scripts/musicbrainz-work-lyrics-search/src/types.ts
  var FIELDS = ["title", "artist", "lyricist", "composer"];

  // scripts/musicbrainz-work-lyrics-search/src/query.ts
  function searchQuery(q) {
    const out = { ...q };
    for (const f of FIELDS) {
      if (f !== "title" && splitNames(q[f]).length > 1) out[f] = "";
    }
    return out;
  }

  // scripts/musicbrainz-work-lyrics-search/src/rank.ts
  function prepareQuery(query) {
    return {
      blank: { title: !query.title.trim(), artist: !query.artist.trim(), lyricist: !query.lyricist.trim(), composer: !query.composer.trim() },
      title: fold(query.title),
      names: { artist: prepareNames(query.artist), lyricist: prepareNames(query.lyricist), composer: prepareNames(query.composer) }
    };
  }
  function fieldMatches(field, query, value) {
    if (query.blank[field] || !value.trim()) return false;
    if (field === "title") return query.title.length > 0 && query.title === fold(value);
    return preparedNamesOverlap(query.names[field], value);
  }
  function rowFieldMatches(field, query, row2) {
    if (field === "title" && row2.matchTitle !== void 0 && fieldMatches(field, query, row2.matchTitle)) return true;
    return fieldMatches(field, query, row2[field]);
  }
  function scorePrepared(query, row2) {
    const matched = FIELDS.filter((f) => rowFieldMatches(f, query, row2));
    return { row: row2, score: matched.length, matched };
  }
  function rankRows(query, rows) {
    const prepared = prepareQuery(query);
    return rows.map((row2) => scorePrepared(prepared, row2)).sort((a, b) => b.score - a.score);
  }

  // scripts/musicbrainz-work-lyrics-search/src/ui.ts
  var MARKER = "mb-lyrics";
  var NAME_INPUT = "#id-edit-work\\.name";
  var LABELS = { title: "Title", artist: "Artist", lyricist: "Lyricist", composer: "Composer" };
  var STYLE = `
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
  var STYLE_ID = `${MARKER}-style`;
  function installStyle(doc) {
    if (doc.getElementById(STYLE_ID)) return;
    const style = el(doc, "style", STYLE_ID, STYLE);
    style.id = STYLE_ID;
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  function enhancePage(doc, info, deps) {
    const editor = doc.querySelector("#external-links-editor");
    const anchor = editor?.closest("fieldset");
    if (!anchor) return null;
    installStyle(doc);
    const panel = el(doc, "fieldset", `${MARKER}-panel`);
    panel.classList.add(MARKER);
    panel.appendChild(el(doc, "legend", `${MARKER}-legend`, `Lyrics search (${deps.version})`));
    const fields = el(doc, "div", `${MARKER}-fields`);
    const inputs = {};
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
    const status = statusRegion(doc, `${MARKER}-status`);
    const lookupRetry = el(doc, "button", `${MARKER}-lookup-retry`, "Retry lookup");
    lookupRetry.type = "button";
    lookupRetry.hidden = true;
    const addStatus = statusRegion(doc, `${MARKER}-add-status`);
    controls.append(search, musixmatch, status, lookupRetry, addStatus);
    panel.appendChild(controls);
    const query = () => ({
      title: inputs.title.value.trim(),
      artist: inputs.artist.value.trim(),
      lyricist: inputs.lyricist.value.trim(),
      composer: inputs.composer.value.trim()
    });
    const edited = { title: false, artist: false, lyricist: false, composer: false };
    let artistPartial = false;
    let partialPages = 0;
    const siteQuery = (q) => {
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
    const followName = (e) => {
      const target = e.target;
      if (edited.title || !target || typeof target.matches !== "function" || !target.matches(NAME_INPUT)) return;
      inputs.title.value = target.value;
      updateMusixmatch();
    };
    doc.addEventListener("input", followName, true);
    doc.addEventListener("change", followName, true);
    const fillEmpty = (f, value) => {
      if (!edited[f] && !inputs[f].value) inputs[f].value = value;
    };
    updateMusixmatch();
    const views = deps.sites.map((site) => {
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
      const view = { site, status: siteStatus, retry, rows, seq: 0 };
      retry.addEventListener("click", () => void searchSite(view, query()));
      return view;
    });
    function renderRow(scored, links) {
      const li = el(doc, "li", `${MARKER}-row`);
      const link = el(doc, "a", `${MARKER}-link`);
      link.href = scored.row.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      const parts = [
        ["title", ""],
        ["artist", ""],
        ["lyricist", "作詞 "],
        ["composer", "作曲 "]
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
          const hadFocus = doc.activeElement === add;
          add.disabled = true;
          addStatus.textContent = "";
          let result;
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
            addStatus.textContent = result === "unconfirmed" ? `Not confirmed: ${scored.row.url} is still a draft in the external links editor, click Add to try again` : error ? `Could not add: ${error}, paste the URL by hand` : "Could not add, paste the URL by hand";
            add.disabled = false;
            if (giveBack) add.focus();
          }
        });
        li.appendChild(add);
      }
      return li;
    }
    async function searchSite(view, q) {
      const seq = ++view.seq;
      view.retry.hidden = true;
      view.status.textContent = "Searching…";
      view.rows.replaceChildren();
      try {
        const text2 = await deps.fetchText(view.site.buildUrl(siteQuery(q)), view.site.charset, view.site.emptyStatus, view.site.headers);
        if (seq !== view.seq) return;
        const parsed = new doc.defaultView.DOMParser().parseFromString(text2, "text/html");
        const rows = view.site.parse(parsed, view.site.origin);
        if (rows.length === 0) {
          view.status.textContent = text2.length > 1e3 && !view.site.noHits?.(parsed) ? "No results parsed" : "No results";
          return;
        }
        view.status.textContent = `${rows.length} result${rows.length === 1 ? "" : "s"}`;
        const links = deps.readLinks();
        for (const scored of rankRows(q, rows)) view.rows.appendChild(renderRow(scored, links));
      } catch (e) {
        if (seq !== view.seq) return;
        view.status.textContent = `Request failed: ${e.message}`;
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
    fields.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!e.repeat) void runSearch();
    });
    const setArtistPending = (pending) => {
      inputs.artist.placeholder = pending ? "Looking up…" : "";
      if (pending) inputs.artist.setAttribute("aria-busy", "true");
      else inputs.artist.removeAttribute("aria-busy");
    };
    const fillWorkCredits = (credits) => {
      for (const f of ["title", "lyricist", "composer"]) fillEmpty(f, credits[f]);
      status.textContent = "Looking up the artist in the recordings…";
      setArtistPending(true);
      updateMusixmatch();
    };
    async function lookup(mbid) {
      lookupRetry.hidden = true;
      status.textContent = "Looking up MusicBrainz…";
      try {
        const people = await deps.lookupPeople(mbid, fillWorkCredits);
        setArtistPending(false);
        for (const f of ["lyricist", "composer"]) fillEmpty(f, people[f]);
        const fewer = artistPartial && people.artistIncomplete === true && (people.artistPages ?? 0) < partialPages;
        if (!edited.artist && (!inputs.artist.value || artistPartial) && !fewer) {
          inputs.artist.value = people.artist;
          artistPartial = people.artistSampled === true || people.artistIncomplete === true;
          partialPages = people.artistIncomplete ? people.artistPages ?? 0 : 0;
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

  // scripts/musicbrainz-work-lyrics-search/src/main.ts
  var VERSION = true ? "1.0.7" : "dev";
  function pageInfo(doc, href) {
    let path;
    try {
      path = new URL(href).pathname;
    } catch {
      return null;
    }
    const title = doc.querySelector(NAME_INPUT)?.value ?? "";
    const mbid = mbidFromUrl(href);
    if (mbid) return { kind: "edit", mbid, title };
    if (path === "/work/create") return { kind: "create", mbid: null, title };
    return null;
  }
  function enhance(doc, deps) {
    if (doc.querySelector(`.${MARKER}`)) return "present";
    const info = pageInfo(doc, doc.location.href);
    if (!info) return "none";
    return enhancePage(doc, info, deps) ? "added" : "none";
  }
  var MOUNT_ATTEMPTS = 60;
  function mountWhenReady(doc, deps, attempts = MOUNT_ATTEMPTS) {
    let tries = 0;
    const timer = setInterval(() => {
      if (enhance(doc, deps) !== "none" || ++tries >= attempts) clearInterval(timer);
    }, 1e3);
  }
  function start() {
    const schedule = createRequestQueue();
    const deps = {
      version: VERSION,
      sites: SITES,
      fetchText: (url, charset, emptyStatus, headers) => gmFetchText(url, charset, GM_xmlhttpRequest, emptyStatus, headers),
      lookupPeople: (mbid, onWork) => lookupWorkPeople(mbid, (url) => fetchJson(url, { schedule }), onWork),
      readLinks: () => readLinks(document),
      addLink: (url) => addLink(document, url)
    };
    mountWhenReady(document, deps);
  }
  if (typeof window !== "undefined" && typeof document !== "undefined" && /(^|\.)musicbrainz\.org$/.test(window.location.hostname)) {
    start();
  }
})();
