// What a jharness that is gone leaves running. No moment has to be hit by chance here: a bubblewrap that never asks for its death signal is for all its life what
// every other one is in its first milliseconds, and bubblewrap itself can be held in the moment after which its first process waits for ever.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { descendants, stillRuns, type Running } from "../../src/process/runner.ts";
import { Cli } from "../cli/help.ts";
import { js } from "../agent/opened.ts";
import { cleanUp, file, MAC, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { TrustStore } from "../../src/security/truststore.ts";

afterEach(cleanUp);
const SRC = join(import.meta.dir, "../../src"), PROGRAM = join(import.meta.dir, "../../bin/here/jharness"), from = (p: string): string => JSON.stringify(join(SRC, p));
/** A program that does `body`, with the guard or without. */
async function host(guarded: boolean, body: string): Promise<string> {
  const f = file(join(temp(), "host.ts"), `import * as Kin from ${from("events/kin.ts")}; import { guard } from ${from("process/guard.ts")}; import { Child } from ${from("process/runner.ts")};
    ${guarded ? `Kin.guardWith(() => guard([process.execPath, "--no-env-file", "--config=/dev/null", ${from("process/guard.ts")}]));` : ""}\n${body}`);
  const p = Bun.spawn([process.execPath, f], { env: {}, stdio: ["ignore", "pipe", "inherit"] }), said = await new Response(p.stdout).text();
  await p.exited;
  return said.trim();
}
/** The processes whose arguments end so, with their parents. */
const running = (last: string): (Running & { parent: number })[] => MAC
  ? Bun.spawnSync(["/bin/ps", "-ax", "-o", "pid=,ppid=,args="]).stdout.toString().split("\n").filter(l => l.endsWith(" " + last)).map(l => l.trim().split(/\s+/)).map(([pid, parent]) => ({ pid: Number(pid), parent: Number(parent), start: "" }))
  : readdirSync("/proc").filter(n => /^\d+$/.test(n)).flatMap(n => {
    try { return readFileSync(`/proc/${n}/cmdline`, "latin1").endsWith(`\0${last}\0`) ? [{ pid: Number(n), parent: Number(/PPid:\s+(\d+)/.exec(readFileSync(`/proc/${n}/status`, "utf8"))![1]), start: "" }] : []; }
    catch { return []; }
  });
const end = (last: string): void => { for (const { pid } of running(last)) try { process.kill(pid, "SIGKILL"); } catch { /* it has ended */ } };
/** Seconds that no other sleep on this machine has. */
const seconds = (): string => `47.${process.pid}${Math.floor(Math.random() * 1e6)}`;

describe("a jharness that is killed", () => {
  const start = (n: string, dies: string): string => {
    const argv = MAC ? ["/bin/sleep", n] : ["/usr/bin/bwrap", "--unshare-all", "--ro-bind", "/", "/", "--", "/usr/bin/sleep", n];
    return `new Child(${JSON.stringify(argv)}, { cwd: "/", env: {}, merge: true }); ${dies}`;
  };
  for (const [how, dies] of [["by SIGKILL", 'process.kill(process.pid, "SIGKILL"); await Bun.sleep(9000);'], ["by its own exit", "process.exit(3);"]] as const)
    test(`${how} before the death signal is set leaves nothing`, async () => {
      const alone = seconds(), guarded = seconds();
      try {
        await host(false, start(alone, dies));
        await Bun.sleep(1000);
        expect(running(alone).length, "without a guard it goes on, so this test can fail").toBeGreaterThan(0);
        await host(true, start(guarded, dies));
        await until("the end of what it started", () => running(guarded).length === 0, 8000);
        // Nor does it come a little later.
        await Bun.sleep(500);
        expect(running(guarded)).toEqual([]);
      } finally { end(alone); end(guarded); }
    }, 30_000);
  test.skipIf(MAC)("while bubblewrap lets its first process wait leaves nothing", async () => {
    // Held right after the death signal is set and before the word that the other waits for. It has the pipe's other end itself: that of a program that dies is
    // closed a moment before the signal goes out, and bubblewrap would sometimes go on.
    const held = (n: string): string => `import { closeSync, openSync, readSync } from "node:fs"; import { pipe } from ${from("events/libc.ts")};
      const [hold, word] = pipe(), [info, tell] = pipe(), b = Buffer.alloc(500);
      Kin.starting();
      const p = Bun.spawn(["/usr/bin/bwrap", ...Kin.marked, "--unshare-all", "--unshare-user", "--die-with-parent", "--info-fd", "3", "--userns-block-fd", "4", "--ro-bind", "/", "/", "--", "/usr/bin/sleep", "${n}"], { stdio: ["ignore", "ignore", "ignore", tell, hold, word] });
      Kin.started(p.pid, p.exited, () => false);
      closeSync(tell);
      let said = ""; for (let r = readSync(info, b); r > 0 && !said.includes("}"); r = readSync(info, b)) said += b.toString("utf8", 0, r); console.log(said);
      await Bun.sleep(100); process.kill(process.pid, "SIGKILL"); await Bun.sleep(9000);`;
    const alone = seconds(), guarded = seconds();
    try {
      const child = Number(/"child-pid": (\d+)/.exec(await host(false, held(alone)))![1]);
      await until("the end of the one that is held", () => running(alone).length === 1);
      expect(running(alone)[0], "its first process waits for ever").toMatchObject({ pid: child });
      process.kill(child, "SIGTERM");
      await Bun.sleep(300);
      expect(running(alone), "whatever SIGTERM says").toHaveLength(1);
      expect(await host(true, held(guarded))).toContain("child-pid");
      await until("its end", () => running(guarded).length === 0, 8000);
    } finally { end(alone); end(guarded); }
  }, 30_000);
  // As Ctrl-C does before the terminal is ours: it goes to bubblewrap too, wherever that is in its start. Then all that this program started has ended.
  test.skipIf(MAC)("or ends by itself after a signal ended bubblewrap in the middle of its start, leaves nothing", async () => {
    const cut = (n: string, signal: string): string => `import { closeSync, openSync, readSync } from "node:fs"; import { pipe } from ${from("events/libc.ts")};
      const [hold, word] = pipe(), [info, tell] = pipe(), b = Buffer.alloc(500);
      const c = new Child(["/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--die-with-parent", "--info-fd", "3", "--userns-block-fd", "4", "--ro-bind", "/", "/", "--", "/usr/bin/sleep", "${n}"],
        { cwd: "/", env: {}, merge: true, descriptors: [tell, hold, word] });
      closeSync(tell);
      let said = ""; for (let r = readSync(info, b); r > 0 && !said.includes("}"); r = readSync(info, b)) said += b.toString("utf8", 0, r);
      await Bun.sleep(100); process.kill(c.pid, "${signal}"); await c.ended; console.log(c.exitCode); process.exit(0);`;
    const alone = seconds(), guarded = seconds(), killed = seconds();
    try {
      expect(await host(false, cut(alone, "SIGINT"))).toBe("130");
      await Bun.sleep(300);
      expect(running(alone).length, "without a guard its first process waits for ever").toBe(1);
      // The kernel's for want of memory is a SIGKILL too, and not one of ours, which would take the first process along.
      expect(await Promise.all([host(true, cut(guarded, "SIGINT")), host(true, cut(killed, "SIGKILL"))])).toEqual(["130", "137"]);
      await until("their end", () => running(guarded).length + running(killed).length === 0, 8000);
    } finally { [alone, guarded, killed].forEach(end); }
  }, 30_000);
  test("with a session and tools takes all of it along, and its guard goes too", async () => {
    const c = new Cli(), n = seconds();
    await TrustStore.load(c.home).record(c.ws, true);
    c.settings({ permissions: { mode: "auto" } });
    file(join(c.home, ".jharness/tools/nap.json"), JSON.stringify({ description: "naps", executable: "sleep", proxy: "none", operations: { x: { args: [n] } } }));
    const p = Bun.spawn([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay(js("api.tool('nap', {op: 'x', background: true}); while (true) {}")), "-p", "x"],
      { stdio: ["ignore", "ignore", "ignore"], env: { PATH: process.env["PATH"]! } });
    let all: Running[] = [];
    try {
      await until("its tool", () => running(n).length > 0);
      await Bun.sleep(300);
      all = descendants(p.pid);
      if (!MAC) {
        const args = all.flatMap(({ pid }) => { try { return [readFileSync(`/proc/${pid}/cmdline`, "latin1").split("\0")]; } catch { return []; } }), wraps = args.filter(a => a[0]?.endsWith("bwrap"));
        expect(wraps.length, "the engines' and the tool's").toBeGreaterThan(3);
        for (const a of wraps) expect(a.slice(1, 3), a.join(" ").slice(0, 200)).toEqual(["--unsetenv", expect.stringMatching(/^JHARNESS_RUN_[0-9a-f]{32}$/)]);
        expect(new Set(wraps.map(a => a[2])).size, "one mark for a run").toBe(1);
      }
      // What asks a jharness by its name to end doesn't take the guard away before it.
      for (const { pid } of all) if (Bun.spawnSync(["/bin/ps", "-o", "args=", "-p", String(pid)]).stdout.toString().includes("__guard")) process.kill(pid, "SIGTERM");
    } finally { p.kill("SIGKILL"); await p.exited; }
    try { await until("the end of all", () => running(n).length === 0 && !all.some(stillRuns), 10_000); }
    finally { end(n); }
  }, 30_000);
  test("and one that ends by itself leaves no guard behind", async () => {
    const c = new Cli(), p = Bun.spawn([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay(js("1"), "Done."), "-p", "x"], { stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env["PATH"]! } });
    const seen = new Map<number, Running>();
    while (p.exitCode === null) { for (const d of descendants(p.pid)) seen.set(d.pid, d); await Bun.sleep(5); }
    expect(p.exitCode).toBe(0);
    expect(seen.size).toBeGreaterThan(0);
    await until("their end", () => ![...seen.values()].some(stillRuns), 5000);
  });
});
