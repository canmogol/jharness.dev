import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readlinkSync, rmdirSync, unlinkSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { Executable } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { Child, descendants, FULL_OUTPUT_CHARS, stillRuns, type ProcessResult, type ProcessRunner } from "../../src/process/runner.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { box, failure, LINUX, policyOf, processesWith, runner, sandbox, until, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

let b: Box, s: ChildSandbox, events: Event[], r: ProcessRunner;
beforeEach(async () => {
  b = box();
  events = [];
  s = await sandbox(policyOf(b));
  r = runner(s, events, 10_000);
});
const fixture = (body: string): Executable => {
  const f = file(`${b.ws}/fixture-${crypto.randomUUID()}`, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o700);
  return new Executable("fixture", f);
};
const types = (): string[] => events.map(e => e.type);
/** Runs and checks the run took less than `max` ms. */
async function run(exe: Executable, timeout: number, max: number, by = r): Promise<ProcessResult> {
  const t0 = performance.now(), x = await by.run(exe, [], b.ws, timeout);
  expect(performance.now() - t0).toBeLessThan(max);
  expect(types()).toEqual(["process.started", "process.completed"]);
  return x;
}

// Spec 163: children that fail the way real tools do. Each run ends in bounded time with process.completed, leaves nothing running, and
// keeps the output limits.
describe("ProcessChaosTest", () => {
  test("aChildKilledMidRunReportsTheSignal", async () => {
    expect(await run(fixture("echo before; kill -9 $$; echo after"), 10_000, 8000)).toMatchObject({ exitCode: 137, timedOut: false, output: "before\n" });
    expect(events.at(-1)!.body["exitCode"]).toBe(137);
  });

  // They run at once, so the wait past the moment a survivor would write its file is paid once. Each child marks that it started, so the
  // kill found it running.
  test("theTimeoutKillsEveryShapeOfTree", async () => {
    const shapes = { tree: "(touch STARTED; sleep 2; touch LATE) & wait", grandchild: "(sh -c 'touch STARTED; sleep 2; touch LATE') & wait",
      detached: "(touch STARTED; sleep 2; touch LATE) & sleep 30", "own-session": "/usr/bin/python3 -I -c 'import os; os.setsid(); os.system(\"touch STARTED; sleep 2; touch LATE\")' & sleep 30",
      "ignores-term": "trap '' TERM INT HUP; touch STARTED; echo ready; sleep 2; touch LATE" };
    const t0 = performance.now(), at = (shape: string, what: string): string => `${b.ws}/${shape}.${what}`;
    const runs = await Promise.all(Object.entries(shapes).map(([k, body]) =>
      r.run(fixture(body.replaceAll("STARTED", at(k, "started")).replaceAll("LATE", at(k, "late"))), [], b.ws, 1000)));
    expect(runs.map(x => [x.timedOut, x.exitCode])).toEqual(runs.map(() => [true, -1]));
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(runs.at(-1)!.output).toBe("ready\n");
    await Bun.sleep(Math.max(0, 3500 - (performance.now() - t0)));
    for (const k of Object.keys(shapes)) expect([existsSync(at(k, "started")), existsSync(at(k, "late"))], k).toEqual([true, false]);
    expect(events.filter(e => e.type === "process.completed" && e.body["timedOut"]).length).toBe(runs.length);
  });

  test("hugeOutputKeepsItsLimits", async () => {
    // 64 MiB with no newline, then a tail the agent should see.
    const x = await run(fixture("head -c 67108864 /dev/zero | tr '\\0' x; echo; echo the-end"), 60_000, 60_000, runner(s, events, 2000));
    expect([x.exitCode, x.output.length, x.truncated, x.full.length, x.fullTruncated]).toEqual([0, 2000, true, FULL_OUTPUT_CHARS, true]);
    expect(x.output).toEndWith("x\nthe-end\n");
    expect((events.at(-1)!.body["output"] as string).length).toBe(FULL_OUTPUT_CHARS);
  });

  test("hugeOutputUntilTheTimeoutIsCutAndKilled", async () => {
    const x = await run(fixture("while :; do echo spam; done"), 2000, 10_000, runner(s, events, 1000));
    expect([x.timedOut, x.output.length]).toEqual([true, 1000]);
    expect(x.output).toContain("spam\nspam\n");
  });

  // Linux only: bubblewrap's PID namespace ends every process in it when the child ends. macOS's sandbox-exec has none, so a grandchild
  // left in the background there outlives its run (spec 163, open item).
  test.if(LINUX)("aBackgroundGrandchildDoesNotOutliveARunThatEnded", async () => {
    const marker = b.ws + "/orphan";
    expect(await run(fixture(`(sleep 1; touch ${marker}) > /dev/null 2>&1 & echo parent-done`), 10_000, 8000)).toMatchObject({ exitCode: 0, output: "parent-done\n" });
    await Bun.sleep(1500);
    expect(existsSync(marker)).toBeFalse();
  });

  test.if(LINUX)("aGrandchildHoldingTheOutputDoesNotHoldTheRun", async () => {
    const marker = b.ws + "/holder";
    expect(await run(fixture(`(sleep 2; touch ${marker}) & echo parent-done`), 10_000, 1500)).toMatchObject({ exitCode: 0, output: "parent-done\n" });
    await Bun.sleep(2500);
    expect(existsSync(marker)).toBeFalse();
  });

  // On every OS.
  test("aGrandchildHoldingTheOutputHoldsTheRunAtMostFiveSeconds", async () => {
    expect(await run(fixture("sleep 30 & echo parent-done"), 20_000, 10_000)).toMatchObject({ exitCode: 0, output: "parent-done\n" });
  });

  test("aMissingExecutableFailsInsideTheSandboxWithAMessage", async () => {
    const x = await run(new Executable("fixture", b.ws + "/no-such-tool"), 10_000, 8000);
    expect(x.exitCode).not.toBe(0);
    expect(x.output).toContain("no-such-tool");
  });

  test("anExecutableDeletedAfterItWasResolvedIsRefused", async () => {
    const exe = fixture("echo hi");
    unlinkSync(exe.path);
    expect(await failure(() => r.run(exe, [], b.ws, 5000))).toBeInstanceOf(OperationException);
    expect(types()).toEqual(["process.refused"]);
  });

  test("aWorkingFolderDeletedUnderTheAgentEndsTheRunWithAnEvent", async () => {
    const gone = dir(b.ws, "gone"), exe = fixture("echo hi");
    rmdirSync(gone);
    const e = await failure(() => r.run(exe, [], gone, 5000));
    expect(e.message).toStartWith("cannot start fixture: ");
    expect(e.message).toContain("No such file or directory");
    expect(types()).toEqual(["process.started", "process.completed"]); // every start has its end
    expect(events.at(-1)!.body).toMatchObject({ exitCode: -1, error: e.message });
  });

  test("aLiveChildKilledFromOutsideIsSeenAndClosedOnce", async () => {
    const live = await r.start(fixture("echo up; kill -9 $$"), [], b.ws);
    expect(await live.awaitExit(10_000)).toBe(137);
    expect(live.alive).toBeFalse();
    expect(await new Response(live.stdout).text()).toBe("up\n"); // and it ends
    await Promise.all([live.close(), live.close()]);
    await live.close();
    expect(types()).toEqual(["process.started", "process.completed"]);
    expect(events.at(-1)!.body["exitCode"]).toBe(137);
  });

  test("aLiveChildThatIgnoresSigtermIsKilledOnClose", async () => {
    const marker = b.ws + "/live-survived", live = await r.start(fixture(`trap '' TERM INT HUP; sleep 1; touch ${marker}`), [], b.ws), t0 = performance.now();
    await live.close();
    expect(performance.now() - t0).toBeLessThan(6000);
    expect(live.alive).toBeFalse();
    await Bun.sleep(1500);
    expect(existsSync(marker)).toBeFalse();
  });

  // Bubblewrap clones its sandbox child shortly after it starts, and that child sets no parent-death signal until its setup is done. A
  // kill whose snapshot missed the fresh child, landing during that setup, left it running the program to its end. Here the window is
  // wide every time: bubblewrap reads its arguments from stdin (--args 0), so it clones only once they arrive, 200 ms in; 1,000 extra
  // mounts make the child's setup slow; and the kill sends its signals as soon as the child exists. Without waiting for the child before
  // the snapshot, every run's snapshot misses it.
  test.if(LINUX)("aKillWhileBubblewrapIsStillStartingStopsTheSandboxedProgram", async () => {
    const markers = Array.from({ length: 5 }, (_, i) => `${b.ws}/killed-early-${i}`);
    for (const m of markers) {
      const argv = s.wrap([fixture(`trap '' TERM INT HUP; sleep 1; touch ${m}`).launchPath], b.ws), split = argv.indexOf("--");
      const p = new Child([argv[0]!, "--args", "0", ...argv.slice(split)], { cwd: b.ws, env: {}, pipeStdin: true, merge: true });
      const slow = Array.from({ length: 1000 }, (_, i) => ["--tmpfs", `/tmp/slow-${i}`]).flat();
      const fed = Bun.sleep(200).then(() => p.stdin!.write([...argv.slice(1, split), ...slow].map(a => a + "\0").join(""))).then(() => p.stdin!.end()).catch(() => {});
      const late = performance.now() + 3000; // this waits without giving others a turn
      await p.killTree(true, () => { while (descendants(p.pid).length === 0 && performance.now() < late); });
      await fed;
      expect(p.alive).toBeFalse();
    }
    await Bun.sleep(1500);
    expect(markers.filter(existsSync)).toEqual([]);
  });
});

