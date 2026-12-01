import { buildScript } from "../../../lib/test/build-helper";

describe("build", () => {
  it("writes one user.js file with the header, grants, and connect", () => {
    const { out, header } = buildScript("youtube-timed-translation");
    expect(out.startsWith(header.trimEnd() + "\n")).toBe(true);
    for (const grant of ["GM_xmlhttpRequest", "GM_getValue", "GM_setValue", "GM_registerMenuCommand"]) {
      expect(out).toContain(`@grant        ${grant}`);
    }
    expect(out).toContain("@connect      translate.googleapis.com");
    expect(out).not.toContain("__VERSION__");
    expect(out).not.toContain("innerHTML");
  });
});
