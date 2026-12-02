import type { Query, Row, Site } from "../types";
import { abs, row, text, withParams } from "./util";

/**
 * Keeps the letters and digits (and the marks on them) of a title. A removed symbol takes its marks with it,
 * such as the U+FE0F that makes ❤ an emoji. A title of symbols only is sent as it is.
 */
export function searchTitle(title: string): string {
  return title.replace(/[^\p{L}\p{N}\p{M}]\p{M}*/gu, "") || title;
}

export const jLyric: Site = {
  id: "j-lyric",
  name: "J-Lyric",
  origin: "https://j-lyric.net",
  buildUrl(q: Query): string {
    // J-Lyric matches titles with every space and symbol taken out: "Perfect World", "Love & Like"
    // and "Bling-Bang-Bang-Born" find nothing, but "PerfectWorld", "LoveLike" and "BlingBangBangBorn"
    // find the song. The artist search has no such problem.
    const params: Record<string, string> = { kt: searchTitle(q.title), ct: "2" };
    if (q.artist.trim()) {
      params.ka = q.artist;
      params.ca = "2";
    }
    return withParams("https://j-lyric.net/search.php", params);
  },
  parse(doc: Document, origin: string): Row[] {
    const rows: Row[] = [];
    for (const bdy of Array.from(doc.querySelectorAll("div.bdy"))) {
      const link = bdy.querySelector("p.mid a");
      if (!link) continue;
      const url = abs(origin, link.getAttribute("href"));
      if (!url) continue;
      const singer = Array.from(bdy.querySelectorAll("p.sml")).find((p) => text(p).startsWith("歌："));
      rows.push(row({ url, title: text(link), artist: text(singer?.querySelector("a")) }));
    }
    return rows;
  },
};
