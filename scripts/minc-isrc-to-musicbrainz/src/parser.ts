import { cell, DETAIL, DISC, DISC_DATA, MODAL, MODAL_TITLE, PANEL, TRACK_COLUMN, TRACK_LIST } from "./selectors";
import type { DiscKind, MincDisc, MincRelease, MincTrack } from "./types";

const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;

export function isValidIsrc(s: string): boolean {
  return ISRC_RE.test(s);
}

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Like text(), but skips the subtrees of elements that match `skip`, without copying the element. */
function textOutside(root: Element, skip: string): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) parts.push((child as Text).data);
      else if (child.nodeType === 1 && !(child as Element).matches(skip)) walk(child);
    }
  };
  walk(root);
  return parts.join("").replace(/\s+/g, " ").trim();
}

function matchGroup(src: string, re: RegExp): string | null {
  const m = src.match(re);
  return m && m[1] !== undefined ? m[1] : null;
}

function toInt(s: string | null): number | null {
  if (s === null || s === "") return null;
  const n = parseInt(s, 10);
  return Number.isNaN(n) ? null : n;
}

export function discKind(format: string): DiscKind {
  return /dvd|blu-?ray/i.test(format) ? "video" : "audio";
}

/**
 * Parses one disc. `productTracks` is the product's track count; it stands for the disc's own count when
 * the product has this one disc only and the disc data gives no count (or there is no disc data). A count
 * of 0 in the disc data is a count, not a missing one.
 */
function parseDisc(wrapper: Element, position: number, productTracks: number | null): MincDisc | null {
  const table = wrapper.querySelector(TRACK_LIST);
  if (!table) return null;

  let format = "CD";
  let discTracks: number | null = null;
  const diskData = wrapper.querySelector(DISC_DATA);
  if (diskData) {
    const t = text(diskData).normalize("NFKC");
    const f = matchGroup(t, /形態:\s*(.+?)\s*(?:カタログ番号|収録曲数|$)/);
    if (f && f.length > 0) format = f;
    discTracks = toInt(matchGroup(t, /収録曲数:\s*(\d+)/));
  }
  // Disc data that MINC has not filled yet gives no count; the product count still applies to its one disc.
  const countedTracks = discTracks ?? productTracks;

  const rows = Array.from(table.querySelectorAll("tr")).filter((tr) => tr.querySelector("td"));
  const tracks: MincTrack[] = [];
  for (const tr of rows) {
    const orderCell = tr.querySelector(cell(TRACK_COLUMN.order));
    if (!orderCell) continue;
    const pos = toInt(text(orderCell));
    if (pos === null) continue;
    const rawIsrc = text(tr.querySelector(cell(TRACK_COLUMN.isrc))).toUpperCase();
    tracks.push({
      position: pos,
      title: text(tr.querySelector(cell(TRACK_COLUMN.title))),
      isrc: isValidIsrc(rawIsrc) ? rawIsrc : null,
    });
  }
  // A table that gives no tracks, while the page shows that the disc has some, is not complete (for
  // example while MINC reloads it). A disc whose data counts no tracks and whose table has no rows is empty.
  if (tracks.length === 0 && (rows.length > 0 || (countedTracks ?? 0) > 0)) return null;
  // A table with fewer tracks than the disc data counts is only partly loaded. Rows with a blank ISRC count
  // as tracks. A count of 0 is not checked: MINC gives 0 for some video discs that list tracks.
  if (countedTracks !== null && countedTracks > 0 && tracks.length < countedTracks) return null;

  return { position, format, kind: discKind(format), tracks };
}

export function parseProductModal(modalBody: Element): MincRelease | null {
  const detail = modalBody.querySelector(DETAIL);
  if (!detail) return null;
  // The script's own panel sits inside .detail_data; leave its text out of the header.
  const header = textOutside(detail, PANEL);
  const discCount = toInt(matchGroup(header, /セット数：\s*(\d+)/));
  const trackCount = toInt(matchGroup(header, /収録曲数：\s*(\d+)/));

  // A disc's position is the place of its wrapper. Thus a disc whose track table is gone (for example
  // while MINC reloads it) does not move the discs after it to a lower position.
  const wrappers = Array.from(modalBody.querySelectorAll(DISC));
  // The product's track count is a disc's count only when the product has that one disc.
  const singleDiscTracks = wrappers.length === 1 && (discCount === null || discCount === 1) ? trackCount : null;
  const discs: MincDisc[] = [];
  const missingDiscs: number[] = [];
  wrappers.forEach((w, i) => {
    const d = parseDisc(w, i + 1, singleDiscTracks);
    if (d) discs.push(d);
    else missingDiscs.push(i + 1);
  });
  if (discs.length === 0) return null;
  const unshownDiscs: number[] = [];
  for (let p = wrappers.length + 1; discCount !== null && p <= discCount; p += 1) unshownDiscs.push(p);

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
  };
}
