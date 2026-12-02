// ==UserScript==
// @name         MINC ISRC to MusicBrainz
// @namespace    https://github.com/ibmibmibm/userscripts
// @version      1.0.2
// @description  Submit ISRCs from MINC (音楽権利情報検索ナビ) CD product details to MusicBrainz through MagicISRC
// @author       Shen-Ta Hsieh
// @downloadURL  https://github.com/ibmibmibm/userscripts/raw/main/dist/minc-isrc-to-musicbrainz.user.js
// @updateURL    https://github.com/ibmibmibm/userscripts/raw/main/dist/minc-isrc-to-musicbrainz.user.js
// @match        https://www.minc.or.jp/product/list*
// @match        https://www.minc.or.jp/music/list*
// @grant        none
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
  function luceneQuote(s) {
    return '"' + s.replace(/(["\\])/g, "\\$1") + '"';
  }
  var MBID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  function parseMbRef(text2, entity) {
    const t = text2.trim();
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
  function artistCreditPhrase(credit) {
    const s = (v) => typeof v === "string" ? v : "";
    return objects(credit).map((c) => s(c.name) + s(c.joinphrase)).join("");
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
  function throwIfAborted(signal) {
    if (signal?.aborted) throw abortReason(signal);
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

  // scripts/minc-isrc-to-musicbrainz/src/analyze.ts
  function analyze(release) {
    const seen = /* @__PURE__ */ new Map();
    const tracksWithoutIsrc = [];
    const submittableDiscs = [];
    for (const disc of release.discs) {
      let count = 0;
      for (const track of disc.tracks) {
        if (track.isrc === null) {
          tracksWithoutIsrc.push({ disc: disc.position, track: track.position, title: track.title });
          continue;
        }
        count += 1;
        const where = seen.get(track.isrc) ?? [];
        where.push(`Disc ${disc.position} track ${track.position}`);
        seen.set(track.isrc, where);
      }
      if (count > 0) submittableDiscs.push(disc.position);
    }
    const duplicateIsrcs = Array.from(seen.entries()).filter(([, where]) => where.length > 1).map(([isrc, where]) => ({ isrc, where }));
    return { duplicateIsrcs, tracksWithoutIsrc, submittableDiscs };
  }

  // scripts/minc-isrc-to-musicbrainz/src/selectors.ts
  var CLASS = {
    modal: "modal",
    /** On the modal, it means the modal is open. */
    open: "in",
    modalBody: "modal-body",
    modalTitle: "modal-title",
    /** The product details: catalog number, barcode, disc and track counts. */
    detail: "detail_data",
    /** One disc: its details and its track list. */
    disc: "table_wrapper",
    trackList: "cd-detail2-track-list",
    discData: "disk_data"
  };
  var CELL_ATTRIBUTE = "data-th";
  var MODAL = `.${CLASS.modal}`;
  var MODAL_OPEN = `.${CLASS.modal}.${CLASS.open}`;
  var MODAL_BODY = `.${CLASS.modalBody}`;
  var MODAL_TITLE = `.${CLASS.modalTitle}`;
  var DETAIL = `.${CLASS.detail}`;
  var DISC = `.${CLASS.disc}`;
  var TRACK_LIST = `table.${CLASS.trackList}`;
  var DISC_DATA = `.${CLASS.discData}`;
  var cell = (column) => `td[${CELL_ATTRIBUTE}="${column}"]`;
  var TRACK_COLUMN = { order: "曲順", title: "曲名", isrc: "ISRC" };
  var PARSED_CELL = Object.values(TRACK_COLUMN).map(cell).join(", ");
  var PARSED = [MODAL_TITLE, DETAIL, DISC].join(", ");
  var PANEL_CLASS = "minc-isrc-mb-ui";
  var PANEL = `.${PANEL_CLASS}`;

  // scripts/minc-isrc-to-musicbrainz/src/parser.ts
  var ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
  function isValidIsrc(s) {
    return ISRC_RE.test(s);
  }
  function text(el2) {
    return (el2?.textContent ?? "").replace(/\s+/g, " ").trim();
  }
  function textOutside(root, skip) {
    const parts = [];
    const walk = (node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) parts.push(child.data);
        else if (child.nodeType === 1 && !child.matches(skip)) walk(child);
      }
    };
    walk(root);
    return parts.join("").replace(/\s+/g, " ").trim();
  }
  function matchGroup(src, re) {
    const m = src.match(re);
    return m && m[1] !== void 0 ? m[1] : null;
  }
  function isPosition(n) {
    return Number.isSafeInteger(n) && n >= 1;
  }
  function toTrackNumber(s) {
    if (!/^\d+$/.test(s)) return null;
    const n = parseInt(s, 10);
    return isPosition(n) ? n : null;
  }
  function toInt(s) {
    if (s === null || s === "") return null;
    const n = parseInt(s, 10);
    return Number.isNaN(n) ? null : n;
  }
  function discKind(format) {
    return /dvd|blu-?ray/i.test(format) ? "video" : "audio";
  }
  function parseDisc(wrapper, position, productTracks) {
    const table = wrapper.querySelector(TRACK_LIST);
    if (!table) return null;
    let format = "CD";
    let discTracks = null;
    const diskData = wrapper.querySelector(DISC_DATA);
    if (diskData) {
      const t = text(diskData).normalize("NFKC");
      const f = matchGroup(t, /形態:\s*(.+?)\s*(?:カタログ番号|収録曲数|$)/);
      if (f && f.length > 0) format = f;
      discTracks = toInt(matchGroup(t, /収録曲数:\s*(\d+)/));
    }
    const countedTracks = discTracks ?? productTracks;
    const rows = Array.from(table.querySelectorAll("tr")).filter((tr) => tr.querySelector("td"));
    const tracks = [];
    const unreadable = [];
    rows.forEach((tr, i) => {
      const orderText = text(tr.querySelector(cell(TRACK_COLUMN.order)));
      const rawIsrc = text(tr.querySelector(cell(TRACK_COLUMN.isrc))).toUpperCase();
      const isrc = isValidIsrc(rawIsrc) ? rawIsrc : null;
      const pos = toTrackNumber(orderText);
      if (pos === null) {
        if (isrc !== null) unreadable.push({ disc: position, row: i + 1, isrc, text: orderText });
        return;
      }
      tracks.push({ position: pos, title: text(tr.querySelector(cell(TRACK_COLUMN.title))), isrc });
    });
    if (tracks.length === 0 && unreadable.length === 0 && (rows.length > 0 || (countedTracks ?? 0) > 0)) return null;
    return { disc: { position, format, kind: discKind(format), tracks }, counted: countedTracks, unreadable };
  }
  var MAX_DISCS = 1e3;
  function discLabel(wrapper) {
    const t = text(wrapper.querySelector(DISC_DATA)).normalize("NFKC");
    return toInt(matchGroup(t, /\[\s*Disc\s*(\d+)\s*\]/i));
  }
  function discPositions(wrappers, discCount) {
    const labels = wrappers.map(discLabel);
    const order = wrappers.map((_, i) => i + 1);
    if (labels.every((l) => l === null)) {
      const unknown2 = discCount === null ? wrappers.length > 1 : discCount !== wrappers.length;
      return { positions: order, unknown: unknown2 };
    }
    if (labels.some((l) => l === null)) return { positions: order, unknown: true };
    const positions = labels;
    const unknown = new Set(positions).size !== positions.length || discCount !== null && discCount > MAX_DISCS || positions.some((p) => p < 1 || p > MAX_DISCS || discCount !== null && p > discCount);
    return { positions: unknown ? order : positions, unknown };
  }
  function parseProductModal(modalBody) {
    const detail = modalBody.querySelector(DETAIL);
    if (!detail) return null;
    const header = textOutside(detail, PANEL);
    const discCount = toInt(matchGroup(header, /セット数：\s*(\d+)/));
    const trackCount = toInt(matchGroup(header, /収録曲数：\s*(\d+)/));
    const wrappers = Array.from(modalBody.querySelectorAll(DISC));
    const { positions, unknown } = discPositions(wrappers, discCount);
    const singleDiscTracks = wrappers.length === 1 && (discCount === null || discCount === 1) ? trackCount : null;
    const discs = [];
    const missingDiscs = [];
    const shortDiscs = [];
    const unreadableTracks = [];
    wrappers.forEach((w, i) => {
      const d = parseDisc(w, positions[i], singleDiscTracks);
      if (!d) {
        missingDiscs.push(positions[i]);
        return;
      }
      discs.push(d.disc);
      unreadableTracks.push(...d.unreadable);
      const listed = d.disc.tracks.length;
      if (d.counted !== null && d.counted > 0 && listed < d.counted) {
        shortDiscs.push({ position: positions[i], listed, counted: d.counted });
      }
    });
    if (discs.length === 0) return null;
    discs.sort((a, b) => a.position - b.position);
    missingDiscs.sort((a, b) => a - b);
    shortDiscs.sort((a, b) => a.position - b.position);
    unreadableTracks.sort((a, b) => a.disc - b.disc || a.row - b.row);
    const unshownDiscs = [];
    const lastPosition = Math.max(discCount ?? 0, ...positions);
    for (let p = 1; !unknown && p <= lastPosition; p += 1) if (!positions.includes(p)) unshownDiscs.push(p);
    const modal = modalBody.closest(MODAL) ?? modalBody.parentElement;
    const title = text(modal?.querySelector(MODAL_TITLE) ?? null);
    const catalogNumber = matchGroup(header, /品番：\s*(.+?)\s*(?:発売日|税抜価格|ジャンル|POS|$)/) ?? "";
    const barcodeRaw = matchGroup(header, /POS：\s*(\d*)/);
    const barcode = barcodeRaw && barcodeRaw.length > 0 ? barcodeRaw : null;
    return {
      title,
      catalogNumber,
      barcode,
      discCount,
      trackCount,
      discs,
      missingDiscs,
      unshownDiscs,
      shortDiscs,
      positionsUnknown: unknown,
      unreadableTracks
    };
  }

  // scripts/minc-isrc-to-musicbrainz/src/mapping.ts
  function isVideoFormat(format) {
    return format !== null && /dvd|blu-?ray|vhs|video/i.test(format);
  }
  function mbKind(format) {
    return isVideoFormat(format) ? "video" : "audio";
  }
  function defaultMapping(release, analysis, hit) {
    const lastMedium = hit && hit.media.length > 0 ? Math.max(...hit.media.map((m) => m.position)) : null;
    return analysis.submittableDiscs.map((discPos) => {
      const disc = release.discs.find((d) => d.position === discPos);
      let medium = discPos;
      let included = disc.kind === "audio";
      if (lastMedium !== null && discPos > lastMedium) {
        medium = lastMedium;
        included = false;
      }
      return { disc: discPos, included, medium };
    });
  }
  function unknownMedia(mapping, hit) {
    if (!hit) return [];
    return mapping.filter((m) => m.included && !hit.media.some((x) => x.position === m.medium));
  }
  function unknownMediumMessage({ disc, medium }) {
    return `Disc ${disc} is mapped to medium ${medium}, which the MusicBrainz release does not have; choose another medium`;
  }
  function tracksPastMedium(disc, medium) {
    return disc.tracks.filter((t) => t.isrc !== null && t.position > (medium.trackCount ?? 0)).map((t) => t.position).sort((a, b) => a - b);
  }
  function fitsSomeDisc(release, hit) {
    return analyze(release).submittableDiscs.some((position) => {
      const disc = release.discs.find((d) => d.position === position);
      return hit.media.some((medium) => tracksPastMedium(disc, medium).length === 0);
    });
  }
  function tracksBeyondMedia(release, mapping, hit) {
    if (!hit) return [];
    const out = [];
    for (const m of mapping) {
      if (!m.included) continue;
      const disc = release.discs.find((d) => d.position === m.disc);
      const medium = hit.media.find((x) => x.position === m.medium);
      if (!disc || !medium) continue;
      const tracks = tracksPastMedium(disc, medium);
      if (tracks.length > 0) out.push({ disc: m.disc, medium: m.medium, trackCount: medium.trackCount, tracks });
    }
    return out;
  }
  function tracksBeyondMediumMessage({ disc, medium, trackCount, tracks }) {
    const plural = tracks.length === 1 ? "track" : "tracks";
    const room = trackCount === null ? `MusicBrainz gives no track count for medium ${medium}` : `medium ${medium} has ${trackCount} tracks`;
    return `Disc ${disc} has ISRCs for ${plural} ${tracks.join(", ")}, but ${room}; choose another medium or leave the disc out`;
  }
  function invalidTrackPositions(release, mapping) {
    const out = [];
    for (const m of mapping) {
      if (!m.included) continue;
      const disc = release.discs.find((d) => d.position === m.disc);
      if (!disc) continue;
      const tracks = disc.tracks.filter((t) => t.isrc !== null && !isPosition(t.position)).map((t) => t.position).sort((a, b) => a - b);
      if (tracks.length > 0) out.push({ disc: m.disc, tracks });
    }
    return out;
  }
  function invalidTrackPositionsMessage({ disc, tracks }) {
    const plural = tracks.length === 1 ? "an ISRC at track position" : "ISRCs at track positions";
    const verb = tracks.length === 1 ? "is" : "are";
    return `Disc ${disc} has ${plural} ${tracks.join(", ")}, which ${verb} not valid; wait for MINC to show the track numbers`;
  }
  function mappingErrors(release, mapping, hit) {
    return [
      ...invalidTrackPositions(release, mapping).map(invalidTrackPositionsMessage),
      ...sharedMedia(mapping).map(sharedMediumMessage),
      ...unknownMedia(mapping, hit).map(unknownMediumMessage),
      ...tracksBeyondMedia(release, mapping, hit).map(tracksBeyondMediumMessage)
    ];
  }
  function sharedMedia(mapping) {
    const includedByMedium = /* @__PURE__ */ new Map();
    for (const m of mapping) {
      if (!m.included) continue;
      const discs = includedByMedium.get(m.medium) ?? [];
      discs.push(m.disc);
      includedByMedium.set(m.medium, discs);
    }
    return Array.from(includedByMedium.entries()).filter(([, discs]) => discs.length > 1).sort(([a], [b]) => a - b).map(([medium, discs]) => ({ medium, discs: discs.slice().sort((a, b) => a - b) }));
  }
  function sharedMediumMessage({ medium, discs }) {
    const verb = discs.length === 2 ? "are both mapped" : "are all mapped";
    const discList = discs.map((d) => `Disc ${d}`).join(" and ");
    return `${discList} ${verb} to medium ${medium}; only one disc's ISRCs can be sent per medium`;
  }
  function checkMapping(release, mapping, hit) {
    const errors = mappingErrors(release, mapping, hit);
    if (!hit) return { errors, marks: errors.slice() };
    const marks = [];
    const needed = mapping.length;
    if (hit.media.length < needed) {
      const plural = hit.media.length === 1 ? "medium" : "media";
      marks.push(`MusicBrainz release has ${hit.media.length} ${plural} but minc has ${needed} discs with ISRCs`);
    }
    marks.push(...errors);
    for (const m of mapping) {
      if (!m.included) continue;
      const disc = release.discs.find((d) => d.position === m.disc);
      const medium = hit.media.find((x) => x.position === m.medium);
      if (!medium) continue;
      const problems = [];
      if (medium.trackCount !== disc.tracks.length) problems.push("track count differs");
      if (mbKind(medium.format) !== disc.kind) problems.push("kind differs");
      if (problems.length > 0) {
        marks.push(
          `Disc ${disc.position} (${disc.format}, ${disc.tracks.length} tracks) is mapped to medium ${medium.position} (${medium.format ?? "unknown format"}, ${medium.trackCount ?? "unknown number of"} tracks): ${problems.join(", ")}`
        );
      }
    }
    return { errors, marks };
  }

  // scripts/minc-isrc-to-musicbrainz/src/musicbrainz.ts
  var WS = "https://musicbrainz.org/ws/2/release/";
  var mbQueue = createRequestQueue();
  function catnoForQuery(catalogNumber) {
    return catalogNumber.split("/")[0].trim();
  }
  function buildQueries(release) {
    const queries = [];
    if (release.barcode) queries.push(`barcode:${release.barcode}`);
    const catno = catnoForQuery(release.catalogNumber);
    if (catno.length > 0) queries.push(`catno:${luceneQuote(catno)}`);
    return queries;
  }
  function toReleaseHit(json) {
    const j = json ?? {};
    const artist = artistCreditPhrase(j["artist-credit"]);
    const catalogNumbers = objects(j["label-info"]).map((li) => str(li["catalog-number"])).filter((c) => c !== null);
    const media = arr(j.media).flatMap(
      (m, i) => isJson(m) ? [
        {
          position: typeof m.position === "number" ? m.position : i + 1,
          format: str(m.format),
          trackCount: typeof m["track-count"] === "number" ? m["track-count"] : null
        }
      ] : []
    );
    return {
      mbid: str(j.id) ?? "",
      title: str(j.title) ?? "",
      artist,
      date: str(j.date),
      country: str(j.country),
      catalogNumbers,
      barcode: str(j.barcode),
      media
    };
  }
  function isUsableMedium(medium) {
    return medium.trackCount !== null && medium.trackCount > 0;
  }
  function hasUsableMedia(hit) {
    return hit.media.some(isUsableMedium);
  }
  async function runQuery(query, fetchFn, schedule, signal) {
    const url = `${WS}?fmt=json&limit=25&query=${encodeURIComponent(query)}`;
    const body = await mbGetJson(url, { queue: schedule, fetchFn, signal });
    return objects(body?.releases).map(toReleaseHit);
  }
  async function searchReleases(release, fetchFn = fetch, schedule = mbQueue, signal) {
    const others = [];
    for (const query of buildQueries(release)) {
      throwIfAborted(signal);
      let hits = await runQuery(query, fetchFn, schedule, signal);
      if (query.startsWith("barcode:") && release.barcode) {
        hits = hits.filter((h) => h.barcode === release.barcode);
      }
      if (hits.some((h) => fitsSomeDisc(release, h))) return hits;
      for (const h of hits) if (!others.some((o) => o.mbid === h.mbid)) others.push(h);
    }
    return others;
  }
  function parseReleaseRef(text2) {
    return parseMbRef(text2, "release");
  }
  async function lookupRelease(mbid, fetchFn = fetch, schedule = mbQueue, signal) {
    const url = `${WS}${encodeURIComponent(mbid)}?fmt=json&inc=artist-credits+labels+media`;
    const json = await mbGetJson(url, {
      queue: schedule,
      fetchFn,
      signal,
      notFound: () => new Error("no MusicBrainz release has this MBID")
    });
    const id = isJson(json) ? str(json.id) : null;
    if (id === null || id.toLowerCase() !== mbid.toLowerCase()) {
      throw new Error(`MusicBrainz returned release ${id ?? "without an ID"} for ${mbid}`);
    }
    return toReleaseHit(json);
  }
  function mbSearchUrl(catalogNumber) {
    const q = `catno:${luceneQuote(catnoForQuery(catalogNumber))}`;
    return `https://musicbrainz.org/search?type=release&method=advanced&query=${encodeURIComponent(q)}`;
  }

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

  // scripts/minc-isrc-to-musicbrainz/src/magicisrc.ts
  function mincProductUrl(catalogNumber) {
    return `https://www.minc.or.jp/product/list/?dn=${encodeURIComponent(catalogNumber)}&type=search-form-diskno`;
  }
  function collectEntries(release, mapping) {
    const shared = sharedMedia(mapping);
    if (shared.length > 0) throw new Error(shared.map(sharedMediumMessage).join("; "));
    const entries = [];
    for (const m of mapping) {
      if (!m.included) continue;
      const disc = release.discs.find((d) => d.position === m.disc);
      if (!disc) continue;
      for (const t of disc.tracks) {
        if (t.isrc !== null) entries.push({ medium: m.medium, track: t.position, isrc: t.isrc });
      }
    }
    return entries;
  }
  function buildEditNote(release, version) {
    return `ISRCs from MINC (音楽権利情報検索ナビ) for 品番 ${release.catalogNumber}, POS ${release.barcode ?? "none"}
${mincProductUrl(release.catalogNumber)}
via MINC ISRC to MusicBrainz v${version}`;
  }
  function buildMagicIsrcUrl(input) {
    const params = new URLSearchParams();
    if (input.mbid) params.set("musicbrainzid", input.mbid);
    const seen = /* @__PURE__ */ new Set();
    for (const e of input.entries) {
      const key = `isrc${e.medium}-${e.track}`;
      if (!isPosition(e.medium) || !isPosition(e.track)) throw new Error(`${key} is not a valid ISRC slot`);
      if (seen.has(key)) throw new Error(`Duplicate ISRC slot ${key}`);
      seen.add(key);
      params.set(key, e.isrc);
    }
    params.set("edit-note", input.editNote);
    return `https://magicisrc.kepstin.ca/?${params.toString()}`;
  }

  // scripts/minc-isrc-to-musicbrainz/src/ui.ts
  function mediaSummary(hit) {
    return hit.media.map((m) => `${m.format ?? "?"} ${m.trackCount ?? "?"}`).join(" + ");
  }
  var panels = /* @__PURE__ */ new WeakMap();
  var bodyPanels = /* @__PURE__ */ new WeakMap();
  var RELOADING = "MINC is reloading the track list, wait for it";
  var RETIRED = "This product view changed; close and open the product again";
  var POSITIONS_UNKNOWN = "MINC does not show which disc is which, so the ISRCs cannot be sent; wait for the page to load, or close and open the product again";
  function unreadableTracksMessage(rows) {
    const list = rows.map((r) => `Disc ${r.disc} row ${r.row} (ISRC ${r.isrc}, shows ${r.text === "" ? "nothing" : `"${r.text}"`})`).join(" and ");
    return `MINC does not show the track number of ${list}, so the ISRCs cannot be sent; wait for the page to load, or close and open the product again`;
  }
  function retireStrayPanels(root) {
    for (const e of Array.from(root.querySelectorAll(PANEL))) {
      const panel = panels.get(e);
      if (panel && !panel.inOwnBody()) panel.disable(RETIRED);
    }
  }
  function enhanceModalBody(body, deps) {
    const last = bodyPanels.get(body);
    if (last && !last.inOwnBody()) last.disable(RETIRED);
    const release = parseProductModal(body);
    const detail = body.querySelector(DETAIL);
    const existing = body.querySelector(PANEL);
    const old = existing ? panels.get(existing) : void 0;
    if (!release || !detail || release.missingDiscs.length > 0) {
      old?.disable(RELOADING);
      return false;
    }
    const key = JSON.stringify(release);
    if (existing && old && old.key === key && !old.stale) return false;
    old?.abortSearch();
    existing?.remove();
    const doc = body.ownerDocument;
    const analysis = analyze(release);
    const state = { chosen: false, hit: null, mapping: [] };
    const ui = el(doc, "div", PANEL_CLASS);
    ui.style.cssText = "clear:both;padding-top:8px";
    const submit = el(doc, "button", "btn btn-primary btn-sm minc-isrc-mb-submit", "Submit ISRCs to MusicBrainz");
    submit.type = "button";
    const refInput = el(doc, "input", "form-control input-sm minc-isrc-mb-ref");
    refInput.type = "text";
    refInput.setAttribute("aria-label", "MusicBrainz release URL or MBID");
    refInput.placeholder = "MusicBrainz release URL or MBID";
    refInput.style.cssText = "display:inline-block;width:24em;margin-left:8px";
    const useRelease = el(doc, "button", "btn btn-default btn-sm minc-isrc-mb-use-release", "Use release");
    useRelease.type = "button";
    useRelease.style.marginLeft = "4px";
    const status = statusRegion(doc, "minc-isrc-mb-status");
    status.style.marginLeft = "8px";
    const picker = el(doc, "div", "minc-isrc-mb-picker");
    picker.hidden = true;
    const selected = el(doc, "div", "minc-isrc-mb-selected");
    selected.hidden = true;
    const mappingBox = el(doc, "div", "minc-isrc-mb-mapping");
    mappingBox.hidden = true;
    const warnings = el(doc, "div", "minc-isrc-mb-warnings");
    const open = el(doc, "button", "btn btn-success btn-sm minc-isrc-mb-open", "Open MagicISRC");
    open.type = "button";
    open.hidden = true;
    ui.append(submit, refInput, useRelease, status, picker, selected, mappingBox, warnings, open);
    detail.appendChild(ui);
    let searching = null;
    const panel = {
      key,
      stale: false,
      inOwnBody: () => ui.isConnected && body.matches(MODAL_BODY) && ui.closest(MODAL_BODY) === body,
      abortSearch: () => {
        searching?.abort();
        searching = null;
      },
      disable: (message) => {
        if (panel.stale) return;
        panel.stale = true;
        panel.abortSearch();
        submit.disabled = true;
        useRelease.disabled = true;
        refInput.disabled = true;
        open.disabled = true;
        status.textContent = message;
      }
    };
    panels.set(ui, panel);
    bodyPanels.set(body, panel);
    const isLive = () => !panel.stale && panel.inOwnBody() && body.closest(MODAL)?.matches(MODAL_OPEN) === true;
    const blockRequests = (message) => {
      submit.disabled = true;
      useRelease.disabled = true;
      refInput.disabled = true;
      status.textContent = message;
    };
    if (release.positionsUnknown) {
      blockRequests(POSITIONS_UNKNOWN);
      return true;
    }
    if (release.unreadableTracks.length > 0) {
      blockRequests(unreadableTracksMessage(release.unreadableTracks));
      return true;
    }
    if (analysis.submittableDiscs.length === 0) {
      blockRequests("No ISRC in this product");
      return true;
    }
    const isDropped = () => panel.stale || !panel.inOwnBody();
    const setStatus = (msg) => {
      if (!panel.stale) status.textContent = msg;
    };
    const updateMapping = (disc, change) => {
      state.mapping = state.mapping.map((m) => m.disc === disc ? { ...m, ...change } : m);
      renderWarnings();
    };
    const exportCheck = () => {
      const check = checkMapping(release, state.mapping, state.hit);
      const noneIncluded = !state.mapping.some((m) => m.included);
      const available = state.chosen && !panel.stale && check.errors.length === 0 && !noneIncluded;
      return { check, noneIncluded, available };
    };
    const renderWarnings = () => {
      const { check, noneIncluded, available } = exportCheck();
      open.hidden = !state.chosen;
      open.disabled = !available;
      warnings.textContent = "";
      const lines = [];
      if (release.unshownDiscs.length > 0) {
        const list = release.unshownDiscs.map((p) => `Disc ${p}`).join(", ");
        const shown = `MINC shows ${release.discs.length} disc(s)`;
        const gap = release.discCount === null ? `${shown}, but the disc labels show more` : `the set count is ${release.discCount} but ${shown}`;
        lines.push(`Warning: ${gap}; ${list} not exported. Check the mapping.`);
      }
      for (const s of release.shortDiscs) {
        lines.push(`Warning: MINC counts ${s.counted} tracks on Disc ${s.position} but lists ${s.listed}; only the listed tracks are exported`);
      }
      for (const d of analysis.duplicateIsrcs) lines.push(`Warning: ISRC ${d.isrc} appears on ${d.where.join(" and ")}`);
      for (const m of check.marks) lines.push(`Warning: ${m}`);
      if (noneIncluded) lines.push("Warning: No disc is included; include at least one disc to export its ISRCs");
      if (analysis.tracksWithoutIsrc.length > 0) {
        const list = analysis.tracksWithoutIsrc.map((t) => `Disc ${t.disc} track ${t.track}`).join(", ");
        lines.push(`Note: ${analysis.tracksWithoutIsrc.length} track(s) without ISRC will be skipped: ${list}`);
      }
      for (const line of lines) {
        const p = el(doc, "div", line.startsWith("Warning") ? "text-danger" : "text-muted", line);
        warnings.appendChild(p);
      }
    };
    const renderMapping = () => {
      mappingBox.textContent = "";
      const table = el(doc, "table", "table table-condensed");
      table.style.marginTop = "8px";
      const thead = el(doc, "thead");
      const hr = el(doc, "tr");
      for (const h of ["Include", "minc disc", "MusicBrainz medium"]) hr.appendChild(el(doc, "th", "", h));
      thead.appendChild(hr);
      const tbody = el(doc, "tbody");
      for (const m of state.mapping) {
        const disc = release.discs.find((d) => d.position === m.disc);
        const tr = el(doc, "tr");
        tr.dataset.disc = String(m.disc);
        const tdInc = el(doc, "td");
        const box = el(doc, "input");
        box.type = "checkbox";
        box.checked = m.included;
        box.setAttribute("aria-label", `Include Disc ${m.disc}`);
        box.addEventListener("change", () => updateMapping(m.disc, { included: box.checked }));
        tdInc.appendChild(box);
        const isrcCount = disc.tracks.filter((t) => t.isrc !== null).length;
        const tdDisc = el(doc, "td", "", `Disc ${disc.position} ${disc.format}, ${disc.tracks.length} tracks, ${isrcCount} ISRCs`);
        const tdMed = el(doc, "td");
        if (state.hit) {
          const sel = el(doc, "select");
          sel.setAttribute("aria-label", `MusicBrainz medium for Disc ${m.disc}`);
          const options = state.hit.media.map((med) => {
            const opt = el(doc, "option", "", `Medium ${med.position}: ${med.format ?? "?"}, ${med.trackCount ?? "?"} tracks`);
            opt.value = String(med.position);
            return { position: med.position, opt };
          });
          if (!state.hit.media.some((med) => med.position === m.medium)) {
            const opt = el(doc, "option", "", `Medium ${m.medium}: not on this release`);
            opt.value = String(m.medium);
            opt.disabled = true;
            options.push({ position: m.medium, opt });
          }
          options.sort((a, b) => a.position - b.position);
          for (const { opt } of options) sel.appendChild(opt);
          sel.value = String(m.medium);
          sel.addEventListener("change", () => updateMapping(m.disc, { medium: Number(sel.value) }));
          tdMed.appendChild(sel);
        } else {
          tdMed.textContent = `Medium ${m.medium} (by position)`;
        }
        tr.append(tdInc, tdDisc, tdMed);
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      mappingBox.appendChild(table);
      mappingBox.hidden = false;
      renderWarnings();
    };
    const choose = (hit, note = "") => {
      state.chosen = true;
      state.hit = hit;
      state.mapping = defaultMapping(release, analysis, hit);
      picker.hidden = true;
      selected.textContent = hit ? `Selected: ${hit.title} (${hit.mbid})` : "Selected: no MusicBrainz release; paste the release in MagicISRC";
      selected.hidden = false;
      setStatus((hit ? `Release: ${hit.title} (${hit.date ?? "no date"})` : "No MusicBrainz release chosen") + note);
      renderMapping();
    };
    const noMbidButton = () => {
      const b = el(doc, "button", "btn btn-default btn-xs minc-isrc-mb-nombid", "No MBID, paste it in MagicISRC");
      b.type = "button";
      b.addEventListener("click", () => choose(null));
      return b;
    };
    const renderPicker = (hits, showSearchLink) => {
      picker.textContent = "";
      const list = el(doc, "ul", "list-unstyled");
      for (const h of hits) {
        const li = el(doc, "li");
        const use = el(doc, "button", "btn btn-default btn-xs minc-isrc-mb-use", "Use this");
        use.type = "button";
        use.addEventListener("click", () => choose(h));
        const dateSegment = `${h.date ?? "no date"}${h.country ? ` ${h.country}` : ""}`;
        const catalogSegment = h.catalogNumbers.length > 0 ? h.catalogNumbers.join(", ") : "";
        const segments = [h.title, h.artist, dateSegment, catalogSegment, mediaSummary(h)];
        const desc = ` ${segments.filter(Boolean).join(" — ")}`;
        li.append(use, doc.createTextNode(desc));
        list.appendChild(li);
      }
      const last2 = el(doc, "li");
      last2.appendChild(noMbidButton());
      if (showSearchLink) {
        const a = el(doc, "a", "", " Search MusicBrainz by catalog number");
        a.href = mbSearchUrl(release.catalogNumber);
        a.target = "_blank";
        a.rel = "noopener";
        last2.append(doc.createTextNode(" "), a);
      }
      list.appendChild(last2);
      picker.appendChild(list);
      picker.hidden = false;
    };
    const setBusy = (busy) => {
      submit.disabled = busy || panel.stale;
      useRelease.disabled = busy || panel.stale;
    };
    const startRequest = (message) => {
      searching?.abort();
      const controller = new AbortController();
      searching = controller;
      setBusy(true);
      state.chosen = false;
      open.hidden = true;
      open.disabled = true;
      selected.hidden = true;
      mappingBox.hidden = true;
      warnings.textContent = "";
      picker.hidden = true;
      picker.textContent = "";
      setStatus(message);
      return controller;
    };
    const isSuperseded = (controller) => searching !== controller || isDropped();
    const finishRequest = (controller) => {
      if (searching !== controller) return;
      searching = null;
      setBusy(false);
    };
    const failed = (e) => {
      setStatus(`MusicBrainz lookup failed (${e instanceof Error ? e.message : String(e)}). Try again.`);
      renderPicker([], false);
    };
    const lookUpRelease = async () => {
      if (!isLive()) return;
      const mbid = parseReleaseRef(refInput.value);
      if (!mbid) {
        setStatus("Not a MusicBrainz release URL or MBID");
        return;
      }
      const controller = startRequest("Looking up MusicBrainz release...");
      try {
        const hit = await deps.lookup(mbid, controller.signal);
        if (isSuperseded(controller)) return;
        if (hasUsableMedia(hit)) choose(hit);
        else {
          setStatus(`Release ${hit.title} has no usable media on MusicBrainz; use No MBID or search MusicBrainz by catalog number`);
          renderPicker([], true);
        }
      } catch (e) {
        if (isSuperseded(controller)) return;
        failed(e);
      } finally {
        finishRequest(controller);
      }
    };
    useRelease.addEventListener("click", () => void lookUpRelease());
    refInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      void lookUpRelease();
    });
    submit.addEventListener("click", async () => {
      if (!isLive()) return;
      const controller = startRequest("Searching MusicBrainz...");
      try {
        const hits = await deps.search(release, controller.signal);
        if (isSuperseded(controller)) return;
        const usable = hits.filter(hasUsableMedia);
        const unusable = hits.filter((h) => !hasUsableMedia(h));
        const skipped = unusable.length > 0 ? `; ${unusable.length} without usable media not shown` : "";
        if (usable.length === 1) choose(usable[0], skipped);
        else if (usable.length > 1) {
          setStatus(`${usable.length} MusicBrainz releases found, pick one${skipped}`);
          renderPicker(usable, false);
        } else if (unusable.length > 0) {
          const titles = unusable.map((h) => h.title).join(", ");
          const subject = unusable.length === 1 ? `Release ${titles} has` : `Releases ${titles} have`;
          setStatus(`${subject} no usable media on MusicBrainz; use No MBID or search MusicBrainz by catalog number`);
          renderPicker([], true);
        } else {
          setStatus("No MusicBrainz release found");
          renderPicker([], true);
        }
      } catch (e) {
        if (isSuperseded(controller)) return;
        failed(e);
      } finally {
        finishRequest(controller);
      }
    });
    open.addEventListener("click", () => {
      if (!isLive()) return;
      const { noneIncluded, available } = exportCheck();
      if (!available) {
        if (state.chosen && !panel.stale) {
          setStatus(noneIncluded ? "No ISRCs to export; include at least one disc" : "Export is blocked; see the warnings");
        }
        return;
      }
      try {
        const entries = collectEntries(release, state.mapping);
        if (entries.length === 0) {
          setStatus("No ISRCs to export; include at least one disc");
          return;
        }
        const url = buildMagicIsrcUrl({ mbid: state.hit?.mbid ?? null, editNote: buildEditNote(release, deps.version), entries });
        deps.open(url);
      } catch (e) {
        setStatus(`MagicISRC URL not built (${e instanceof Error ? e.message : String(e)})`);
      }
    });
    return true;
  }

  // scripts/minc-isrc-to-musicbrainz/src/main.ts
  var WATCHED_ATTRIBUTES = ["class", CELL_ATTRIBUTE];
  var WATCHED_CLASSES = Object.values(CLASS);
  function enhanceModals(modals, deps) {
    let count = 0;
    for (const modal of modals) {
      retireStrayPanels(modal);
      if (!modal.matches(MODAL_OPEN)) continue;
      for (const body of Array.from(modal.querySelectorAll(MODAL_BODY))) {
        if (body.closest(MODAL) === modal && enhanceModalBody(body, deps)) count += 1;
      }
    }
    return count;
  }
  function enhanceOpenModals(doc, deps) {
    return enhanceModals(Array.from(doc.querySelectorAll(MODAL)), deps);
  }
  function elementOf(node) {
    return node.nodeType === 1 ? node : node.parentElement;
  }
  function isPanelNode(node) {
    const e = elementOf(node);
    return e !== null && e.closest(PANEL) !== null;
  }
  function isInParsedPart(node) {
    const e = elementOf(node);
    return e !== null && e.closest(PARSED) !== null;
  }
  function isParsedContent(node) {
    const e = elementOf(node);
    if (e === null || e.closest(PARSED) === null) return false;
    const td = e.closest("td");
    return td === null || td.matches(PARSED_CELL);
  }
  function holdsParsedPart(node) {
    if (node.nodeType !== 1) return false;
    const e = node;
    return e.matches(PARSED) || e.querySelector(PARSED) !== null;
  }
  function addModalsIn(node, out) {
    if (node.nodeType !== 1) return;
    const e = node;
    if (e.matches(MODAL)) out.add(e);
    for (const m of Array.from(e.querySelectorAll(MODAL))) out.add(m);
  }
  function watchedClasses(value, watched) {
    return (value ?? "").split(/\s+/).filter((c) => watched.includes(c)).sort().join(" ");
  }
  function collectAttributeChange(record, out) {
    const target = record.target;
    if (isPanelNode(target)) return;
    const modal = target.matches(MODAL) ? target : target.closest(MODAL);
    if (!modal) return;
    if (record.attributeName === "class") {
      const watched = modal === target ? WATCHED_CLASSES : WATCHED_CLASSES.filter((c) => c !== CLASS.open);
      const before = watchedClasses(record.oldValue, watched);
      if (before !== watchedClasses(target.getAttribute("class"), watched)) out.add(modal);
      return;
    }
    if (isInParsedPart(target) || holdsParsedPart(target)) out.add(modal);
  }
  function collectLostPanel(target, out) {
    const e = elementOf(target);
    const modal = e?.closest(MODAL);
    if (!e || !modal || !modal.matches(MODAL_OPEN)) return;
    const body = e.closest(MODAL_BODY) ?? modal;
    if (body.querySelector(PANEL) === null) out.add(modal);
  }
  function collectAffectedModals(record, out) {
    if (record.type === "attributes") {
      collectAttributeChange(record, out);
      return;
    }
    if (isPanelNode(record.target)) return;
    const added = Array.from(record.addedNodes);
    const removed = Array.from(record.removedNodes);
    const changed = [...added, ...removed];
    if (changed.length > 0 && changed.every((n) => n.nodeType === 1 && n.matches(PANEL))) {
      if (removed.length > 0) collectLostPanel(record.target, out);
      return;
    }
    for (const n of added) addModalsIn(n, out);
    const modal = elementOf(record.target)?.closest(MODAL);
    if (!modal) return;
    if (isParsedContent(record.target) || changed.some(holdsParsedPart)) out.add(modal);
  }
  function observeHostPage(doc, run) {
    const view = doc.defaultView;
    const observer = new view.MutationObserver((records) => {
      const modals = /* @__PURE__ */ new Set();
      for (const record of records) collectAffectedModals(record, modals);
      if (modals.size > 0) run([...modals]);
    });
    observer.observe(doc.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: WATCHED_ATTRIBUTES
    });
    return observer;
  }
  function start() {
    const deps = {
      version: true ? "1.0.2" : "dev",
      search: (release, signal) => searchReleases(release, fetch, void 0, signal),
      lookup: (mbid, signal) => lookupRelease(mbid, fetch, void 0, signal),
      open: (url) => {
        window.open(url, "_blank", "noopener");
      }
    };
    observeHostPage(document, (modals) => enhanceModals(modals, deps));
    enhanceOpenModals(document, deps);
  }
  if (typeof window !== "undefined" && typeof document !== "undefined" && /minc\.or\.jp$/.test(window.location.hostname)) {
    start();
  }
})();
