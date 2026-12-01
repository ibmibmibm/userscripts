/**
 * Percent-encode a string as Shift_JIS bytes, for sites (kashinavi) that decode
 * their query string as Shift_JIS rather than UTF-8. Browsers cannot encode to
 * Shift_JIS directly (TextEncoder is UTF-8 only), so this builds a decode table
 * once, lazily, using TextDecoder("shift_jis") (available in both Node and
 * browsers) and inverts it the way the WHATWG Shift_JIS encoder reads the index:
 * https://encoding.spec.whatwg.org/#shift_jis-encoder
 */

let table: Map<string, number[]> | null = null;

/** The WHATWG encoder skips these pointers, the NEC-selected IBM extensions, which repeat the IBM extensions at 0xFA-0xFC. */
const NEC_IBM_FIRST = 8272;
const NEC_IBM_LAST = 8835;

/** Code points the WHATWG encoder maps by its own steps rather than by the index. */
const SPECIAL: Array<[string, number[]]> = [
  ["\u0080", [0x80]],
  ["¥", [0x5c]],
  ["‾", [0x7e]],
  // U+2212 MINUS SIGN is encoded as U+FF0D FULLWIDTH HYPHEN-MINUS.
  ["−", [0x81, 0x7c]],
];

/** The index pointer of a two-byte sequence. */
function pointer(lead: number, trail: number): number {
  return (lead - (lead < 0xa0 ? 0x81 : 0xc1)) * 188 + trail - (trail < 0x7f ? 0x40 : 0x41);
}

function buildTable(): Map<string, number[]> {
  const decoder = new TextDecoder("shift_jis");
  const map = new Map<string, number[]>(SPECIAL);

  /** Keeps the first bytes of a character, so it gets its lowest pointer, as the encoder does. */
  const setIfNew = (ch: string, bytes: number[]): void => {
    if (Array.from(ch).length !== 1 || ch === "�" || map.has(ch)) return;
    // The decoder maps the user-defined area (pointers 8836-10715) to U+E000-U+E757; the encoder does not map them back.
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xe000 && cp <= 0xf8ff) return;
    map.set(ch, bytes);
  };

  // ASCII, single byte.
  for (let b = 0x00; b <= 0x7f; b++) setIfNew(decoder.decode(new Uint8Array([b])), [b]);

  // Half-width kana, single byte.
  for (let b = 0xa1; b <= 0xdf; b++) setIfNew(decoder.decode(new Uint8Array([b])), [b]);

  // Two-byte pairs: lead 0x81-0x9F, 0xE0-0xFC; trail 0x40-0x7E, 0x80-0xFC.
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    if (!((lead >= 0x81 && lead <= 0x9f) || (lead >= 0xe0 && lead <= 0xfc))) continue;
    for (let trail = 0x40; trail <= 0xfc; trail++) {
      if (!((trail >= 0x40 && trail <= 0x7e) || (trail >= 0x80 && trail <= 0xfc))) continue;
      const p = pointer(lead, trail);
      if (p >= NEC_IBM_FIRST && p <= NEC_IBM_LAST) continue;
      setIfNew(decoder.decode(new Uint8Array([lead, trail])), [lead, trail]);
    }
  }

  return map;
}

function toPercentByte(b: number): string {
  return `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
}

/** Percent-encode `value` as Shift_JIS bytes; unmappable characters become "?". */
export function shiftJisEncode(value: string): string {
  if (!table) table = buildTable();
  let out = "";
  for (const ch of value) {
    const bytes = table.get(ch) ?? [0x3f];
    for (const b of bytes) out += toPercentByte(b);
  }
  return out;
}