describe("the port's own", () => {
  test("a background process runs on, keeps its latest output, and stops with its tree", async () => {
    const marker = b.ws + "/late", ends: (number | null)[] = [];
    const p = await r.startBackground("p1", fixture(`i=0; while [ $i -lt 3000 ]; do echo line $i; i=$((i+1)); done; (sleep 1; touch ${marker}) & wait`), [], b.ws,
      { keepChars: 10_000, onExit: x => ends.push(x.exitCode) });
    await until("its last line", () => p.tail(20).endsWith("line 2999\n"));
    expect([p.alive, p.exitCode, p.serves]).toEqual([true, null, 0]);
    expect(p.first).toBeGreaterThan(0); // only the latest are kept
    expect(p.total - p.first).toBeWithin(10_000, 15_001);
    expect(p.read(0, 5)).toBe(p.read(p.first, 5));
    expect(p.read(p.total - 5, 100)).toBe("2999\n");
    expect(p.read(p.total + 5, 100)).toBe("");
    await p.stop();
    await p.stop();
    expect([p.alive, p.exitCode, p.stopped, ends]).toEqual([false, -1, true, [-1]]);
    expect(events.at(-1)).toMatchObject({ type: "process.completed", body: { process: "p1", exitCode: -1, stopped: true, timedOut: false } });
    await Bun.sleep(1200);
    expect(existsSync(marker)).toBeFalse();
  });

  test("the session's end stops everything and starts nothing more", async () => {
    const marker = (n: string): string => `${b.ws}/${n}.late`, body = (n: string): Executable => fixture(`touch ${b.ws}/${n}.up; sleep 1; touch ${marker(n)}`);
    const run = r.run(body("run"), [], b.ws, 30_000), live = await r.start(body("live"), [], b.ws), bg = await r.startBackground("p1", body("bg"), [], b.ws, { keepChars: 100 });
    await until("all three", () => ["run", "live", "bg"].every(n => existsSync(`${b.ws}/${n}.up`)));
    await r.end();
    expect((await run).exitCode).toBe(137);
    await bg.ended;
    expect([live.alive, bg.alive]).toEqual([false, false]);
    await live.close();
    expect((await failure(() => r.run(fixture("true"), [], b.ws, 5000))).message).toBe("cannot start fixture: the session is ending");
    await Bun.sleep(1200);
    expect(["run", "live", "bg"].map(marker).filter(existsSync)).toEqual([]);
  });

  // bubblewrap dies with its parent, and its processes with it. macOS has nothing like that (as in 0.0.4).
  test.if(LINUX)("a run ends when the host itself is killed", async () => {
    const src = import.meta.dir + "/../../src/", exe = fixture(`touch ${b.ws}/up; exec sleep 600`), program = file(b.tmp + "/host.ts", `
      import { ChildSandbox } from "${src}process/childsandbox.ts";
      import { Executable } from "${src}process/executables.ts";
      import { ProcessRunner } from "${src}process/runner.ts";
      import { sessionPolicy } from "${src}process/policy.ts";
      import { EventBus } from "${src}events/bus.ts";
      const s = await ChildSandbox.detect(sessionPolicy("${b.ws}", "${b.childTmp}", "${b.home}"));
      await new ProcessRunner(new EventBus("x"), () => ({ agent: "main", turn: 1 }), 100, s).run(new Executable("x", "${exe.path}"), [], "${b.ws}", 600_000);`);
    const h = Bun.spawn([process.execPath, "--no-env-file", program], { cwd: "/", env: {}, stdio: ["ignore", "inherit", "inherit"] });
    await until("the run", () => existsSync(b.ws + "/up"));
    expect((await processesWith(b.ws)).length).toBeGreaterThan(1); // the host's bubblewrap names the workspace
    h.kill("SIGKILL");
    await h.exited;
    await until("their end", async () => (await processesWith(b.ws)).length === 0, 5000);
  });

  test.if(LINUX)("a live process closed with output nobody read keeps nothing open", async () => {
    const pipes = (): string[] => readdirSync("/proc/self/fd").flatMap(fd => { try { return readlinkSync("/proc/self/fd/" + fd); } catch { return []; } }).filter(l => l.startsWith("pipe:"));
    const before = new Set(pipes());
    // Bun reads through a copy of the descriptor, which it closes a moment later.
    const gone = (what: string): Promise<void> => until("no pipe after " + what, () => pipes().every(p => before.has(p)), 1500);
    for (const body of ["head -c 300000 /dev/zero; sleep 9", "echo x; exit 3", "exec yes"]) {
      const l = await r.start(fixture(body), [], b.ws);
      await Bun.sleep(150);
      await l.close();
      await gone(body);
      await new Response(l.stdout).arrayBuffer(); // it ends
    }
    const reader = await r.start(fixture("exec cat"), [], b.ws), pending = reader.stdout.getReader().read();
    await reader.close();
    expect((await pending).done).toBeTrue();
    await gone("a pending read");
  });

  test("a kill spares a process that got the number of one that ended", async () => {
    const p = new Child(["/bin/bash", "-c", "sleep 30 & sleep 30"], { cwd: "/", env: {}, merge: true });
    await until("its children", () => descendants(p.pid).length > 0);
    const [first] = descendants(p.pid);
    expect(stillRuns(first!)).toBeTrue();
    // One look earlier, the number was another's.
    expect(stillRuns({ ...first!, start: first!.start + "0" })).toBeFalse();
    await p.killTree(false);
    await until("their end", () => !stillRuns(first!));
  });

  // The same child again and again, some timed out, some cancelled by a kill: no descriptor, process or file of theirs is left.
  test.if(LINUX)("nothing is left behind", async () => {
    await r.run(fixture("true"), [], b.ws, 5000);
    /** By what they lead to: Bun keeps a few of its own for later. */
    const open = (): string[] => readdirSync("/proc/self/fd").flatMap(fd => { try { return readlinkSync("/proc/self/fd/" + fd); } catch { return []; } }).filter(l => /^pipe:|^\/(tmp|home|dev\/null)/.test(l));
    const before = new Set(open()), files = readdirSync(b.tmp);
    await Promise.all(Array.from({ length: 20 }, (_, i) => r.run(fixture(i % 2 ? "echo x" : "sleep 30"), [], b.ws, 300)));
    const l = await r.start(fixture("cat"), [], b.ws);
    await l.stdin.write("x");
    await l.close();
    await l.stdout.cancel();
    // Bun closes a cancelled stream's pipe a moment later.
    await until("the pipes to be closed", () => open().every(l => before.has(l)));
    expect(readdirSync(b.tmp)).toEqual(files);
    expect(await processesWith(b.ws)).toEqual([]);
  });
});
