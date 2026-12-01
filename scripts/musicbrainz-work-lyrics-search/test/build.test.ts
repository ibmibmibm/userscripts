import { buildScript } from "../../../lib/test/build-helper";

describe("build", () => {
  it("writes one user.js file with the header, grants, and connects", () => {
    const { out, header, version } = buildScript("musicbrainz-work-lyrics-search");
    expect(out.startsWith(header.trimEnd() + "\n")).toBe(true);
    expect(out).toContain("@match        https://musicbrainz.org/work/*/edit*");
    expect(out).toContain("@match        https://musicbrainz.org/work/create*");
    expect(out).toContain("@grant        GM_xmlhttpRequest");
    for (const host of ["j-lyric.net", "utaten.com", "www.uta-net.com", "kashinavi.com", "petitlyrics.com", "www.joysound.com"]) {
      expect(out).toContain(`@connect      ${host}`);
    }
    expect(out).toContain(`"${version}"`);
    expect(out).not.toContain("__VERSION__");
  });
});
