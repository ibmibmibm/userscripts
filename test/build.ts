import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface BuiltScript {
  /** The built user.js file. */
  out: string;
  /** The script's header.txt. */
  header: string;
  /** The @version of the header. */
  version: string;
}

/**
 * Builds one script with build.mjs into a temporary folder, so a test run never rewrites the
 * committed dist files, and returns the output with the header it came from. It uses the Node
 * binary that runs the tests.
 */
export function buildScript(name: string): BuiltScript {
  const dir = mkdtempSync(join(tmpdir(), "userscripts-build-"));
  try {
    execFileSync(process.execPath, ["build.mjs", name, "--out", dir], { stdio: "pipe" });
    const out = readFileSync(join(dir, `${name}.user.js`), "utf8");
    const header = readFileSync(join("scripts", name, "header.txt"), "utf8");
    const m = header.match(/^\/\/ @version\s+(\S+)/m);
    if (!m) throw new Error(`${name}: header.txt has no @version line`);
    return { out, header, version: m[1] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
