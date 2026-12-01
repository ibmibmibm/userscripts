import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("build", () => {
  // Build into a temporary folder, so a test run never rewrites the committed dist files.
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "userscripts-build-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes one user.js file with the header, grants, and connect", () => {
    execFileSync(process.execPath, ["build.mjs", "youtube-timed-translation", "--out", dir], { stdio: "pipe" });
    const out = readFileSync(join(dir, "youtube-timed-translation.user.js"), "utf8");
    const header = readFileSync("scripts/youtube-timed-translation/header.txt", "utf8");
    expect(out.startsWith(header.trimEnd() + "\n")).toBe(true);
    for (const grant of ["GM_xmlhttpRequest", "GM_getValue", "GM_setValue", "GM_registerMenuCommand"]) {
      expect(out).toContain(`@grant        ${grant}`);
    }
    expect(out).toContain("@connect      translate.googleapis.com");
    expect(out).not.toContain("__VERSION__");
    expect(out).not.toContain("innerHTML");
  });
});
