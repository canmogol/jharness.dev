// Spec 253: a deny-listed link that leads to the workspace, to a folder above it or to the system's programs hides nothing, so processes start.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { deniedInWorkspace } from "../../src/process/hiding.ts";
import { sessionPolicy, type Policy } from "../../src/process/policy.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { MAC, output, outsideTmp, sandbox } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

let base: string, home: string, ws: string;
beforeEach(() => {
  // As a real project lies: not under /tmp, where a Linux child has a folder of its own and nothing above needs hiding.
  base = outsideTmp();
  home = dir(base, "home");
  ws = dir(home, "src/ws");
  file(join(ws, "plain.txt"), "PLAIN\n");
  file(join(ws, ".env"), "SECRET\n");
  file(join(ws, "vault/a.txt"), "SECRET\n");
});
const policy = (workspace = ws): Policy => sessionPolicy(workspace, dir(base, "t"), home, ["vault"]);
const seen = async (): Promise<string> => output(await sandbox(policy()), "cat plain.txt .env vault/a.txt 2>/dev/null; echo end");
/** Runs `body` with a link there for its time. */
async function linked(path: string, to: string, body: () => unknown): Promise<void> {
  symlinkSync(to, path);
  try { await body(); } finally { unlinkSync(path); }
}

test("processes start, and hidden files stay hidden", async () => {
  // What the loader needs, too: Debian and Ubuntu keep it in a folder named after the machine.
  const libraries = MAC ? ["/System", "/System/Library", "/System/Volumes/Data"] : ["/lib", ...readdirSync("/usr/lib").filter(n => n.endsWith("-linux-gnu")).map(n => "/usr/lib/" + n)];
  for (const to of [".", "..", "../..", ws, home, base, "/", "/usr", "/bin", "/usr/bin", "/usr/lib", ...libraries])
    for (const at of ["a.pem", "vault/a.pem"])
      await linked(join(ws, at), at.startsWith("vault") && to.startsWith(".") ? "../" + to : to, async () => expect(await seen(), `${at} to ${to}`).toBe("PLAIN\nend\n"));
});
test("a chain of links counts by where it ends", async () => {
  symlinkSync("..", join(ws, "up"));
  await linked(join(ws, "a.pem"), "up", async () => expect(await seen()).toBe("PLAIN\nend\n"));
  await linked(join(ws, "a.pem"), "up/ws/plain.txt", async () => expect(await seen()).toBe("end\n"));
});
test("other links hide what they lead to", async () => {
  await linked(join(ws, "a.pem"), "plain.txt", async () => expect(await seen()).toBe("end\n"));
  const beside = dir(home, "src/ws2"), others = [beside, "/etc", ...["/opt", "/usr/local"].filter(d => existsSync(d))];
  others.forEach((to, i) => symlinkSync(to, join(ws, `b${i}.pem`)));
  expect([...deniedInWorkspace(policy()).hide].sort()).toEqual([join(ws, ".env"), join(ws, "vault"), ...others.map(o => realpathSync(o))].sort());
});
test("with the home or a folder above it as the workspace only links to that folder or above it are left out", async () => {
  for (const workspace of [home, base]) {
    for (const to of [workspace, dirname(workspace), "/"])
      await linked(join(workspace, "a.pem"), to, () => expect([...deniedInWorkspace(policy(workspace)).hide].sort(), `${workspace}: ${to}`).toEqual([join(ws, ".env"), join(ws, "vault")]));
    await linked(join(workspace, "a.pem"), dirname(ws), () => expect(deniedInWorkspace(policy(workspace)).hide).toContain(dirname(ws)));
  }
});
