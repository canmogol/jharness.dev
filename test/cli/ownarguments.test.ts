// Spec 247: in a container another JHarness's builds see command lines, so the program empties its own first thing, before it asks what the sandbox can do.
import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { inFirstNamespace } from "../../src/events/pidnamespace.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { LINUX } from "../support/sandbox.ts";

afterEach(cleanUp);
const PROMPT = "MADE-UP-PROMPT-OF-ANOTHER-247";
/** What /proc shows of the program's arguments when it first asks its model server for something, which is before it looks at the sandbox. */
async function shown(...inside: string[]): Promise<string> {
  const t = temp(), home = dir(t, "home"), ws = dir(t, "ws"), asked = Promise.withResolvers<string | null>();
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => { asked.resolve(null); return new Promise<Response>(() => {}); } });
  file(home + "/.jharness/settings.json", JSON.stringify({ model: "m", models: { m: { provider: "anthropic", baseUrl: `http://127.0.0.1:${server.port}`, model: "q", apiKeyEnv: "PATH" } } }));
  const p = Bun.spawn([...inside, process.execPath, import.meta.dir + "/../../src/cli/main.ts", "--home", home, "--cwd", ws, "-p", PROMPT],
    { env: { PATH: process.env["PATH"] }, stdio: ["ignore", "ignore", "pipe"] });
  void new Response(p.stderr).text().then(said => asked.resolve(said));
  try {
    expect(await asked.promise, "it ended before it asked").toBeNull();
    const at = readdirSync("/proc").filter(n => /^\d+$/.test(n)).map(Number)
      .find(n => { try { return readFileSync(`/proc/${n}/cmdline`, "latin1").startsWith(process.execPath + "\0") && below(n, p.pid); } catch { return false; } });
    return readFileSync(`/proc/${at}/cmdline`, "latin1");
  } finally { p.kill("SIGKILL"); await p.exited; await server.stop(true); }
}
function below(pid: number, top: number): boolean {
  for (let n = pid; n > 0; n = Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${n}/status`, "utf8"))![1])) if (n === top) return true;
  return false;
}

test.if(LINUX)("in a process namespace of its own the program's arguments are gone before its session", async () => {
  expect(await shown("/usr/bin/bwrap", "--unshare-pid", "--die-with-parent", "--dev-bind", "/", "/")).toMatch(new RegExp(`^${process.execPath}\\0+$`));
}, 40_000);
test.if(LINUX && inFirstNamespace())("on a computer they stay as they are", async () => {
  expect(await shown()).toContain(PROMPT);
}, 40_000);
