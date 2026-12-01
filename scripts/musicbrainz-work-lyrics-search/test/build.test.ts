import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function versionFromHeader(header: string): string {
  const m = header.match(/^\/\/ @version\s+(\S+)/m);
  if (!m) throw new Error("header.txt has no @version line");
  return m[1];
}

describe("build", () => {
  // Build into a temporary folder, so a test run never rewrites the committed dist files.
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "userscripts-build-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes one user.js file with the header, grants, and connects", () => {
    execFileSync(process.execPath, ["build.mjs", "musicbrainz-work-lyrics-search", "--out", dir], { stdio: "pipe" });
    const out = readFileSync(join(dir, "musicbrainz-work-lyrics-search.user.js"), "utf8");
    const header = readFileSync("scripts/musicbrainz-work-lyrics-search/header.txt", "utf8");
    const version = versionFromHeader(header);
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
