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

/**
 * True for a disc, medium or track position that export can name: a whole number from 1 that is a safe
 * integer. A larger number loses digits, and its text can be an exponent such as "1e+21".
 */
export function isPosition(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 1;
}

/** A track number: a position (see `isPosition`) in digits only; null for any other text. */
function toTrackNumber(s: string): number | null {
  if (!/^\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return isPosition(n) ? n : null;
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
function parseDisc(
  wrapper: Element,
  position: number,
  productTracks: number | null,
): { disc: MincDisc; counted: number | null; unreadable: MincRelease["unreadableTracks"] } | null {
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
  const unreadable: MincRelease["unreadableTracks"] = [];
  rows.forEach((tr, i) => {
    const orderText = text(tr.querySelector(cell(TRACK_COLUMN.order)));
    const rawIsrc = text(tr.querySelector(cell(TRACK_COLUMN.isrc))).toUpperCase();
    const isrc = isValidIsrc(rawIsrc) ? rawIsrc : null;
    const pos = toTrackNumber(orderText);
    if (pos === null) {
      // A row without an ISRC sends nothing. A row with one has no track to go to, so it blocks export.
      if (isrc !== null) unreadable.push({ disc: position, row: i + 1, isrc, text: orderText });
      return;
    }
    tracks.push({ position: pos, title: text(tr.querySelector(cell(TRACK_COLUMN.title))), isrc });
  });
  // A table that gives no tracks, while the page shows that the disc has some, is not complete (for
  // example while MINC reloads it). A disc whose data counts no tracks and whose table has no rows is empty.
  // A table whose rows have ISRCs but no readable track numbers keeps the disc, so the unreadable rows can
  // say why export is blocked.
  if (tracks.length === 0 && unreadable.length === 0 && (rows.length > 0 || (countedTracks ?? 0) > 0)) return null;
  // A table with fewer tracks than the count is still a disc: MINC lists 30 of the 31 tracks it counts on
  // some products (VTCL-60021). The tracks keep their own positions, so the caller only warns about it.
  return { disc: { position, format, kind: discKind(format), tracks }, counted: countedTracks, unreadable };
}

/**
 * The highest disc position that the page can name. A higher label or set count is a page error, and the
 * list of discs that the page does not show would be too long to make.
 */
const MAX_DISCS = 1000;

/** The disc number of a wrapper's "[DiscN]" label, or null when the wrapper has no label. */
function discLabel(wrapper: Element): number | null {
  const t = text(wrapper.querySelector(DISC_DATA)).normalize("NFKC");
  return toInt(matchGroup(t, /\[\s*Disc\s*(\d+)\s*\]/i));
}

/**
 * The position of each disc wrapper, in page order. When every wrapper has a "[DiscN]" label, the labels
 * give the positions, so a wrapper that is gone (for example while MINC reloads it) does not move the
 * other discs. Without labels, the place on the page gives the positions, but only when the wrappers are
 * as many as the set count says; else a disc could be gone from any place. `unknown` is true when the
 * positions are not certain: some wrappers have a label and others do not, two labels are the same, a
 * label is 0 or higher than the set count, a label or the set count is higher than `MAX_DISCS`, or there
 * are no labels and the count does not match.
 */
function discPositions(wrappers: Element[], discCount: number | null): { positions: number[]; unknown: boolean } {
  const labels = wrappers.map(discLabel);
  const order = wrappers.map((_, i) => i + 1);
  if (labels.every((l) => l === null)) {
    const unknown = discCount === null ? wrappers.length > 1 : discCount !== wrappers.length;
    return { positions: order, unknown };
  }
  if (labels.some((l) => l === null)) return { positions: order, unknown: true };
  const positions = labels as number[];
  const unknown =
    new Set(positions).size !== positions.length ||
    (discCount !== null && discCount > MAX_DISCS) ||
    positions.some((p) => p < 1 || p > MAX_DISCS || (discCount !== null && p > discCount));
  return { positions: unknown ? order : positions, unknown };
}

export function parseProductModal(modalBody: Element): MincRelease | null {
  const detail = modalBody.querySelector(DETAIL);
  if (!detail) return null;
  // The script's own panel sits inside .detail_data; leave its text out of the header.
  const header = textOutside(detail, PANEL);
  const discCount = toInt(matchGroup(header, /セット数：\s*(\d+)/));
  const trackCount = toInt(matchGroup(header, /収録曲数：\s*(\d+)/));

  const wrappers = Array.from(modalBody.querySelectorAll(DISC));
  const { positions, unknown } = discPositions(wrappers, discCount);
  // The product's track count is a disc's count only when the product has that one disc.
  const singleDiscTracks = wrappers.length === 1 && (discCount === null || discCount === 1) ? trackCount : null;
  const discs: MincDisc[] = [];
  const missingDiscs: number[] = [];
  const shortDiscs: MincRelease["shortDiscs"] = [];
  const unreadableTracks: MincRelease["unreadableTracks"] = [];
  wrappers.forEach((w, i) => {
    const d = parseDisc(w, positions[i], singleDiscTracks);
    if (!d) {
      missingDiscs.push(positions[i]);
      return;
    }
    discs.push(d.disc);
    unreadableTracks.push(...d.unreadable);
    // Rows with a blank ISRC count as tracks. A count of 0 is not compared: MINC gives 0 for some video
    // discs that list tracks.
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
  // The positions that the set count, or a higher disc label, expects but that no wrapper shows.
  const unshownDiscs: number[] = [];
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
    unreadableTracks,
  };
}
