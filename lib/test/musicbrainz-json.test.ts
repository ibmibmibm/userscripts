import { arr, luceneQuote } from "../musicbrainz-json";

describe("luceneQuote", () => {
  it("quotes the text", () => {
    expect(luceneQuote("Lemon")).toBe('"Lemon"');
    expect(luceneQuote("")).toBe('""');
  });

  it("escapes quotes and backslashes only", () => {
    expect(luceneQuote('say "hi"')).toBe('"say \\"hi\\""');
    expect(luceneQuote("a\\b")).toBe('"a\\\\b"');
    expect(luceneQuote("a:b (c) AND d*")).toBe('"a:b (c) AND d*"');
  });
});

describe("arr", () => {
  it("gives an array as is and an empty array for anything else", () => {
    const a = [{ x: 1 }];
    expect(arr(a)).toBe(a);
    expect(arr(undefined)).toEqual([]);
    expect(arr({ length: 1 })).toEqual([]);
  });
});
