import { shiftJisEncode } from "../src/sites/shift-jis";

describe("shiftJisEncode", () => {
  it("encodes ASCII, half-width kana, and JIS X 0208 characters", () => {
    expect(shiftJisEncode("A1")).toBe("%41%31");
    expect(shiftJisEncode("ﾚﾓﾝ")).toBe("%DA%D3%DD");
    expect(shiftJisEncode("レモン")).toBe("%83%8C%83%82%83%93");
  });

  it("follows the WHATWG encoder special cases", () => {
    expect(shiftJisEncode("\u0080")).toBe("%80");
    expect(shiftJisEncode("¥")).toBe("%5C");
    expect(shiftJisEncode("‾")).toBe("%7E");
    expect(shiftJisEncode("−")).toBe("%81%7C");
  });

  it("encodes IBM extensions at their 0xFA-0xFC bytes, not at the NEC-selected 0xED-0xEE duplicates", () => {
    expect(shiftJisEncode("纊")).toBe("%FA%5C");
    expect(shiftJisEncode("ⅰ")).toBe("%FA%40");
    // Characters that also appear earlier in the index keep their first place.
    expect(shiftJisEncode("≒")).toBe("%81%E0");
    expect(shiftJisEncode("￢")).toBe("%81%CA");
  });

  it("writes ? for characters with no Shift_JIS bytes, private use characters included", () => {
    expect(shiftJisEncode("")).toBe("%3F");
    expect(shiftJisEncode("한")).toBe("%3F");
    expect(shiftJisEncode("😀")).toBe("%3F");
  });
});
