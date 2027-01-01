// The built program's page in a real browser: scripts/viewer-check.mjs, which finds Playwright among npm's global packages and installs nothing. By hand it
// takes every browser and every check; here it is one of each, and none where Playwright, its Chromium or tmux is missing.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { temp, cleanUp } from "../support/help.ts";

const ROOT = join(import.meta.dir, "../.."), env = process.env as Record<string, string>;
const has = Bun.which("node") !== null && Bun.which("npm") !== null && Bun.which("tmux") !== null && Bun.spawnSync(["node", "-e",
  'const { createRequire } = require("node:module"), { execSync } = require("node:child_process"); const root = execSync("npm root -g").toString().trim(); require("node:fs").accessSync(createRequire(root + "/x.js")("playwright").chromium.executablePath());'],
{ env, stderr: "ignore" }).exitCode === 0;
test.skipIf(!has)("a browser shows a session, steers one, keeps its layout, and breaks no rule of the page's policy", async () => {
  const p = Bun.spawn(["node", "scripts/viewer-check.mjs", "bin/here/jharness", "--browsers", "chromium", "--only", "viewer,target,note,waits,ended,stop", "--out", temp()],
    { cwd: ROOT, env, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  cleanUp();
  expect(code, out + err).toBe(0);
}, 180_000);
