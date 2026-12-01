import { buildScript } from "../../../lib/test/build-helper";

describe("build", () => {
  it("writes one user.js file with the header and version", () => {
    const { out, header, version } = buildScript("minc-isrc-to-musicbrainz");
    expect(out.startsWith(header.trimEnd() + "\n")).toBe(true);
    expect(out).toContain(`// @version      ${version}`);
    expect(out).toContain("@namespace    https://github.com/ibmibmibm/userscripts");
    expect(out).toContain("@downloadURL  https://github.com/ibmibmibm/userscripts/raw/main/dist/minc-isrc-to-musicbrainz.user.js");
    expect(out).toContain("@match        https://www.minc.or.jp/product/list*");
    expect(out).toContain("@match        https://www.minc.or.jp/music/list*");
    expect(out).toContain("@grant        none");
    expect(out).toContain(`"${version}"`);
    expect(out).not.toContain("__VERSION__");
  });
});
