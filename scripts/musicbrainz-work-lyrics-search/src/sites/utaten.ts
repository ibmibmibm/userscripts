import type { Query, Row, Site } from "../types";
import { abs, row, text, withParams } from "./util";

function writers(cell: Element | null, label: string): string {
  if (!cell) return "";
  const p = Array.from(cell.querySelectorAll("p")).find((x) => text(x).startsWith(label));
  return p ? Array.from(p.querySelectorAll(".songWriters a")).map(text).filter(Boolean).join(" / ") : "";
}

/**
 * A trailing bracketed note that advertises a tie-in, like "(ドラマ 「アンナチュラル」 主題歌)". Notes
 * that tell the song apart, like "(Japanese Ver.)", have none of these words and stay.
 */
const TIE_IN = /\s*[(（][^()（）]*(?:主題歌|挿入歌|テーマ|オープニング|エンディング|イメージソング|CMソング|CM曲|タイアップ|応援ソング)[^()（）]*[)）]\s*$/;

/** The title without its tie-in notes; the whole title when that leaves nothing. */
export function stripTieIn(title: string): string {
  let out = title;
  for (let next = out.replace(TIE_IN, ""); next !== out && next; next = out.replace(TIE_IN, "")) out = next;
  return out;
}

export const utaten: Site = {
  id: "utaten",
  name: "UtaTen",
  origin: "https://utaten.com",
  // UtaTen answers a search that has no Referer with an empty page. The userscript manager sends
  // none, so the request names the site itself.
  headers: { Referer: "https://utaten.com/" },
  buildUrl(q: Query): string {
    return withParams("https://utaten.com/search", { title: q.title, artist_name: q.artist, lyricist: q.lyricist, composer: q.composer });
  },
  parse(doc: Document, origin: string): Row[] {
    const rows: Row[] = [];
    for (const tr of Array.from(doc.querySelectorAll("table.searchResult tr"))) {
      const link = tr.querySelector(".searchResult__title a");
      if (!link) continue;
      const url = abs(origin, link.getAttribute("href"));
      if (!url) continue;
      const writersCell = tr.querySelector(".searchResult__lyricist");
      const title = text(link);
      const matchTitle = stripTieIn(title);
      rows.push(
        row({
          url,
          title,
          ...(matchTitle !== title ? { matchTitle } : {}),
          artist: text(tr.querySelector(".searchResult__artist > p a")),
          lyricist: writers(writersCell, "作詞"),
          composer: writers(writersCell, "作曲"),
        }),
      );
    }
    return rows;
  },
};
