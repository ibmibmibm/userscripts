# JASRAC / MINC work to MusicBrainz

A userscript for the work detail pages of [J-WID](https://www2.jasrac.or.jp/eJwid/) (JASRAC) and
[音楽権利情報検索ナビ (MINC)](https://www.minc.or.jp/). It adds a MusicBrainz panel that reads the work
(title, JASRAC code, NexTone code, ISWC, credits, titles, artists) and opens the MusicBrainz work editor
in a new tab with the fields prefilled. You review and submit on MusicBrainz.

## Install

1. Install a userscript manager such as Tampermonkey or Violentmonkey.
2. Open https://github.com/ibmibmibm/userscripts/raw/main/dist/jasrac-minc-work-to-musicbrainz.user.js and accept the install.
   The script updates itself from that URL.

## Use

1. Open a work detail page on J-WID (`作品詳細画面`) or on MINC (`/saku/detail/`, needs a MINC login).
2. The panel lists the relationships it will seed: 作詞 → lyricist, 補詞 → additional lyricist, 訳詞 → translator,
   作曲 → composer, 編曲 → arranger, 作曲作詞 and 不明 → writer, 出版者 / 出版社 → publisher, サブ出版 → sub-publisher.
   Names are folded for the seeded relationship target (`堀内　孝太` → `堀内孝太`, `日本テレビ音楽　株式会社` → `日本テレビ音楽`).
   The edit note keeps the original spelling.
   The MusicBrainz column picks an artist or label for each name, so the form opens with the entity already
   chosen. The script searches MusicBrainz for each name. It selects, in this order: the entity that the selected
   work already links under that name, your earlier choice, the only exact match, or the only exact match that you
   used recently on MusicBrainz. Otherwise it seeds the name. You can change each choice in its dropdown.
3. When the work has an ISWC, click "Search by ISWC" to search MusicBrainz for it. One hit is preselected. Use
   "Search by title" or paste a MusicBrainz work URL or MBID to pick another work.
4. Click "Create work in MusicBrainz" to open a prefilled new-work form, or "Update …" to open the edit form of the
   selected work with only the missing ISWC, codes, type, and relationships added.
   A relationship counts as present when its type and attributes match and the source name matches the artist's or
   label's name, its sort name, or the name the relationship credits it as.
   A relationship that the work already has with the same type and name but other attributes (for example a plain
   lyricist where JASRAC lists 補詞, or a publisher where it lists サブ出版) is not added. The panel lists it under
   "Not added" with what MusicBrainz has, so you can fix it by hand.
   When the relationships alone make the URL longer than 8000 characters, even after the edit note is shortened, the
   script opens nothing and says so. Add some relationships by hand in that case.
5. Check every seeded relationship on MusicBrainz. JASRAC sometimes lists wrong or duplicate credits, and a seeded
   name still needs to be matched to the right MusicBrainz artist or label. Then submit on MusicBrainz.

The script keeps your choices in the userscript storage, shared by J-WID and MINC. On musicbrainz.org it only reads
the list of artists and labels that you recently picked in MusicBrainz, and changes nothing on the page. The script
removes a choice that it did not use for 365 days, and a recent entity that it did not see for 365 days. To remove
everything, use "Clear MusicBrainz match cache" in the userscript manager menu. A recent entity that it removes comes back only
when you pick it again on MusicBrainz.

Titles that JASRAC stores as `ＡＬＭＩＧＨＴＹ　　ＴＨＥ` are seeded as `THE ALMIGHTY`. Letter case is not changed.

## Develop

Run `npm test` and `node build.mjs jasrac-minc-work-to-musicbrainz` from the repository root. Test fixtures under
`test/fixtures/` are captured from real pages (J-WID needs a session, MINC needs a login) and from the MusicBrainz
web service. Bump `@version` in `header.txt` before a release.

The J-WID parser reads the text at the start of `.baseinfo--name`, `.baseinfo--code strong`, the ISWC in `.baseinfo--iswc`, the credit table under
`div#tab-def`, the `作品タイトル` table, and `section[data-role='artist']`. The MINC parser reads the tables in
`#jasrac-area` and `#nextone-area`. An empty panel after a site redesign points there.
