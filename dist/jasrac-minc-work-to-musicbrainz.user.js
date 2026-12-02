// ==UserScript==
// @name         JASRAC / MINC work to MusicBrainz
// @namespace    https://github.com/ibmibmibm/userscripts
// @version      1.1.1
// @description  Create or update a MusicBrainz work from a J-WID (JASRAC) or MINC (音楽権利情報検索ナビ) work detail page, with ISWC, codes, credits, and edit note prefilled
// @author       Shen-Ta Hsieh
// @downloadURL  https://github.com/ibmibmibm/userscripts/raw/main/dist/jasrac-minc-work-to-musicbrainz.user.js
// @updateURL    https://github.com/ibmibmibm/userscripts/raw/main/dist/jasrac-minc-work-to-musicbrainz.user.js
// @match        https://www2.jasrac.or.jp/eJwid/main?trxID=F20101*
// @match        https://www.minc.or.jp/saku/detail/*
// @match        https://musicbrainz.org/*
// @match        https://beta.musicbrainz.org/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-end
// ==/UserScript==
"use strict";
(() => {
  // lib/musicbrainz-json.ts
  function str(v) {
    return typeof v === "string" && v.length > 0 ? v : null;
  }
  function arr(v) {
    return Array.isArray(v) ? v : [];
  }
  function isJson(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  function objects(v) {
    return arr(v).filter(isJson);
  }
  function strings(v) {
    return arr(v).filter((s) => typeof s === "string");
  }
  function luceneQuote(s) {
    return '"' + s.replace(/(["\\])/g, "\\$1") + '"';
  }
  var MBID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  function parseMbRef(text, entity) {
    const t = text.trim();
    if (new RegExp(`^${MBID_PATTERN}$`, "i").test(t)) return t.toLowerCase();
    let url;
    try {
      url = new URL(t);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase();
    if (host !== "musicbrainz.org" && !host.endsWith(".musicbrainz.org")) return null;
    const m = new RegExp(`^/${entity}/(${MBID_PATTERN})(?:/|$)`, "i").exec(url.pathname);
    return m ? m[1].toLowerCase() : null;
  }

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

  // lib/musicbrainz-queue.ts
  var MB_REQUEST_GAP_MS = 1e3;
  function defaultSleep(ms, signal) {
    return abortableSleep(ms, signal).catch(() => {
    });
  }
  function createRequestQueue(opts = {}) {
    const gap = opts.gap ?? MB_REQUEST_GAP_MS;
    const now = opts.now ?? (() => performance.now());
    const sleep = opts.sleep ?? defaultSleep;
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

  // scripts/jasrac-minc-work-to-musicbrainz/src/musicbrainz.ts
  var WS = "https://musicbrainz.org/ws/2/";
  var MbNotFound = class extends Error {
    constructor() {
      super("Work not found");
      this.name = "MbNotFound";
    }
  };
  var shared = createRequestQueue();
  function request(path, opts) {
    return mbGetJson(WS + path, {
      queue: opts.queue ?? shared,
      fetchFn: opts.fetchFn,
      sleep: opts.sleep,
      random: opts.random,
      retries503: 2,
      retryDelayMs: 2e3,
      signal: opts.signal,
      notFound: () => new MbNotFound()
    });
  }
  function iswcQuery(iswc) {
    return `iswc:${luceneQuote(iswc)}`;
  }
  function titleQuery(title) {
    return `work:${luceneQuote(title)}`;
  }
  function toWorkHit(json) {
    const j = json ?? {};
    const writers = objects(j.relations).filter((r) => isJson(r.artist)).map((r) => `${str(r.artist.name) ?? ""} (${str(r.type) ?? ""})`).join(", ");
    return {
      mbid: str(j.id) ?? "",
      title: str(j.title) ?? "",
      type: str(j.type),
      iswcs: strings(j.iswcs),
      disambiguation: str(j.disambiguation),
      writers
    };
  }
  function toRelation(r) {
    const target = r.artist ?? r.label;
    if (!isJson(target)) return null;
    return {
      linkTypeId: str(r["type-id"]) ?? "",
      targetType: r.artist ? "artist" : "label",
      mbid: (str(target.id) ?? "").toLowerCase(),
      name: str(target.name) ?? "",
      sortName: str(target["sort-name"]) ?? "",
      credit: str(r["target-credit"]) ?? "",
      attributes: strings(r.attributes),
      attributeIds: isJson(r["attribute-ids"]) ? strings(Object.values(r["attribute-ids"])) : []
    };
  }
  function toMbWork(json) {
    const j = json ?? {};
    return {
      mbid: str(j.id) ?? "",
      title: str(j.title) ?? "",
      type: str(j.type),
      languages: strings(j.languages),
      iswcs: strings(j.iswcs),
      attributes: objects(j.attributes).map((a) => ({ type: str(a.type) ?? "", value: str(a.value) ?? "" })),
      relations: objects(j.relations).map(toRelation).filter((r) => r !== null)
    };
  }
  async function search(query, opts) {
    const body = await request(`work/?fmt=json&limit=25&query=${encodeURIComponent(query)}`, opts);
    return objects(body?.works).map(toWorkHit);
  }
  async function searchByIswc(iswc, opts = {}) {
    const hits = await search(iswcQuery(iswc), opts);
    return hits.filter((h) => h.iswcs.includes(iswc));
  }
  async function searchByTitle(title, opts = {}) {
    return search(titleQuery(title), opts);
  }
  function toEntityHit(json) {
    const j = json ?? {};
    const area = isJson(j.area) ? str(j.area.name) : null;
    return {
      mbid: (str(j.id) ?? "").toLowerCase(),
      name: str(j.name) ?? "",
      sortName: str(j["sort-name"]) ?? "",
      aliases: objects(j.aliases).flatMap((a) => [str(a.name), str(a["sort-name"])].filter((s) => !!s)),
      disambiguation: str(j.disambiguation),
      type: str(j.type),
      area
    };
  }
  async function searchEntities(type, name, opts = {}) {
    const body = await request(`${type}/?fmt=json&limit=10&query=${encodeURIComponent(luceneQuote(name))}`, opts);
    return objects(type === "artist" ? body?.artists : body?.labels).map(toEntityHit);
  }
  function checkWork(json, mbid) {
    const id = isJson(json) ? str(json.id) : null;
    if (id === null) throw new Error("MusicBrainz returned no work for this MBID");
    if (id.toLowerCase() !== mbid.toLowerCase()) throw new Error(`MusicBrainz returned another work (${id})`);
    const j = json;
    const readable = [
      ["iswcs", (v) => typeof v === "string"],
      ["attributes", isJson],
      ["relations", isJson]
    ];
    for (const [field, member] of readable) {
      const list = j[field];
      if (!Array.isArray(list) || !list.every(member)) throw new Error(`MusicBrainz returned an unreadable ${field} list`);
    }
  }
  async function lookupWork(mbid, opts = {}) {
    const json = await request(`work/${mbid}?fmt=json&inc=artist-rels+label-rels`, opts);
    checkWork(json, mbid);
    return toMbWork(json);
  }
  function parseWorkRef(text) {
    return parseMbRef(text, "work");
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/parser.ts
  var PARSED_PARTS = {
    jwid: {
      regions: [
        ".baseinfo--name",
        ".baseinfo--code",
        ".baseinfo--iswc",
        "table.detail",
        "div#tab-def",
        "section.content-block",
        "section[data-role='artist']"
      ].join(", "),
      classes: ["baseinfo--name", "baseinfo--code", "baseinfo--iswc", "detail", "auto", "PC", "content-block"],
      ids: ["tab-def"],
      dataRoles: ["artist"]
    },
    minc: {
      regions: "#jasrac-area, #nextone-area",
      classes: [],
      ids: ["jasrac-area", "nextone-area"],
      dataRoles: []
    }
  };
  function textOf(el2) {
    return (el2?.textContent ?? "").replace(/\u00a0/g, " ").trim();
  }
  function orNull(s) {
    return s.length > 0 ? s : null;
  }
  function iswcOf(s) {
    const v = s.replace(/\s+/g, "");
    return /^T-\d{3}\.\d{3}\.\d{3}-\d$/.test(v) ? v : null;
  }
  function jasracCodeOf(s) {
    const v = s.trim();
    return /^\d{3}-\d{4}-\d$/.test(v) ? v : null;
  }
  function nextoneCodeOf(s) {
    const v = s.trim();
    return /^N\d{8}$/.test(v) ? v : null;
  }
  function cellLines(td) {
    const lines = [];
    let current = "";
    for (const node of Array.from(td.childNodes)) {
      if (node.nodeType === 1 && node.tagName === "BR") {
        lines.push(current);
        current = "";
      } else {
        current += node.textContent ?? "";
      }
    }
    lines.push(current);
    return lines.map((l) => {
      const t = l.replace(/\u00a0/g, " ").trim();
      return t === "" || t === "－" || t === "-" ? null : t;
    });
  }
  function jwidTitles(doc) {
    const table = Array.from(doc.querySelectorAll("table.detail.auto")).find((t) => t.textContent?.includes("作品タイトル"));
    if (!table) return [];
    const out = [];
    for (const tr of Array.from(table.querySelectorAll("tr"))) {
      const td = tr.querySelectorAll("td");
      if (td.length < 2) continue;
      const kind = textOf(td[0]);
      const [title, kana, romaji] = cellLines(td[1]);
      if (!title) continue;
      out.push({ kind, title, kana: kana ?? null, romaji: romaji ?? null, searchName: /^[＊*]/.test(title) });
    }
    return out;
  }
  function jwidArtists(doc) {
    return Array.from(doc.querySelectorAll("section[data-role='artist'] table.detail tr")).map((tr) => textOf(tr.querySelectorAll("td")[1])).filter((s) => s.length > 0);
  }
  function jwidName(nameEl) {
    let text = "";
    for (const node of Array.from(nameEl.childNodes)) {
      if (node.nodeType === 1) break;
      if (node.nodeType === 3) text += node.textContent ?? "";
    }
    return text.replace(/ /g, " ").trim();
  }
  function jwidIswc(doc) {
    const block2 = doc.querySelector(".baseinfo--iswc");
    if (!block2) return null;
    for (const el2 of Array.from(block2.querySelectorAll("strong, a:not(.ico_info)"))) {
      const iswc = iswcOf(textOf(el2));
      if (iswc) return iswc;
    }
    return iswcOf(textOf(block2).replace(/^ISWC/, ""));
  }
  function parseJwid(doc) {
    const nameEl = doc.querySelector(".baseinfo--name");
    if (!nameEl) return null;
    const jasracCode = jasracCodeOf(textOf(doc.querySelector(".baseinfo--code strong")));
    const iswc = jwidIswc(doc);
    const table = doc.querySelector("div#tab-def .PC table.detail") ?? doc.querySelector("section.content-block .PC table.detail");
    const credits = [];
    for (const tr of Array.from(table?.querySelectorAll("tr") ?? [])) {
      const td = tr.querySelectorAll("td");
      if (td.length < 3) continue;
      credits.push({
        source: "JASRAC",
        name: textOf(td[1]),
        role: textOf(td[2]),
        trust: orNull(textOf(td[3])),
        society: orNull(textOf(td[4])),
        note: orNull(textOf(td[5]))
      });
    }
    const sourceUrl = jasracCode ? `https://www2.jasrac.or.jp/eJwid/main?trxID=F20101&WORKS_CD=${jasracCode.replace(/-/g, "")}&subSessionID=001&subSession=start` : doc.location.href;
    return {
      site: "jwid",
      sourceUrl,
      title: jwidName(nameEl),
      jasracCode,
      nextoneCode: null,
      iswc,
      titles: jwidTitles(doc),
      artists: jwidArtists(doc),
      credits
    };
  }
  function headerFields(table) {
    const fields = /* @__PURE__ */ new Map();
    for (const tr of Array.from(table.querySelectorAll("tr"))) {
      const th = tr.querySelector("th");
      const td = tr.querySelector("td");
      if (th && td) fields.set(textOf(th), td);
    }
    return fields;
  }
  function nonBlankLines(td) {
    if (!td) return [];
    return cellLines(td).filter((l) => l !== null);
  }
  function splitSlash(s) {
    return s.split(/\s+\/(?:\s+|$)/).map((p) => p.trim());
  }
  function mincJasracCredits(area) {
    const out = [];
    for (const table of Array.from(area.querySelectorAll("table")).slice(1)) {
      const td = table.querySelectorAll("td");
      if (td.length < 2) continue;
      const [role = "", trust = ""] = splitSlash(textOf(td[1]));
      out.push({ source: "JASRAC", name: textOf(td[0]), role, trust: orNull(trust), society: null, note: null });
    }
    return out;
  }
  function mincNextoneCredits(area) {
    const out = [];
    for (const table of Array.from(area.querySelectorAll("table")).slice(1)) {
      const td = table.querySelectorAll("td");
      if (td.length < 2) continue;
      const names = splitSlash(textOf(td[0])).filter((n) => n.length > 0);
      const roles = splitSlash(textOf(td[1]));
      names.forEach((name, i) => {
        out.push({ source: "NexTone", name, role: roles[i] || "不明", trust: null, society: null, note: null });
      });
    }
    return out;
  }
  function parseMinc(doc) {
    const jasracArea = doc.querySelector("#jasrac-area");
    const head = jasracArea?.querySelector("table");
    if (!jasracArea || !head) return null;
    const fields = headerFields(head);
    if (!fields.has("作品名") && !fields.has("作品コード")) return null;
    const title = textOf(fields.get("作品名"));
    const jasracCode = jasracCodeOf(textOf(fields.get("作品コード")));
    const iswc = iswcOf(textOf(fields.get("ISWC")));
    const titles = [{ kind: "正題", title, kana: null, romaji: null, searchName: false }];
    for (const sub of nonBlankLines(fields.get("副題"))) {
      titles.push({ kind: "副題", title: sub, kana: null, romaji: null, searchName: /^[＊*]/.test(sub) });
    }
    const artists = nonBlankLines(fields.get("アーティスト"));
    const credits = mincJasracCredits(jasracArea);
    let nextoneCode = null;
    const nextoneArea = doc.querySelector("#nextone-area");
    const nextoneHead = nextoneArea?.querySelector("table");
    if (nextoneArea && nextoneHead) {
      const nf = headerFields(nextoneHead);
      nextoneCode = nextoneCodeOf(textOf(nf.get("作品コード")));
      for (const sub of nonBlankLines(nf.get("副題"))) {
        if (!titles.some((t) => t.title === sub)) {
          titles.push({ kind: "副題", title: sub, kana: null, romaji: null, searchName: /^[＊*]/.test(sub) });
        }
      }
      for (const a of nonBlankLines(nf.get("アーティスト"))) if (!artists.includes(a)) artists.push(a);
      credits.push(...mincNextoneCredits(nextoneArea));
    }
    const jcd = jasracCode ? jasracCode.replace(/-/g, "") : new URL(doc.location.href).searchParams.get("jcd") ?? "";
    return {
      site: "minc",
      sourceUrl: `https://www.minc.or.jp/saku/detail/?jcd=${jcd}&ncd=${nextoneCode ?? ""}`,
      title,
      jasracCode,
      nextoneCode,
      iswc,
      titles,
      artists,
      credits
    };
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/store.ts
  var CACHE_KEY = "matchCache";
  var RECENT_KEY = "recentEntities";
  var CLEANUP_KEY = "lastCleanup";
  var SNAPSHOT_KEY = "recentSnapshot";
  var DAY_MS = 24 * 3600 * 1e3;
  var MAX_AGE_MS = 365 * DAY_MS;
  var RECENT_CAP = 100;
  var TYPES = ["artist", "label"];
  var MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function matchKey(type, target) {
    return `${type}:${target}`;
  }
  function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  function isMatch(v) {
    return isObject(v) && (v.mbid === null || typeof v.mbid === "string") && typeof v.name === "string" && typeof v.used === "number";
  }
  function readCache(store) {
    const raw = store.get(CACHE_KEY, {});
    const out = {};
    if (isObject(raw)) {
      for (const [k, v] of Object.entries(raw)) if (isMatch(v)) out[k] = v;
    }
    return out;
  }
  function readRecent(store) {
    const raw = store.get(RECENT_KEY, {});
    const out = { artist: {}, label: {} };
    if (!isObject(raw)) return out;
    for (const type of TYPES) {
      const list = raw[type];
      if (!isObject(list)) continue;
      for (const [id, seen] of Object.entries(list)) if (MBID.test(id) && typeof seen === "number") out[type][id] = seen;
    }
    return out;
  }
  function createMatchStore(store, now) {
    return {
      get: (key2) => readCache(store)[key2] ?? null,
      put: (key2, mbid, name) => {
        const cache = readCache(store);
        cache[key2] = { mbid: mbid === null ? null : mbid.toLowerCase(), name, used: now() };
        store.set(CACHE_KEY, cache);
      },
      touch: (key2) => {
        const cache = readCache(store);
        const entry = cache[key2];
        if (!entry) return;
        cache[key2] = { ...entry, used: now() };
        store.set(CACHE_KEY, cache);
      },
      recent: (type) => new Set(Object.keys(readRecent(store)[type]))
    };
  }
  function entryId(v) {
    const id = typeof v === "string" ? v : isObject(v) ? typeof v.gid === "string" ? v.gid : v.id : null;
    return typeof id === "string" && MBID.test(id) ? id.toLowerCase() : null;
  }
  function parseRecent(raw) {
    const out = { artist: [], label: [] };
    if (raw === null) return out;
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      return out;
    }
    if (!isObject(json)) return out;
    for (const type of TYPES) {
      const list = json[type];
      if (!Array.isArray(list)) continue;
      for (const v of list) {
        const id = entryId(v);
        if (id && !out[type].includes(id)) out[type].push(id);
      }
    }
    return out;
  }
  function capped(list) {
    return Object.fromEntries(
      Object.entries(list).sort((a, b) => b[1] - a[1]).slice(0, RECENT_CAP)
    );
  }
  function readSnapshot(store) {
    const raw = store.get(SNAPSHOT_KEY, null);
    if (!isObject(raw)) return null;
    const out = { artist: [], label: [] };
    for (const type of TYPES) {
      const list = raw[type];
      if (Array.isArray(list)) out[type] = list.filter((v) => typeof v === "string");
    }
    return out;
  }
  function syncRecent(store, raw, now) {
    const parsed = parseRecent(raw);
    if (parsed.artist.length === 0 && parsed.label.length === 0) return;
    const before = readSnapshot(store);
    const recent = readRecent(store);
    let copied = false;
    for (const type of TYPES) {
      parsed[type].forEach((id, n) => {
        const was = before ? before[type].indexOf(id) : -1;
        if (before && was !== -1 && was <= n) return;
        recent[type][id] = Math.max(recent[type][id] ?? 0, now - n);
        copied = true;
      });
      recent[type] = capped(recent[type]);
    }
    if (copied) store.set(RECENT_KEY, recent);
    if (JSON.stringify(before) !== JSON.stringify(parsed)) store.set(SNAPSHOT_KEY, parsed);
  }
  function cleanup(store, now) {
    const last = store.get(CLEANUP_KEY, null);
    if (typeof last === "number" && now - last < DAY_MS) return false;
    const limit = now - MAX_AGE_MS;
    const cache = readCache(store);
    store.set(CACHE_KEY, Object.fromEntries(Object.entries(cache).filter(([, v]) => v.used > limit)));
    const recent = readRecent(store);
    for (const type of TYPES) recent[type] = Object.fromEntries(Object.entries(recent[type]).filter(([, seen]) => seen > limit));
    store.set(RECENT_KEY, recent);
    store.set(CLEANUP_KEY, now);
    return true;
  }
  function clearAll(store) {
    store.set(CACHE_KEY, {});
    store.set(RECENT_KEY, { artist: {}, label: {} });
  }
  function inMemoryStore() {
    const data = /* @__PURE__ */ new Map();
    return {
      get: (key2, fallback) => data.has(key2) ? data.get(key2) : fallback,
      set: (key2, value) => {
        data.set(key2, value);
      }
    };
  }

  // lib/dom.ts
  function el(doc, tag, className = "", text = "") {
    const e = doc.createElement(tag);
    if (className) e.className = className;
    if (text) e.textContent = text;
    return e;
  }
  function statusRegion(doc, className) {
    const e = el(doc, "span", className);
    e.setAttribute("role", "status");
    e.setAttribute("aria-live", "polite");
    return e;
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/normalize.ts
  var CJK_CHAR = /[぀-ヿ㐀-䶿一-鿿豈-﫿]/;
  var CJK_ONLY = /^[　-〿぀-ヿ㐀-䶿一-鿿豈-﫿0-9 ]*$/;
  function fold(s) {
    return s.normalize("NFKC").replace(/\s+/g, " ").trim();
  }
  function moveArticle(s) {
    const n = s.normalize("NFKC");
    if (CJK_CHAR.test(n)) return fold(n);
    const m = n.match(/^(.+?)\s{2,}(THE|A|AN)\s*$/i);
    return m ? fold(`${m[2]} ${m[1]}`) : fold(n);
  }
  function displayTitle(title) {
    return moveArticle(title);
  }
  var JP_MARKERS = ["株式会社", "(株)", "有限会社", "合同会社"];
  var LATIN_MARKERS = ["Co., Ltd.", "Co.,Ltd.", "Inc.", "Inc", "Ltd.", "Ltd", "LLC", "Co."];
  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  function findMarker(s) {
    for (const m of JP_MARKERS) {
      if (s.startsWith(m)) return { start: 0, end: m.length };
      if (s.endsWith(m)) return { start: s.length - m.length, end: s.length };
    }
    for (const m of LATIN_MARKERS) {
      const tail = new RegExp(`[ ,]+${escapeRe(m)}$`, "i").exec(s);
      if (tail) return { start: tail.index, end: s.length };
      const head = new RegExp(`^${escapeRe(m)}[ ,]+`, "i").exec(s);
      if (head) return { start: 0, end: head[0].length };
    }
    return null;
  }
  function isCompany(name) {
    return findMarker(fold(name)) !== null;
  }
  function stripCompany(name) {
    const s = fold(name);
    const m = findMarker(s);
    if (!m) return s;
    return fold(`${s.slice(0, m.start)} ${s.slice(m.end)}`);
  }
  function isCjkOnly(s) {
    return CJK_ONLY.test(s);
  }
  function targetName(name) {
    const s = stripCompany(name);
    return isCjkOnly(s) ? s.replace(/ /g, "") : s;
  }
  var RIGHTS_HOLDER = /^権利者[\s　]*/;
  function stripRightsHolder(name) {
    return name.replace(RIGHTS_HOLDER, "");
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/mapping.ts
  var LINK = {
    lyricist: "3e48faba-ec01-47fd-8e89-30e81161661c",
    translator: "da6c5d8a-ce13-474d-9375-61feb29039a5",
    composer: "d59d99ea-23d4-4a80-b066-edca32ee158f",
    writer: "a255bca1-b157-4518-9108-7b147dc3fc68",
    arranger: "d3fd781c-5894-47e2-8c12-86cc0e2c8d08",
    publishing: "05ee6f18-4517-342d-afdf-5897f64276e3"
  };
  var ATTR = {
    additional: "0a5341f8-3b1d-4f99-a0c6-26b7f4e42c7f",
    sub: "4521ce8e-3d24-4b64-9805-59df6f3a4740"
  };
  var ATTR_BY_NAME = { additional: ATTR.additional, sub: ATTR.sub };
  var KNOWN_ATTRS = Object.values(ATTR);
  function attributeKeys(attributes) {
    const keys = attributes.map((a) => ATTR_BY_NAME[a.toLowerCase()] ?? a.toLowerCase()).filter((a) => KNOWN_ATTRS.includes(a));
    return [...new Set(keys)].sort();
  }
  var WORK_ATTR = { jasrac: 3, nextone: 33 };
  var WORK_TYPE_SONG = 17;
  var PUBLISHER = { linkType: LINK.publishing, targetType: "label", attributes: [], label: "publisher" };
  var ROLES = {
    作詞: { linkType: LINK.lyricist, targetType: "artist", attributes: [], label: "lyricist" },
    補詞: { linkType: LINK.lyricist, targetType: "artist", attributes: [ATTR.additional], label: "additional lyricist" },
    訳詞: { linkType: LINK.translator, targetType: "artist", attributes: [], label: "translator" },
    作曲: { linkType: LINK.composer, targetType: "artist", attributes: [], label: "composer" },
    編曲: { linkType: LINK.arranger, targetType: "artist", attributes: [], label: "arranger" },
    作曲作詞: { linkType: LINK.writer, targetType: "artist", attributes: [], label: "writer" },
    不明: { linkType: LINK.writer, targetType: "artist", attributes: [], label: "writer" },
    出版者: PUBLISHER,
    出版社: PUBLISHER,
    サブ出版: { linkType: LINK.publishing, targetType: "label", attributes: [ATTR.sub], label: "sub-publisher" }
  };
  var BASE_LABEL = {
    [LINK.lyricist]: "lyricist",
    [LINK.translator]: "translator",
    [LINK.composer]: "composer",
    [LINK.writer]: "writer",
    [LINK.arranger]: "arranger",
    [LINK.publishing]: "publisher"
  };
  function relLabel(linkType, attributes) {
    const keys = attributeKeys(attributes);
    const base = BASE_LABEL[linkType] ?? linkType;
    return `${keys.includes(ATTR.additional) ? "additional " : ""}${keys.includes(ATTR.sub) ? "sub-" : ""}${base}`;
  }
  function sameSet(a, b) {
    return a.length === b.length && a.every((x) => b.includes(x));
  }
  function mapCredits(credits) {
    const rels = [];
    const skipped = [];
    for (const credit of credits) {
      let name = credit.name;
      let map;
      if (fold(name).toUpperCase() === "UNKNOWN PUBLISHER") {
        skipped.push({ credit, reason: "unknown publisher" });
        continue;
      }
      if (RIGHTS_HOLDER.test(name)) {
        name = stripRightsHolder(name);
        if (!isCompany(name)) {
          skipped.push({ credit, reason: "rights holder" });
          continue;
        }
        map = PUBLISHER;
      } else {
        map = ROLES[fold(credit.role)];
      }
      const target = map ? targetName(name) : "";
      if (!map || target.length === 0) {
        skipped.push({ credit, reason: "not mapped" });
        continue;
      }
      const existing = rels.find(
        (r) => r.linkType === map.linkType && r.target === target && sameSet(r.attributes, map.attributes)
      );
      if (existing) {
        existing.from.push(credit);
      } else {
        rels.push({ ...map, attributes: [...map.attributes], target, mbid: null, from: [credit] });
      }
    }
    return { rels, skipped };
  }
  function workKind(credits) {
    const roles = credits.map((c) => fold(c.role));
    return roles.some((r) => r.includes("詞")) ? "song" : "unknown";
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/diff.ts
  function hasAttribute(mb, type, value) {
    return value !== null && mb.attributes.some((a) => a.type === type && a.value === value);
  }
  function relKey(linkType, name) {
    return `${linkType}
${name.toLowerCase()}`;
  }
  function relAttributes(r) {
    return attributeKeys([...r.attributes, ...r.attributeIds]).join(" ");
  }
  function indexRels(mb) {
    const index = /* @__PURE__ */ new Map();
    for (const rel of mb.relations) {
      const entry = { rel, attributes: relAttributes(rel) };
      const names = rel.credit === "" ? [rel.name, rel.sortName] : [rel.name, rel.sortName, rel.credit];
      const keys = new Set(names.map((name) => relKey(rel.linkTypeId, targetName(name))));
      for (const key2 of keys) {
        const list = index.get(key2);
        if (list) list.push(entry);
        else index.set(key2, [entry]);
      }
    }
    return index;
  }
  function compareRels(mb, seeds) {
    const rels = [];
    const mismatches = [];
    const ambiguous = [];
    const index = indexRels(mb);
    for (const seed of seeds) {
      const same = seed.mbid ? mb.relations.filter((r) => r.linkTypeId === seed.linkType && r.mbid === seed.mbid).map((rel) => ({ rel, attributes: relAttributes(rel) })) : index.get(relKey(seed.linkType, seed.target)) ?? [];
      if (!seed.mbid && new Set(same.map((r) => r.rel.mbid).filter((m) => m !== "")).size > 1) {
        ambiguous.push({ seed, existing: same.map((r) => r.rel) });
        continue;
      }
      const want = attributeKeys(seed.attributes).join(" ");
      if (same.some((r) => r.attributes === want)) continue;
      if (same.length > 0) mismatches.push({ seed, existing: same.map((r) => r.rel) });
      else rels.push(seed);
    }
    return { rels, mismatches, ambiguous };
  }
  function diffWork(info, seeds, kind, mb) {
    const { rels, mismatches, ambiguous } = compareRels(mb, seeds);
    return {
      iswc: info.iswc !== null && !mb.iswcs.includes(info.iswc) ? info.iswc : null,
      jasracCode: info.jasracCode !== null && !hasAttribute(mb, "JASRAC ID", info.jasracCode) ? info.jasracCode : null,
      nextoneCode: info.nextoneCode !== null && !hasAttribute(mb, "NexTone ID", info.nextoneCode) ? info.nextoneCode : null,
      typeId: kind === "song" && mb.type === null ? WORK_TYPE_SONG : null,
      rels,
      mismatches,
      ambiguous,
      iswcIndex: mb.iswcs.length,
      attributeIndex: mb.attributes.length
    };
  }
  function isEmpty(diff) {
    return diff.iswc === null && diff.jasracCode === null && diff.nextoneCode === null && diff.typeId === null && diff.rels.length === 0;
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/match.ts
  function key(name) {
    return targetName(fold(name)).toLowerCase();
  }
  function sameName(names, target) {
    const t = key(target);
    return names.some((n) => n !== "" && key(n) === t);
  }
  function isExact(hit, target) {
    return sameName([hit.name, hit.sortName, ...hit.aliases], target);
  }
  function workTarget(work, type, linkType, target) {
    const sameType = /* @__PURE__ */ new Map();
    const anyType = /* @__PURE__ */ new Map();
    for (const r of work.relations) {
      if (r.targetType !== type || r.mbid === "") continue;
      if (!sameName([r.name, r.sortName, r.credit], target)) continue;
      anyType.set(r.mbid, r.name);
      if (r.linkTypeId === linkType) sameType.set(r.mbid, r.name);
    }
    const found = sameType.size > 0 ? sameType : anyType;
    if (sameType.size > 1) return "conflict";
    if (found.size !== 1) return null;
    const [[mbid, name]] = [...found];
    return { mbid, name };
  }
  function chooseMatch(input) {
    const { type, linkType, target, work, cached, hits, recent } = input;
    const own = work ? workTarget(work, type, linkType, target) : null;
    if (own === "conflict") return { mbid: null, name: target, source: "conflict" };
    if (own) return { ...own, source: "work" };
    if (cached) return { mbid: cached.mbid, name: cached.name, source: "cache" };
    const exact = (hits ?? []).filter((h) => isExact(h, target));
    if (exact.length === 1) return { mbid: exact[0].mbid, name: exact[0].name, source: "exact" };
    const recentExact = exact.filter((h) => recent.has(h.mbid));
    if (recentExact.length === 1) return { mbid: recentExact[0].mbid, name: recentExact[0].name, source: "recent" };
    return { mbid: null, name: target, source: "none" };
  }
  function pickKey(seed) {
    return `${seed.linkType}|${[...seed.attributes].sort().join(" ")}|${matchKey(seed.targetType, seed.target)}`;
  }
  function applyPicks(seeds, picks) {
    const out = [];
    for (const s of seeds) {
      const mbid = picks.get(pickKey(s))?.mbid ?? null;
      const attrs = [...s.attributes].sort().join(" ");
      const same = mbid ? out.find((o) => o.mbid === mbid && o.linkType === s.linkType && [...o.attributes].sort().join(" ") === attrs) : void 0;
      if (same) same.from = [...same.from, ...s.from];
      else out.push({ ...s, mbid });
    }
    return out;
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/pick-cell.ts
  var MARKER = "jasrac-minc-mb";
  function hitText(h, exact, recent) {
    return h.name + (h.disambiguation ? ` (${h.disambiguation})` : "") + (h.type ? ` · ${h.type}` : "") + (h.area ? ` · ${h.area}` : "") + (exact ? " · exact" : "") + (recent ? " · recent" : "");
  }
  function options(s) {
    const hits = Array.isArray(s.lookup) ? s.lookup : [];
    const sorted = [...hits.filter((h) => s.recent.has(h.mbid)), ...hits.filter((h) => !s.recent.has(h.mbid))];
    const out = [{ value: "", text: "name only" }];
    for (const h of sorted) out.push({ value: h.mbid, text: hitText(h, isExact(h, s.target), s.recent.has(h.mbid)) });
    if (s.pick.mbid && !hits.some((h) => h.mbid === s.pick.mbid)) out.push({ value: s.pick.mbid, text: s.pick.name });
    return out;
  }
  function createPickCell(doc, onChange, onRetry) {
    const element = el(doc, "td", `${MARKER}-pick-cell`);
    const select = el(doc, "select", `${MARKER}-pick`);
    select.setAttribute("aria-label", "MusicBrainz entity");
    const link = el(doc, "a", `${MARKER}-pick-link`, "open");
    link.target = "_blank";
    link.rel = "noopener";
    const status = el(doc, "span", `${MARKER}-pick-status`);
    element.append(select, " ", status);
    let shown = "";
    select.addEventListener("change", () => {
      const opt = select.selectedOptions[0];
      if (select.value === "") onChange(null, "");
      else onChange(select.value, opt?.dataset.name ?? opt?.textContent ?? "");
    });
    const render = (s) => {
      const opts = options(s);
      const key2 = JSON.stringify(opts);
      if (key2 !== shown) {
        shown = key2;
        select.textContent = "";
        const hits = Array.isArray(s.lookup) ? s.lookup : [];
        for (const o of opts) {
          const option = el(doc, "option", "", o.text);
          option.value = o.value;
          option.dataset.name = hits.find((h) => h.mbid === o.value)?.name ?? o.text;
          select.appendChild(option);
        }
      }
      select.value = s.pick.mbid ?? "";
      if (s.pick.mbid) {
        link.href = `https://musicbrainz.org/${s.type}/${s.pick.mbid}`;
        if (!link.parentNode) select.after(" ", link);
      } else if (link.parentNode) {
        link.previousSibling?.remove();
        link.remove();
      }
      status.textContent = s.lookup === "loading" ? "looking up…" : s.lookup === "failed" ? "lookup failed " : s.pick.source === "conflict" ? "several on this work, choose one" : "";
      if (s.lookup === "failed") {
        const retry = el(doc, "button", `${MARKER}-pick-retry`, "Retry");
        retry.type = "button";
        retry.addEventListener("click", onRetry);
        status.appendChild(retry);
      }
    };
    return { element, render };
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/note.ts
  var SCRIPT_NAME = "JASRAC / MINC work to MusicBrainz";
  var MAX_PERFORMERS = 10;
  function block(name, lines, omitted) {
    if (omitted) return [`${name} omitted, see source page`, ""];
    const l = lines();
    if (l.length === 0) return [];
    return [name, ...l, ""];
  }
  function creditLines(info) {
    const lines = /* @__PURE__ */ new Set();
    for (const c of info.credits) {
      const prefix = c.source === "NexTone" ? "[NexTone] " : "";
      const paren = c.trust ?? c.society;
      lines.add(`${prefix}${c.role}：${c.name}${paren ? `（${paren}）` : ""}`);
    }
    return [...lines];
  }
  function titleLines(info) {
    return info.titles.map((t) => `${t.kind}：${[t.title, t.kana, t.romaji].filter((s) => s !== null).join(" ／ ")}`);
  }
  function performerLines(info) {
    const lines = info.artists.slice(0, MAX_PERFORMERS);
    if (info.artists.length > MAX_PERFORMERS) lines.push(`… (${info.artists.length})`);
    return lines;
  }
  function buildEditNote(info, version, dropped = /* @__PURE__ */ new Set()) {
    const ids = [];
    if (info.jasracCode) ids.push(`JASRAC ${info.jasracCode}`);
    if (info.nextoneCode) ids.push(`NexTone ${info.nextoneCode}`);
    if (info.iswc) ids.push(`ISWC ${info.iswc}`);
    const header = ids.length > 0 ? `${displayTitle(info.title)} (${ids.join(" / ")})` : displayTitle(info.title);
    return [
      header,
      "",
      ...block("CREDITS", () => creditLines(info), dropped.has("credits")),
      ...block("TITLES", () => titleLines(info), dropped.has("titles")),
      ...block("PERFORMERS", () => performerLines(info), dropped.has("artists")),
      info.sourceUrl,
      `${SCRIPT_NAME} v${version}`
    ].join("\n");
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/seed.ts
  var MAX_URL = 8e3;
  var MB = "https://musicbrainz.org";
  function addAttribute(p, index, typeId, value) {
    p.append(`edit-work.attributes.${index}.type_id`, String(typeId));
    p.append(`edit-work.attributes.${index}.value`, value);
    return index + 1;
  }
  function addRels(p, rels) {
    rels.forEach((r, n) => {
      p.append(`rels.${n}.type`, r.linkType);
      p.append(`rels.${n}.target`, r.mbid ?? r.target);
      r.attributes.forEach((a, k) => p.append(`rels.${n}.attributes.${k}.type`, a));
    });
  }
  function buildCreateUrl(info, seeds, kind, note) {
    const p = new URLSearchParams();
    p.append("edit-work.name", displayTitle(info.title));
    if (info.iswc) p.append("edit-work.iswcs.0", info.iswc);
    let i = 0;
    if (info.jasracCode) i = addAttribute(p, i, WORK_ATTR.jasrac, info.jasracCode);
    if (info.nextoneCode) i = addAttribute(p, i, WORK_ATTR.nextone, info.nextoneCode);
    if (kind === "song") p.append("edit-work.type_id", String(WORK_TYPE_SONG));
    addRels(p, seeds);
    p.append("edit-work.edit_note", note);
    return `${MB}/work/create?${p.toString()}`;
  }
  function buildEditUrl(mbid, diff, note) {
    const p = new URLSearchParams();
    if (diff.iswc) p.append(`edit-work.iswcs.${diff.iswcIndex}`, diff.iswc);
    let i = diff.attributeIndex;
    if (diff.jasracCode) i = addAttribute(p, i, WORK_ATTR.jasrac, diff.jasracCode);
    if (diff.nextoneCode) i = addAttribute(p, i, WORK_ATTR.nextone, diff.nextoneCode);
    if (diff.typeId !== null) p.append("edit-work.type_id", String(diff.typeId));
    addRels(p, diff.rels);
    p.append("edit-work.edit_note", note);
    return `${MB}/work/${mbid}/edit?${p.toString()}`;
  }
  var DROP_ORDER = ["artists", "titles", "credits"];
  function fitUrl(build, info, version) {
    const dropped = [];
    let url = build(buildEditNote(info, version, new Set(dropped)));
    for (const block2 of DROP_ORDER) {
      if (url.length <= MAX_URL) break;
      dropped.push(block2);
      url = build(buildEditNote(info, version, new Set(dropped)));
    }
    if (url.length > MAX_URL) return { oversized: true, length: url.length, dropped };
    return { oversized: false, url, dropped };
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/ui.ts
  var MARKER2 = "jasrac-minc-mb";
  var PANEL_STYLE = "margin:8px 0;padding:8px;border:1px solid #999;background:#f7f7ff;color:#000;font-size:13px;line-height:1.5";
  function enhancePage(doc, initial, deps, dispose) {
    let info = initial;
    const state = {
      seeds: [],
      skipped: [],
      kind: workKind(info.credits),
      hits: [],
      hitsKind: null,
      target: null,
      work: null,
      diff: null,
      seq: 0,
      pageChanged: false,
      search: null,
      searchKind: null,
      titleStatus: false,
      lookup: null
    };
    const panel = el(doc, "div", `${MARKER2}-panel`);
    panel.classList.add(MARKER2);
    panel.style.cssText = PANEL_STYLE;
    const heading = el(doc, "div", `${MARKER2}-heading`, `MusicBrainz (${deps.version})`);
    heading.style.fontWeight = "bold";
    const summary = el(doc, "div", `${MARKER2}-summary`);
    const relsTable = el(doc, "table", `${MARKER2}-rels`);
    const thead = el(doc, "thead");
    const hr = el(doc, "tr");
    for (const h of ["Relationship", "Target", "From", "MusicBrainz"]) hr.appendChild(el(doc, "th", "", h));
    thead.appendChild(hr);
    const tbody = el(doc, "tbody");
    relsTable.append(thead, tbody);
    const skippedLine = el(doc, "div", `${MARKER2}-skipped`);
    const entityLookups = /* @__PURE__ */ new Map();
    const entityAborts = /* @__PURE__ */ new Map();
    const manualPicks = /* @__PURE__ */ new Map();
    const touched = /* @__PURE__ */ new Set();
    let cells = [];
    const currentPicks = () => {
      const picks = /* @__PURE__ */ new Map();
      for (const s of state.seeds) {
        const key2 = pickKey(s);
        if (picks.has(key2)) continue;
        const manual = manualPicks.get(key2);
        if (manual) {
          picks.set(key2, manual);
          continue;
        }
        const name = matchKey(s.targetType, s.target);
        const lookup = entityLookups.get(name);
        const pick = chooseMatch({
          type: s.targetType,
          linkType: s.linkType,
          target: s.target,
          work: state.work,
          cached: deps.matches.get(name),
          hits: Array.isArray(lookup) ? lookup : null,
          recent: deps.matches.recent(s.targetType)
        });
        if (pick.source === "cache" && !touched.has(name)) {
          touched.add(name);
          deps.matches.touch(name);
        }
        picks.set(key2, pick);
      }
      return picks;
    };
    const pickedSeeds = () => applyPicks(state.seeds, shownPicks);
    let shownPicks = /* @__PURE__ */ new Map();
    const samePicks = (a, b) => a.size === b.size && [...a].every(([k, p]) => b.has(k) && b.get(k).mbid === p.mbid);
    const renderPicks = () => {
      const picks = currentPicks();
      shownPicks = picks;
      for (const c of cells) {
        c.cell.render({
          type: c.type,
          target: c.target,
          lookup: entityLookups.get(c.name) ?? "loading",
          pick: picks.get(c.key),
          recent: deps.matches.recent(c.type)
        });
      }
      if (!state.work) return picks;
      const before = JSON.stringify(state.diff);
      state.diff = diffWork(info, applyPicks(state.seeds, picks), state.kind, state.work);
      if (JSON.stringify(state.diff) !== before) renderDiff();
      return picks;
    };
    let lookupChain = Promise.resolve();
    const startEntityLookup = (name, type, target) => {
      if (dispose?.aborted) return;
      entityAborts.get(name)?.abort();
      const ctl = new AbortController();
      entityAborts.set(name, ctl);
      entityLookups.set(name, "loading");
      renderPicks();
      lookupChain = lookupChain.then(() => {
        if (ctl.signal.aborted) return;
        return deps.searchEntities(type, target, ctl.signal).then(
          (hits) => {
            if (ctl.signal.aborted || !panel.isConnected) return;
            entityLookups.set(name, hits);
            renderPicks();
          },
          () => {
            if (ctl.signal.aborted || !panel.isConnected) return;
            entityLookups.set(name, "failed");
            renderPicks();
          }
        );
      });
    };
    const ensureEntityLookups = () => {
      for (const s of state.seeds) {
        const name = matchKey(s.targetType, s.target);
        if (!entityLookups.has(name)) startEntityLookup(name, s.targetType, s.target);
      }
    };
    const choosePick = (key2, name, target, mbid, entityName) => {
      manualPicks.set(key2, mbid ? { mbid, name: entityName, source: "manual" } : { mbid: null, name: target, source: "manual" });
      deps.matches.put(name, mbid, mbid ? entityName : target);
      clearFallback();
      renderPicks();
    };
    const rememberPicks = (picks, exported) => {
      const rel = (linkType, attributes, mbid) => `${linkType}|${[...attributes].sort().join(" ")}|${mbid}`;
      const sent = new Set(exported.filter((e) => e.mbid).map((e) => rel(e.linkType, e.attributes, e.mbid)));
      for (const s of state.seeds) {
        const p = picks.get(pickKey(s));
        if (!p?.mbid || p.source !== "exact" && p.source !== "recent") continue;
        if (sent.has(rel(s.linkType, s.attributes, p.mbid))) deps.matches.put(matchKey(s.targetType, s.target), p.mbid, p.name);
      }
    };
    const renderInfo = () => {
      const { rels, skipped } = mapCredits(info.credits);
      state.seeds = rels;
      state.skipped = skipped;
      state.kind = workKind(info.credits);
      const ids = [info.jasracCode && `JASRAC ${info.jasracCode}`, info.nextoneCode && `NexTone ${info.nextoneCode}`, info.iswc && `ISWC ${info.iswc}`].filter((s) => !!s).join(" / ");
      summary.textContent = `${displayTitle(info.title)}${ids ? ` (${ids})` : ""} — ${state.kind}`;
      tbody.textContent = "";
      cells = [];
      for (const r of state.seeds) {
        const tr = el(doc, "tr");
        tr.appendChild(el(doc, "td", "", r.label));
        tr.appendChild(el(doc, "td", "", r.target));
        tr.appendChild(el(doc, "td", "", r.from.map((c) => `${c.source} ${c.role} ${c.name}`).join(", ")));
        const key2 = pickKey(r);
        const name = matchKey(r.targetType, r.target);
        const cell = createPickCell(
          doc,
          (mbid, entityName) => choosePick(key2, name, r.target, mbid, entityName),
          () => startEntityLookup(name, r.targetType, r.target)
        );
        tr.appendChild(cell.element);
        cells.push({ key: key2, name, type: r.targetType, target: r.target, cell });
        tbody.appendChild(tr);
      }
      renderPicks();
      skippedLine.textContent = state.skipped.length > 0 ? `Skipped: ${state.skipped.map((s) => `${s.credit.role} ${s.credit.name} (${s.reason})`).join("; ")}` : "";
    };
    renderInfo();
    const targetRow = el(doc, "div", `${MARKER2}-target`);
    const refLabel = el(doc, "label", `${MARKER2}-ref-label`, "MusicBrainz work ");
    const ref = el(doc, "input", `${MARKER2}-ref`);
    ref.type = "text";
    ref.placeholder = "MusicBrainz work URL or MBID";
    ref.style.width = "24em";
    const searchIswc = el(doc, "button", `${MARKER2}-search-iswc`, "Search by ISWC");
    searchIswc.type = "button";
    const search2 = el(doc, "button", `${MARKER2}-search`, "Search by title");
    search2.type = "button";
    refLabel.appendChild(ref);
    const status = statusRegion(doc, `${MARKER2}-status`);
    status.style.marginLeft = "8px";
    let retryButton = null;
    targetRow.append(refLabel, " ");
    if (info.iswc) targetRow.append(searchIswc, " ");
    targetRow.append(search2, status);
    const picker = el(doc, "div", `${MARKER2}-picker`);
    const diffBox = el(doc, "div", `${MARKER2}-diff`);
    const actions = el(doc, "div", `${MARKER2}-actions`);
    const create = el(doc, "button", `${MARKER2}-create`, "Create work in MusicBrainz");
    create.type = "button";
    const update = el(doc, "button", `${MARKER2}-update`, "Update");
    update.type = "button";
    update.disabled = true;
    const pageChangedLine = statusRegion(doc, `${MARKER2}-page-changed`);
    pageChangedLine.style.marginLeft = "8px";
    actions.append(create, " ", update, pageChangedLine);
    const notice = el(doc, "div", `${MARKER2}-notice`);
    let fallbackLink = null;
    const clearFallback = () => {
      fallbackLink?.remove();
      fallbackLink = null;
    };
    panel.append(heading, summary, relsTable, skippedLine, targetRow, picker, diffBox, actions, notice);
    const setStatus = (msg, retry) => {
      status.textContent = msg;
      state.titleStatus = false;
      retryButton?.remove();
      retryButton = null;
      if (retry) {
        retryButton = el(doc, "button", `${MARKER2}-retry`, "Retry");
        retryButton.type = "button";
        retryButton.style.marginLeft = "4px";
        retryButton.addEventListener("click", retry);
        status.after(retryButton);
      }
    };
    const syncUpdate = () => {
      update.disabled = state.pageChanged || !state.work || !state.diff || isEmpty(state.diff);
    };
    const renderDiff = () => {
      diffBox.textContent = "";
      update.textContent = "Update";
      syncUpdate();
      const d = state.diff;
      if (!d || !state.work) return;
      update.textContent = `Update "${state.work.title}"`;
      if (isEmpty(d)) {
        diffBox.appendChild(el(doc, "div", "", "Nothing to add"));
      } else {
        const lines = [];
        if (d.iswc) lines.push(`ISWC ${d.iswc}`);
        if (d.jasracCode) lines.push(`JASRAC ID ${d.jasracCode}`);
        if (d.nextoneCode) lines.push(`NexTone ID ${d.nextoneCode}`);
        if (d.typeId !== null) lines.push("type Song");
        for (const r of d.rels) lines.push(`${r.label}: ${r.target}`);
        diffBox.appendChild(el(doc, "div", "", "Will add:"));
        const ul = el(doc, "ul");
        for (const l of lines) ul.appendChild(el(doc, "li", "", l));
        diffBox.appendChild(ul);
      }
      if (d.mismatches.length > 0) {
        const box = el(doc, "div", `${MARKER2}-mismatch`);
        box.appendChild(el(doc, "div", "", "Not added, MusicBrainz has these with other attributes (check by hand):"));
        const ul = el(doc, "ul");
        for (const m of d.mismatches) {
          const has = [...new Set(m.existing.map((r) => relLabel(r.linkTypeId, [...r.attributes, ...r.attributeIds])))].join(", ");
          ul.appendChild(el(doc, "li", "", `${m.seed.label}: ${m.seed.target} (MusicBrainz has ${has})`));
        }
        box.appendChild(ul);
        diffBox.appendChild(box);
      }
      if (d.ambiguous.length > 0) {
        const box = el(doc, "div", `${MARKER2}-ambiguous`);
        box.appendChild(el(doc, "div", "", "Not added, the work has several MusicBrainz entities with this name (choose one in the MusicBrainz column):"));
        const ul = el(doc, "ul");
        for (const m of d.ambiguous) ul.appendChild(el(doc, "li", "", `${m.seed.label}: ${m.seed.target} (${m.existing.map((r) => r.name).join(", ")})`));
        box.appendChild(ul);
        diffBox.appendChild(box);
      }
    };
    const renderPicker = () => {
      picker.textContent = "";
      for (const h of state.hits) {
        const row = el(doc, "div", `${MARKER2}-hit`);
        const label = el(doc, "label");
        const radio = el(doc, "input");
        radio.type = "radio";
        radio.name = `${MARKER2}-hit`;
        radio.value = h.mbid;
        radio.checked = h.mbid === state.target;
        radio.addEventListener("change", () => {
          if (radio.checked) {
            ref.value = "";
            setTarget(h.mbid);
          }
        });
        const link = el(doc, "a");
        link.href = `https://musicbrainz.org/work/${h.mbid}`;
        link.target = "_blank";
        link.textContent = h.mbid.slice(0, 8);
        const desc = [h.title, h.type, h.disambiguation, h.writers, h.iswcs.join(", ")].filter((s) => s).join(" · ");
        label.append(radio, " ", desc);
        row.append(label, " ", link);
        picker.appendChild(row);
      }
    };
    const syncPicker = () => {
      for (const radio of picker.querySelectorAll(`input[name="${MARKER2}-hit"]`)) {
        radio.checked = radio.value === state.target;
      }
    };
    const cancelLookup = () => {
      state.lookup?.abort();
      state.lookup = null;
    };
    const runLookup = () => {
      const mbid = state.target;
      if (!mbid || dispose?.aborted) return;
      cancelLookup();
      const seq = ++state.seq;
      const lookup = new AbortController();
      state.lookup = lookup;
      state.work = null;
      state.diff = null;
      renderDiff();
      setStatus("Loading work…");
      deps.lookupWork(mbid, lookup.signal).then(
        (work) => {
          if (seq !== state.seq || !panel.isConnected) return;
          state.work = work;
          state.diff = diffWork(info, pickedSeeds(), state.kind, work);
          setStatus("");
          renderDiff();
          renderPicks();
        },
        (err) => {
          if (lookup.signal.aborted || seq !== state.seq || !panel.isConnected) return;
          if (err instanceof MbNotFound) setStatus("Work not found");
          else setStatus(err instanceof Error ? err.message : String(err), runLookup);
        }
      );
    };
    const cancelSearch = () => {
      state.search?.abort();
      state.search = null;
      state.searchKind = null;
    };
    dispose?.addEventListener(
      "abort",
      () => {
        cancelLookup();
        cancelSearch();
        for (const ctl of entityAborts.values()) ctl.abort();
      },
      { once: true }
    );
    const setTarget = (mbid) => {
      clearFallback();
      cancelSearch();
      cancelLookup();
      state.target = mbid;
      state.seq++;
      state.work = null;
      state.diff = null;
      syncPicker();
      renderDiff();
      renderPicks();
      if (mbid) runLookup();
      else setStatus("");
    };
    ref.addEventListener("input", () => {
      const text = ref.value.trim();
      if (text === "") {
        setTarget(null);
        return;
      }
      const mbid = parseWorkRef(text);
      if (!mbid) {
        setTarget(null);
        setStatus("Not a MusicBrainz work URL or MBID");
        return;
      }
      setTarget(mbid);
    });
    const runSearch = (kind) => {
      if (state.search || dispose?.aborted) return;
      const search3 = new AbortController();
      state.search = search3;
      state.searchKind = kind;
      const setSearchStatus = (msg, retry) => {
        setStatus(msg, retry);
        state.titleStatus = kind === "title";
      };
      setSearchStatus(kind === "iswc" ? "Searching MusicBrainz by ISWC…" : "Searching MusicBrainz by title…");
      const p = kind === "iswc" ? deps.searchByIswc(info.iswc, search3.signal) : deps.searchByTitle(displayTitle(info.title), search3.signal);
      p.then(
        (hits) => {
          if (state.search !== search3) return;
          state.search = null;
          state.searchKind = null;
          if (!panel.isConnected) return;
          state.hits = hits;
          state.hitsKind = kind;
          if (hits.length === 0) {
            setSearchStatus(kind === "iswc" ? "No work with this ISWC" : "No work with this title");
            renderPicker();
            return;
          }
          setStatus("");
          renderPicker();
          if (kind === "iswc" && hits.length === 1 && ref.value.trim() === "") setTarget(hits[0].mbid);
        },
        (err) => {
          if (state.search !== search3) return;
          state.search = null;
          state.searchKind = null;
          if (search3.signal.aborted || !panel.isConnected) return;
          setSearchStatus(err instanceof Error ? err.message : String(err), () => runSearch(kind));
        }
      );
    };
    const startSearch = (kind) => {
      if (state.search) return;
      ref.value = "";
      setTarget(null);
      runSearch(kind);
    };
    searchIswc.addEventListener("click", () => startSearch("iswc"));
    search2.addEventListener("click", () => startSearch("title"));
    const openUrl = (build, picks, exported) => {
      notice.textContent = "";
      fallbackLink = null;
      const fit = fitUrl(build, info, deps.version);
      if (fit.oversized) {
        notice.textContent = `Not opened: the MusicBrainz URL would be ${fit.length} characters, over the ${MAX_URL} limit, even with a short edit note. Too many relationships to seed in one URL; add some of them by hand on MusicBrainz.`;
        return;
      }
      const { url, dropped } = fit;
      if (dropped.length > 0) notice.textContent = `Edit note shortened: ${dropped.join(", ")}`;
      const win = deps.open(url);
      if (win !== null) rememberPicks(picks, exported);
      else {
        const a = el(doc, "a", `${MARKER2}-link`, "Popup blocked, open this link");
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener";
        a.addEventListener("click", () => rememberPicks(picks, exported), { once: true });
        notice.appendChild(a);
        fallbackLink = a;
      }
    };
    const picksUnchanged = () => {
      if (samePicks(currentPicks(), shownPicks)) return true;
      renderPicks();
      clearFallback();
      notice.textContent = "A MusicBrainz choice changed in another tab. Check the MusicBrainz column and click again.";
      return false;
    };
    create.addEventListener("click", () => {
      if (state.pageChanged || !picksUnchanged()) return;
      const picks = shownPicks;
      const seeds = applyPicks(state.seeds, picks);
      openUrl((note) => buildCreateUrl(info, seeds, state.kind, note), picks, seeds);
    });
    update.addEventListener("click", () => {
      if (state.pageChanged || !state.target || !state.diff || !picksUnchanged()) return;
      const picks = shownPicks;
      const mbid = state.target;
      const diff = state.diff;
      openUrl((note) => buildEditUrl(mbid, diff, note), picks, diff.rels);
    });
    if (info.site === "jwid") {
      const base = doc.querySelector(".baseinfo");
      if (base?.parentNode) base.parentNode.insertBefore(panel, base.nextSibling);
      else doc.body.prepend(panel);
    } else {
      const area = doc.querySelector("#jasrac-area");
      if (area?.parentNode) area.parentNode.insertBefore(panel, area);
      else doc.body.prepend(panel);
    }
    ensureEntityLookups();
    const dropTitleSearch = () => {
      if (state.searchKind === "title") cancelSearch();
      if (state.titleStatus) setStatus("");
      if (state.hitsKind === "title") {
        state.hits = [];
        state.hitsKind = null;
        renderPicker();
      }
    };
    const updateInfo = (next) => {
      const titleChanged = displayTitle(next.title) !== displayTitle(info.title);
      info = next;
      clearFallback();
      if (titleChanged) dropTitleSearch();
      renderInfo();
      ensureEntityLookups();
    };
    const setPageChanged = (changed) => {
      if (state.pageChanged === changed) return;
      state.pageChanged = changed;
      if (changed) clearFallback();
      create.disabled = changed;
      pageChangedLine.textContent = changed ? "Page changed, reading again…" : "";
      syncUpdate();
    };
    return { element: panel, update: updateInfo, setPageChanged };
  }

  // scripts/jasrac-minc-work-to-musicbrainz/src/main.ts
  var VERSION = true ? "1.1.1" : "dev";
  function siteOf(hostname) {
    if (hostname === "www2.jasrac.or.jp") return "jwid";
    if (hostname === "www.minc.or.jp") return "minc";
    return null;
  }
  function isMusicBrainz(hostname) {
    return hostname === "musicbrainz.org" || hostname === "beta.musicbrainz.org";
  }
  var RECENT_KEY2 = "recentAutocompleteEntities";
  function watchRecent(win, store, now) {
    const copy = () => {
      let raw = null;
      try {
        raw = win.localStorage.getItem(RECENT_KEY2);
      } catch {
        return;
      }
      syncRecent(store, raw, now());
    };
    copy();
    win.addEventListener("pagehide", copy);
    win.document.addEventListener("visibilitychange", () => {
      if (win.document.visibilityState === "hidden") copy();
    });
  }
  function productionStore() {
    if (typeof GM_getValue !== "function" || typeof GM_setValue !== "function") return null;
    return { get: (key2, fallback) => GM_getValue(key2, fallback), set: (key2, value) => GM_setValue(key2, value) };
  }
  var warned = /* @__PURE__ */ new WeakSet();
  function identityOf(info) {
    return JSON.stringify([info.site, info.sourceUrl, info.jasracCode, info.nextoneCode, info.iswc]);
  }
  function contentOf(info) {
    return JSON.stringify([info.title, info.titles, info.artists, info.credits]);
  }
  function hasToken(value, tokens) {
    return (value ?? "").split(/\s+/).some((t) => tokens.includes(t));
  }
  function isRelevantChange(r, parts, panel) {
    if (panel?.contains(r.target)) return false;
    if (r.type === "attributes") {
      const el2 = r.target;
      const name = r.attributeName ?? "";
      const tokens = name === "class" ? parts.classes : name === "id" ? parts.ids : name === "data-role" ? parts.dataRoles : [];
      return hasToken(r.oldValue, tokens) || hasToken(el2.getAttribute(name), tokens);
    }
    const target = r.target.nodeType === 1 ? r.target : r.target.parentElement;
    if (target?.closest(parts.regions)) return true;
    for (const node of [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)]) {
      if (node.nodeType !== 1) continue;
      const e = node;
      if (panel && e.contains(panel)) return true;
      if (e.matches(parts.regions) || e.querySelector(parts.regions)) return true;
    }
    return false;
  }
  var RECHECK_DELAY_MS = 1e3;
  function watch(doc, site, deps) {
    const parts = PARSED_PARTS[site];
    let pending = false;
    let panel = null;
    let disposePanel = null;
    let shownWork = "";
    let shownContent = "";
    const dispose = () => {
      disposePanel?.abort();
      disposePanel = null;
      panel?.element.remove();
    };
    const check = () => {
      pending = false;
      if (panel && !panel.element.isConnected) dispose();
      const info = site === "jwid" ? parseJwid(doc) : parseMinc(doc);
      if (!info) {
        const hadPanel = panel?.element.isConnected ?? false;
        dispose();
        panel = null;
        shownWork = "";
        shownContent = "";
        if (!hadPanel && !warned.has(doc)) {
          warned.add(doc);
          console.warn(`[${MARKER2}] no work found on this ${site} page`);
        }
        return;
      }
      const work = identityOf(info);
      const content = contentOf(info);
      if (panel?.element.isConnected && work === shownWork) {
        if (content !== shownContent) panel.update(info);
        shownContent = content;
        panel.setPageChanged(false);
        return;
      }
      dispose();
      disposePanel = new AbortController();
      panel = enhancePage(doc, info, deps, disposePanel.signal);
      shownWork = work;
      shownContent = content;
    };
    check();
    const observer = new doc.defaultView.MutationObserver((records) => {
      if (!records.some((r) => isRelevantChange(r, parts, panel?.element ?? null))) return;
      if (panel?.element.isConnected) panel.setPageChanged(true);
      if (pending) return;
      pending = true;
      setTimeout(() => {
        check();
        observer.takeRecords();
      }, RECHECK_DELAY_MS);
    });
    observer.observe(doc.body, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "id", "data-role"],
      attributeOldValue: true
    });
    return observer;
  }
  function productionDeps(store = inMemoryStore()) {
    return {
      version: VERSION,
      searchByIswc: (iswc, signal) => searchByIswc(iswc, { signal }),
      searchByTitle: (title, signal) => searchByTitle(title, { signal }),
      lookupWork: (mbid, signal) => lookupWork(mbid, { signal }),
      searchEntities: (type, name, signal) => searchEntities(type, name, { signal }),
      matches: createMatchStore(store, Date.now),
      // Contract: returns null only when the browser blocked the popup.
      open: (url) => {
        const w = window.open(url, "_blank");
        if (w) w.opener = null;
        return w;
      }
    };
  }
  function start(hostname) {
    const gm = productionStore();
    if (gm) {
      cleanup(gm, Date.now());
      if (typeof GM_registerMenuCommand === "function") GM_registerMenuCommand("Clear MusicBrainz match cache", () => clearAll(gm));
    }
    if (isMusicBrainz(hostname)) {
      if (gm) watchRecent(window, gm, Date.now);
      return;
    }
    const site = siteOf(hostname);
    if (site) watch(document, site, productionDeps(gm ?? inMemoryStore()));
  }
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    start(window.location.hostname);
  }
})();
