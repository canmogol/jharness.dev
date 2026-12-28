// Spec 247: what a program leaves that was ended because its container ran out of memory: an end that nobody takes for an answer, with the reason in the
// result, the event and what the user reads. The container's files are made up; the programs and what they hold are real.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Event } from "../../src/events/bus.ts";
import { MB, memoryLimitForTests } from "../../src/events/memorylimit.ts";
import { Executable } from "../../src/process/executables.ts";
import { killed } from "../../src/process/operationexception.ts";
import { search } from "../../src/process/search.ts";
import type { ProcessRunner } from "../../src/process/runner.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { cleanUp, file } from "../support/help.ts";
import { box, failure, LINUX, policyOf, processesWith, runner, sandbox, script, until, type Box } from "../support/sandbox.ts";
import { LIMIT, REASON, shortMemory, type ShortMemory } from "../support/shortmemory.ts";

describe.if(LINUX)("a program that is ended for want of memory", () => {
  let b: Box, events: Event[], r: ProcessRunner, m: ShortMemory;
  beforeEach(async () => {
    [b, events, m] = [box(), [], shortMemory()];
    r = runner(await sandbox(policyOf(b)), events);
  });
  afterEach(() => { memoryLimitForTests(undefined); cleanUp(); });
  const HOLDS = "/usr/bin/python3 -I -c \"x = b'x' * (30 << 20); print('holding', flush=True); import time; time.sleep(60)\"";
  const of = (type: string): Event["body"][] => events.filter(e => e.type === type).map(e => e.body);
  const holding = async (): Promise<void> => {
    await until("the program", async () => (await processesWith("x = b'x' * (30 << 20)")).length > 0);
    await Bun.sleep(200);
  };
  const gone = async (): Promise<void> => { expect(await processesWith("x = b'x' * (30 << 20)")).toEqual([]); };

  test("the largest goes at once, with all it started; the result says why, and the others go on", async () => {
    const small = r.run(script(b.ws, "sleep 1.5; echo small"), [], b.ws, 20_000), t0 = performance.now();
    const big = r.run(script(b.ws, `echo before; ${HOLDS} & ${HOLDS}`, "npm"), [], b.ws, 20_000);
    await holding();
    await Bun.sleep(300);
    const at = performance.now();
    m.runsShort();
    void until("the end", () => of("memory.stopped").length > 0).then(() => m.uses(100 * MB));
    const x = await big;
    expect(performance.now() - at).toBeLessThan(1500);
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(x).toMatchObject({ exitCode: 137, timedOut: false });
    expect(killed(x)).toBeTrue();
    expect(x.output).toStartWith("before\n");
    expect(x.output.trimEnd().split("\n").at(-1)).toStartWith(`[${REASON}`);
    expect(x.output).toMatch(/JHarness ended npm, which held \d+ MB, the most of all that it runs, before the system would end everything here\. .*\]\n$/);
    expect(x.endedFor).toStartWith(REASON);
    expect(of("memory.stopped")).toEqual([{ what: "npm", reason: x.endedFor, heldBytes: expect.any(Number), usedBytes: 900 * MB + 4096, limitBytes: LIMIT }]);
    expect(Number(of("memory.stopped")[0]!["heldBytes"])).toBeWithin(60 * MB, 120 * MB);
    await gone();
    expect(await small).toMatchObject({ exitCode: 0, output: "small\n" });
    const [npm, other] = of("process.completed");
    expect(npm).toMatchObject({ executable: "npm", exitCode: 137, reason: x.endedFor });
    expect(other).not.toHaveProperty("reason");
  }, 30_000);
  test("where standard output is read apart, the reason is with the errors", async () => {
    const p = r.runSeparate(script(b.ws, `echo out; ${HOLDS}`), [], b.ws, 20_000);
    await holding();
    m.runsShort();
    const x = await p;
    expect(x).toMatchObject({ exitCode: 137, timedOut: false });
    expect(x.stdout.toString()).toBe("out\nholding\n");
    expect(x.stderr).toStartWith(`[${REASON}`);
  }, 30_000);
  test("in the background it has ended, not been stopped, and its output says why", async () => {
    let told = "";
    const p = await r.startBackground("p1", script(b.ws, `echo out; ${HOLDS}`, "vite"), [], b.ws, { keepChars: 10_000, onExit: x => { told = x.endedFor ?? ""; } });
    await holding();
    m.runsShort();
    await p.ended;
    expect([p.exitCode, p.stopped]).toEqual([137, false]);
    expect(told).toStartWith(REASON);
    expect(p.tail(1000)).toContain(`[${told}]\n`);
    expect(of("process.completed")).toMatchObject([{ process: "p1", stopped: false, reason: told }]);
  }, 30_000);
  test("a server's error stream says it", async () => {
    const p = await r.start(script(b.ws, HOLDS, "server"), [], b.ws);
    await holding();
    m.runsShort();
    await until("its end", () => !p.alive);
    expect(await p.awaitExit(5000)).toBe(137);
    expect(p.endedFor).toStartWith(REASON);
    expect(p.stderr).toContain(REASON);
    await p.close();
    expect(of("process.completed")).toMatchObject([{ exitCode: 137, reason: p.endedFor }]);
  }, 30_000);
  test("git is asked first, and not waited for", async () => {
    const lock = join(b.ws, "lock"), git = (body: string): Executable => script(b.ws, body, "git");
    const p = r.run(git(`touch lock; trap 'rm lock; exit 143' TERM; ${HOLDS} & wait`), [], b.ws, 20_000, { askFirst: true });
    await holding();
    m.runsShort();
    expect((await p).endedFor).toStartWith(REASON);
    expect(existsSync(lock)).toBeFalse();
    m.uses(100 * MB);
    const deaf = r.run(git(`trap '' TERM; ${HOLDS}`), [], b.ws, 20_000, { askFirst: true });
    await holding();
    const t0 = performance.now();
    m.runsShort();
    expect(await deaf).toMatchObject({ exitCode: 137 });
    expect(performance.now() - t0).toBeLessThan(1500);
    await gone();
  }, 30_000);
  test("a search that was ended fails, though it had found something", async () => {
    const real = join(b.base, "rg"), ws = new Workspace(b.ws);
    file(join(b.ws, "a.txt"), "hello\n");
    file(real, `#!/bin/bash\nprintf 'a.txt\\0'\n${HOLDS}\n`);
    chmodSync(real, 0o755);
    const path = process.env["PATH"];
    process.env["PATH"] = b.base + ":" + path;
    try {
      const s = search(ws, runner(await sandbox(policyOf(b, [], { readable: [b.base] })), events), { rg: 20_000 }, new DenyList([])), found = failure(() => s.listFiles(b.ws));
      expect(s.engine).toBe("rg");
      await holding();
      m.runsShort();
      expect((await found).message).toStartWith("rg was ended: " + REASON);
    } finally { process.env["PATH"] = path; }
  }, 30_000);
  test("one that the system killed is told so", async () => {
    const p = r.run(script(b.ws, `${HOLDS}`, "npm"), [], b.ws, 20_000);
    await holding();
    m.killed(1);
    for (const pid of await processesWith("x = b'x' * (30 << 20)")) try { process.kill(pid, "SIGKILL"); } catch { /* one of those around it took it along */ }
    const x = await p;
    expect(x).toMatchObject({ exitCode: 137 });
    expect(x.output).toContain("and all of it was used up, so the system ended npm.");
    expect(of("memory.stopped")).toEqual([]);
    // One that fails by itself afterwards has its own reasons.
    expect((await r.run(script(b.ws, "exit 3"), [], b.ws, 20_000)).endedFor).toBeUndefined();
  }, 30_000);
  test("without a limit nothing is ended", async () => {
    memoryLimitForTests(null);
    m.runsShort();
    const x = await r.run(script(b.ws, "sleep 0.5; echo done"), [], b.ws, 20_000);
    expect(x).toMatchObject({ exitCode: 0, output: "done\n" });
    expect(x).not.toHaveProperty("endedFor");
  }, 30_000);
});
