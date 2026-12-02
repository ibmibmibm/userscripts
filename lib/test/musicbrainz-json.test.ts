import { arr, artistCreditPhrase, isJson, luceneQuote, MBID_PATTERN, objects, parseMbRef, str, strings } from "../musicbrainz-json";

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

  it("keeps every member, null included", () => {
    expect(arr([1, null, "a"])).toEqual([1, null, "a"]);
  });
});

describe("isJson", () => {
  it("accepts a non-null object that is not an array", () => {
    expect(isJson({})).toBe(true);
    expect(isJson(null)).toBe(false);
    expect(isJson([])).toBe(false);
    expect(isJson("a")).toBe(false);
    expect(isJson(1)).toBe(false);
    expect(isJson(undefined)).toBe(false);
  });
});

describe("objects", () => {
  it("keeps only the object members of an array", () => {
    const a = { x: 1 };
    const b = { y: 2 };
    expect(objects([a, null, "s", 1, [], undefined, b])).toEqual([a, b]);
    expect(objects(undefined)).toEqual([]);
    expect(objects({ x: 1 })).toEqual([]);
  });
});

describe("str", () => {
  it("gives a non-empty string as is and null for anything else", () => {
    expect(str("a")).toBe("a");
    expect(str("")).toBe(null);
    expect(str(1)).toBe(null);
    expect(str(null)).toBe(null);
    expect(str(undefined)).toBe(null);
  });
});

describe("strings", () => {
  it("keeps only the string members of an array", () => {
    expect(strings(["a", null, 1, {}, "", "b"])).toEqual(["a", "", "b"]);
    expect(strings(null)).toEqual([]);
  });
});

describe("MBID_PATTERN", () => {
  const whole = new RegExp(`^${MBID_PATTERN}$`, "i");

  it("matches a whole MBID in either case", () => {
    expect(whole.test("8c1bd1c5-dd30-4e0e-8a4b-5e8b1a3b5f1e")).toBe(true);
    expect(whole.test("8C1BD1C5-DD30-4E0E-8A4B-5E8B1A3B5F1E")).toBe(true);
  });

  it("does not match a wrong shape", () => {
    expect(whole.test("8c1bd1c5dd304e0e8a4b5e8b1a3b5f1e")).toBe(false);
    expect(whole.test("8c1bd1c5-dd30-4e0e-8a4b-5e8b1a3b5f1")).toBe(false);
    expect(whole.test("gc1bd1c5-dd30-4e0e-8a4b-5e8b1a3b5f1e")).toBe(false);
  });

  it("has no capture group of its own", () => {
    const m = new RegExp(`^/work/(${MBID_PATTERN})$`).exec("/work/8c1bd1c5-dd30-4e0e-8a4b-5e8b1a3b5f1e");
    expect(m?.length).toBe(2);
  });
});

describe("parseMbRef", () => {
  const ID = "8c1bd1c5-dd30-4e0e-8a4b-5e8b1a3b5f1e";

  it("takes a bare MBID, trimmed and lower-cased, for any entity", () => {
    expect(parseMbRef(` ${ID} `, "work")).toBe(ID);
    expect(parseMbRef(ID.toUpperCase(), "release")).toBe(ID);
  });

  it("takes an http or https URL of the entity on musicbrainz.org or a subdomain", () => {
    expect(parseMbRef(`https://musicbrainz.org/release/${ID}`, "release")).toBe(ID);
    expect(parseMbRef(`https://beta.musicbrainz.org/work/${ID}/edit`, "work")).toBe(ID);
    expect(parseMbRef(`https://www.musicbrainz.org/work/${ID.toUpperCase()}?x=1#y`, "work")).toBe(ID);
    expect(parseMbRef(`http://MusicBrainz.org/release/${ID}`, "release")).toBe(ID);
  });

  it("rejects a URL of another entity", () => {
    expect(parseMbRef(`https://musicbrainz.org/work/${ID}`, "release")).toBeNull();
    expect(parseMbRef(`https://musicbrainz.org/release-group/${ID}`, "release")).toBeNull();
    expect(parseMbRef(`https://musicbrainz.org/release/${ID}`, "work")).toBeNull();
  });

  it("rejects other hosts, protocols, paths and text", () => {
    expect(parseMbRef("", "work")).toBeNull();
    expect(parseMbRef("Lemon", "work")).toBeNull();
    expect(parseMbRef(`https://notmusicbrainz.org/work/${ID}`, "work")).toBeNull();
    expect(parseMbRef(`https://musicbrainz.org.evil.example/work/${ID}`, "work")).toBeNull();
    expect(parseMbRef(`https://evil.example/musicbrainz.org/work/${ID}`, "work")).toBeNull();
    expect(parseMbRef(`ftp://musicbrainz.org/work/${ID}`, "work")).toBeNull();
    expect(parseMbRef(`https://musicbrainz.org/artist/x/work/${ID}`, "work")).toBeNull();
    expect(parseMbRef(`https://musicbrainz.org/work/${ID}x`, "work")).toBeNull();
    expect(parseMbRef(`see musicbrainz.org/work/${ID}`, "work")).toBeNull();
  });
});

describe("artistCreditPhrase", () => {
  it("joins the credited names with their join phrases", () => {
    const credit = [
      { name: "A", joinphrase: " feat. ", artist: { name: "Artist A" } },
      { name: "B", joinphrase: "" },
    ];
    expect(artistCreditPhrase(credit)).toBe("A feat. B");
  });

  it("keeps spaces as they are", () => {
    expect(artistCreditPhrase([{ name: " A ", joinphrase: " & " }, { name: "B " }])).toBe(" A  & B ");
  });

  it("reads a missing or non-string name or join phrase as empty", () => {
    expect(artistCreditPhrase([{ joinphrase: 1 }, { name: null }, { name: "C" }])).toBe("C");
  });

  it("skips a credit member that is not an object", () => {
    expect(artistCreditPhrase([null, { name: "A", joinphrase: " & " }, "x", { name: "B" }])).toBe("A & B");
  });

  it("gives an empty string for no credit", () => {
    expect(artistCreditPhrase(undefined)).toBe("");
    expect(artistCreditPhrase([])).toBe("");
    expect(artistCreditPhrase("x")).toBe("");
  });
});
