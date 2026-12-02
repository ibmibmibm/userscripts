import { buildScript } from "../../../lib/test/build-helper";

describe("build", () => {
  it("writes one user.js file with the header and version", () => {
    const { out, header, version } = buildScript("jasrac-minc-work-to-musicbrainz");
    expect(out.startsWith(header.trimEnd() + "\n")).toBe(true);
    expect(out).toContain(`// @version      ${version}`);
    expect(out).toContain("@downloadURL  https://github.com/ibmibmibm/userscripts/raw/main/dist/jasrac-minc-work-to-musicbrainz.user.js");
    expect(out).toContain("@match        https://www2.jasrac.or.jp/eJwid/main?trxID=F20101*");
    expect(out).toContain("@match        https://www.minc.or.jp/saku/detail/*");
    expect(out).toContain("@match        https://musicbrainz.org/*");
    expect(out).toContain("@match        https://beta.musicbrainz.org/*");
    for (const grant of ["GM_getValue", "GM_setValue", "GM_registerMenuCommand"]) expect(out).toContain(`@grant        ${grant}`);
    expect(out).not.toContain("@grant        none");
    expect(out).toContain(`"${version}"`);
    expect(out).not.toContain("__VERSION__");
  });
});
