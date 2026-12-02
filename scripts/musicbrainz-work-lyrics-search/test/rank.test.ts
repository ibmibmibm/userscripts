import { rankRows, scoreRow } from "../src/rank";
import type { Query, Row } from "../src/types";

const q: Query = { title: "Lemon", artist: "米津玄師", lyricist: "米津玄師", composer: "米津玄師" };
const row = (over: Partial<Row>): Row => ({ url: "https://example.invalid/1", title: "", artist: "", lyricist: "", composer: "", ...over });

describe("scoreRow", () => {
  it("counts fields that are filled on both sides and match", () => {
    const s = scoreRow(q, row({ title: "Lemon(ドラマ 「アンナチュラル」 主題歌)", artist: "米津 玄師", lyricist: "米津玄師", composer: "米津玄師" }));
    expect(s.score).toBe(3);
    expect(s.matched).toEqual(["artist", "lyricist", "composer"]);
  });

  it("ignores fields that are empty in the query or the row", () => {
    const s = scoreRow({ ...q, lyricist: "", composer: "" }, row({ title: "LEMON", artist: "米津玄師", lyricist: "someone" }));
    expect(s.score).toBe(2);
    expect(s.matched).toEqual(["title", "artist"]);
  });

  it("matches any of several names in the query", () => {
    const s = scoreRow({ ...q, composer: "伊藤真澄 / 米津玄師" }, row({ composer: "米津玄師" }));
    expect(s.matched).toEqual(["composer"]);
  });
});

describe("matchTitle", () => {
  it("compares the title with matchTitle when a row has one", () => {
    const s = scoreRow({ ...q, artist: "", lyricist: "", composer: "" }, row({ title: "Lemon(ドラマ 主題歌)", matchTitle: "Lemon" }));
    expect(s.matched).toEqual(["title"]);
  });

  it("also matches the full displayed title, and counts the title once", () => {
    const r = row({ title: "Lemon(ドラマ 主題歌)", matchTitle: "Lemon", artist: "米津玄師" });
    const full = scoreRow({ ...q, title: "Lemon(ドラマ 主題歌)", lyricist: "", composer: "" }, r);
    expect(full.matched).toEqual(["title", "artist"]);
    expect(full.score).toBe(2);
    const both = scoreRow({ ...q, lyricist: "", composer: "" }, r);
    expect(both.score).toBe(2);
  });
});

describe("rankRows", () => {
  it("sorts by score, then keeps the site order", () => {
    const rows = [
      row({ url: "a", title: "Lemonade", artist: "aespa" }),
      row({ url: "b", title: "Lemon", artist: "島津亜矢" }),
      row({ url: "c", title: "Lemon", artist: "米津玄師" }),
      row({ url: "d", title: "LEMON", artist: "serial TV drama" }),
    ];
    expect(rankRows(q, rows).map((s) => `${s.row.url}:${s.score}`)).toEqual(["c:2", "b:1", "d:1", "a:0"]);
  });

  it("keeps the site order of many rows with equal scores", () => {
    const rows = Array.from({ length: 30 }, (_, i) => row({ url: String(i), title: i % 3 ? "Lemon" : "x" }));
    const ranked = rankRows(q, rows).map((s) => Number(s.row.url));
    const expected = [...rows.keys()].filter((i) => i % 3).concat([...rows.keys()].filter((i) => !(i % 3)));
    expect(ranked).toEqual(expected);
  });
});

describe("rankRows and scoreRow", () => {
  it("score each row the same way", () => {
    const query: Query = { title: " Ｌｅｍｏｎ ", artist: "Kenshi Yonezu / 米津玄師", lyricist: "", composer: "Yonezu Kenshi" };
    const rows = [
      row({ url: "a", title: "lemon", artist: "米津 玄師", composer: "Kenshi Yonezu" }),
      row({ url: "b", title: "Lemon!", artist: "Yonezu Kenshi", lyricist: "米津玄師" }),
      row({ url: "c", title: "LEMON", artist: "someone", composer: "kenshi yonezu / other" }),
    ];
    const byUrl = new Map(rows.map((r) => [r.url, scoreRow(query, r)]));
    for (const s of rankRows(query, rows)) expect(s).toEqual(byUrl.get(s.row.url));
  });
});
