import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import * as Kin from "../../src/events/kin.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import type { Executable } from "../../src/process/executables.ts";
import { askThenKill, Child, descendants, listed, listedForTests, StillRunning, stillRuns, Stop, StoppedRunning, type Listed, type ProcessResult, type ProcessRunner,
  type RunOptions } from "../../src/process/runner.ts";
import { boxOf, outOfTimeAt } from "../support/git.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { failure, LINUX, processesWith, runner, script, until as waited } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

afterEach(() => { listedForTests(null); cleanUp(); });
setDefaultTimeout(120_000);

// Spec 232: a git that is stopped is asked to end first, so that it cleans up, and is killed when it doesn't. The stand-in git here holds a "lock" file as git
// holds its index lock. Files say how far it has got; nothing depends on timing.
let tmp: string, events: Event[], r: ProcessRunner;
beforeEach(async () => {
  tmp = temp();
  r = runner(await boxOf(tmp), events = []);
  r.waiting = outOfTimeAt(at("reached"), () => true);
});
const at = (name: string): string => `${tmp}/${name}`, there = (name: string): boolean => existsSync(at(name));
const program = (name: string, body: string): Executable => script(tmp, `cd '${tmp}'\n${body}`, name);
/** Removes its lock when it is asked to end, as git does. */
const CLEANS = "trap 'rm lock; : > cleaned; exit 143' TERM; : > lock; : > reached; sleep 60 & wait";
/** Goes on for as long as it lives, and shows it. */
const beating = (traps: string): string => `(${traps}while :; do echo x >> beats; sleep 0.05; done) & while [ ! -s beats ]; do sleep 0.05; done; `;
async function noBeat(): Promise<void> {
  const beats = statSync(at("beats")).size;
  await Bun.sleep(500); // enough for more beats if anything were left
  expect(statSync(at("beats")).size, "a child outlived git").toBe(beats);
}
/** With no sandbox around it, as on macOS, where the started process becomes git. */
const alone = (exe: Executable): Child => new Child([exe.path], { cwd: "/", env: { PATH: "/usr/bin:/bin" }, merge: true, ownGroup: true });
const bare = (body: string): Child => alone(program("git", body));
const run = (exe: Executable, o: RunOptions = { askFirst: true }): Promise<ProcessResult> => r.run(exe, [], tmp, 60_000, o);

describe("GitEndingTest", () => {
  test("aGitOutOfTimeIsAskedFirst", async () => {
    expect(await run(program("git", CLEANS))).toMatchObject({ timedOut: true, exitCode: -1 });
    expect([there("cleaned"), there("lock")]).toEqual([true, false]);
    expect(events.at(-1)!.body["timedOut"]).toBeTrue();
  });

  // What it still prints on its way out is kept.
  test("whatItSaysWhileEndingIsKept", async () => {
    const says = "trap 'echo ending; exit 143' TERM; echo begun; : > reached; sleep 60 & wait";
    expect((await run(program("git", says))).output).toBe("begun\nending\n");
  });

  test("soIsOneWhoseOutputIsReadApart", async () => {
    for (const each of [undefined, () => {}]) {
      for (const f of ["cleaned", "reached"]) rmSync(at(f), { force: true });
      expect((await r.runSeparate(program("git", CLEANS), [], tmp, 60_000, { askFirst: true }, each)).timedOut).toBeTrue();
      expect([there("cleaned"), there("lock")], `streamed ${each !== undefined}`).toEqual([true, false]);
    }
  });

  // Nor does the end of the session cut it short, which comes right after the last Esc.
  test("aGitTheUserStopsMayCleanUp", async () => {
    const exe = program("git", "trap ': > asked; while [ ! -e again ]; do sleep 0.05; done; rm lock; : > cleaned; exit 143' TERM;"
      + " : > lock; : > reached; sleep 60 & wait");
    r.waiting = ended => ended.then(() => true);
    const stop = new AbortController(), thrown = Cancel.by(stop.signal, () => failure(() => run(exe)));
    await until("the program", () => there("reached"));
    stop.abort();
    await until("the question", () => there("asked"));
    const ends = r.end();
    file(at("again"));
    expect(await thrown).toBeInstanceOf(Interrupted);
    expect([there("cleaned"), there("lock")]).toEqual([true, false]);
    expect(events.at(-1)!.body["cancelled"]).toBeTrue();
    await ends;
  });

  test("aGitThatDoesntEndIsKilledWithAllItStarted", async () => {
    const t0 = performance.now(), x = await run(program("git", `trap '' TERM INT HUP; ${beating("")}: > reached; while :; do sleep 1; done`));
    expect(x.timedOut).toBeTrue();
    expect(performance.now() - t0, "it isn't waited for without end").toBeLessThan(30_000);
    await noBeat();
  });

  // A git that ends leaves nothing it started behind, though its children weren't asked.
  test("whatAGitLeavesRunningIsKilled", async () => {
    expect((await run(program("git", `${beating("trap '' TERM; ")}trap 'exit 143' TERM; : > reached; sleep 60 & wait`))).timedOut).toBeTrue();
    await noBeat();
  });

  test("otherToolsAreKilledAtOnce", async () => {
    expect((await run(program("tool", CLEANS), {})).timedOut).toBeTrue();
    expect([there("cleaned"), there("lock")]).toEqual([false, true]);
    expect(await failure(() => run(program("tool", CLEANS)))).toBeInstanceOf(RangeError);
  });

  test("oneWithNothingAroundItIsAskedToo", async () => {
    const p = bare(CLEANS);
    await until("the program", () => there("reached"));
    expect(await askThenKill(p, 0)).toBeTrue();
    expect([p.alive, there("cleaned"), there("lock")]).toEqual([false, true, false]);
  });

  // Nothing may be read of a repository whose git may still be at work, so a kill that didn't work is told.
  test("oneThatDoesntGoIsTold", async () => {
    const p = { pid: 2 ** 31 - 2, alive: true, ended: new Promise<void>(() => {}), ask: () => {}, kill: () => {}, killTree: async () => {} };
    expect(await askThenKill(p, 2, { asking: 50, going: 50 })).toBeFalse();
  });
});

describe("the end of a git", () => {
  /** The run's own processes, by the unique name of its program. */
  const left = async (exe: Executable): Promise<number[]> => (await processesWith(exe.path)).filter(p => p !== process.pid);

  // One that is stopped before it is there has nothing to clean up yet, and doesn't start after all.
  test("comes in every moment of its start, and leaves nothing", async () => {
    const exe = program("git", ": > lock; trap 'rm lock; exit 143' TERM; sleep 60 & wait");
    for (const ms of [0, 1, 2, 3, 5, 8, 12, 20, 30, 50]) {
      r.waiting = async ended => { await Promise.race([ended, Bun.sleep(ms)]); return false; };
      expect((await run(exe)).timedOut).toBeTrue();
      expect(await left(exe), `after ${ms} ms`).toEqual([]);
      rmSync(at("lock"), { force: true });
    }
  });

  // With nothing around it no namespace takes along what it started: what is seen before it ends is killed, and told to the guard until then.
  test("with nothing around it takes along what it started, and the guard knows of it meanwhile", async () => {
    const p = bare(`${beating("trap '' TERM; ")}trap 'exit 143' TERM; : > reached; sleep 60 & wait`);
    await until("the program", () => there("reached"));
    const below = descendants(p.pid), ends = askThenKill(p, 0);
    expect(below.length).toBeGreaterThan(1);
    await p.ended;
    expect(Kin.allEnded(), "nothing says goodbye to the guard while one may be left").toBeFalse();
    expect(await ends).toBeTrue();
    expect(below.filter(stillRuns)).toEqual([]);
    await Kin.lastEnded();
    await noBeat();
  });

  // From the trap, right before git ends: no look can come between, and its parent is init then.
  test("finds what is started after the last look, though its parent is gone", async () => {
    const exe = program("git", "trap '(trap \"\" TERM; while :; do sleep 0.05; done) & exit 143' TERM; : > reached; sleep 60 & wait");
    for (let i = 0; i < 10; i++) {
      rmSync(at("reached"), { force: true });
      const p = alone(exe);
      await until("the program", () => there("reached"));
      expect(await askThenKill(p, 0)).toBeTrue();
      expect(await left(exe)).toEqual([]);
    }
  });

  test("asks once", async () => {
    // Without the shell's own words: when its sleep is killed a moment before it, it may still say so.
    const exe = program("git", "exec 2> /dev/null; trap 'echo asked' TERM; : > reached; while :; do sleep 0.05; done");
    expect((await run(exe)).output).toBe("asked\n");
    rmSync(at("reached"));
    const p = bare("trap 'echo x >> asked' TERM; : > reached; while :; do sleep 0.05; done");
    await until("the program", () => there("reached"));
    expect(await askThenKill(p, 0)).toBeTrue();
    expect(readFileSync(at("asked"), "utf8")).toBe("x\n");
  });

  // On macOS each look starts a program, which holds the thread.
  test("takes one look for all processes, however many there are", async () => {
    const p = bare("trap '' TERM; for i in $(seq 25); do sleep 60 & done; : > reached; while :; do sleep 1; done");
    await until("the program", () => there("reached"));
    let looks = 0;
    listedForTests(() => { looks++; return listed(); });
    expect(await askThenKill(p, 0, { asking: 100 })).toBeTrue();
    expect(looks).toBeLessThan(20);
    looks = 0;
    rmSync(at("reached"));
    const q = bare("for i in $(seq 25); do sleep 60 & done; : > reached; wait");
    await until("the program", () => there("reached"));
    await q.killTree(false);
    expect(looks).toBeLessThan(5);
  });

  // Its number may be another's by then.
  test("tells the guard of each that has ended, while others go on", async () => {
    const said: string[] = [];
    Kin.guardWith(() => ({ started: pid => { said.push("+" + pid); }, ended: pid => { said.push("-" + pid); } }));
    try {
      const p = bare("trap '' TERM; (trap 'exit 0' USR1; : > sub; while :; do sleep 0.05; done) & echo $! > child;"
        + " while [ ! -e sub ]; do sleep 0.01; done; : > reached; while :; do sleep 0.1; done");
      await until("the program", () => there("reached"));
      const child = readFileSync(at("child"), "utf8").trim(), ends = askThenKill(p, 0);
      await until("the look", () => said.includes("+" + child));
      process.kill(Number(child), "SIGUSR1");
      await until("its end", () => said.includes("-" + child), 1500);
      expect(p.alive, "the stop goes on").toBeTrue();
      expect(await ends).toBeTrue();
      for (const s of said.filter(s => s[0] === "+")) expect(said).toContain("-" + s.slice(1));
    } finally { Kin.guardWith(() => ({ started: () => {}, ended: () => {} })); }
  });

  // Its group is known by the same number, so what is in it then is that program's own.
  test("leaves the processes of another program alone that has its number by now", async () => {
    // Numbers that no system gives, as whatever counts as git's gets a signal.
    const pid = 2 ** 31 - 2, one = (n: number, start: string): Listed => ({ pid: n, parent: 1, group: pid, state: "S", start });
    for (const [others, gone] of [[[one(pid, "another's")], true], [[], false]] as const) {
      const end = Promise.withResolvers<void>();
      let alive = true;
      const ask = (): void => { alive = false; end.resolve(); };
      listedForTests(() => alive ? [one(pid, "git's")] : [...others, one(pid - 1, "x")]);
      const c = { pid, get alive() { return alive; }, ended: end.promise, ask, kill: () => {}, killTree: async () => {} };
      expect(await askThenKill(c, 0, { going: 50 }), gone ? "its own are gone" : "while nobody has the number, its group is still git's").toBe(gone);
    }
  });

  // As without a free descriptor. What can't be seen isn't said to be gone.
  const blind = (): never => { throw new Error("EMFILE"); };
  test("kills the process itself when the others can't be listed", async () => {
    for (const askFirst of [true, false]) {
      const exe = program(askFirst ? "git" : "tool", ": > reached; sleep 60 & wait");
      rmSync(at("reached"), { force: true });
      listedForTests(blind);
      if (askFirst) expect(await failure(() => run(exe))).toBeInstanceOf(StillRunning); else expect((await run(exe, {})).timedOut).toBeTrue();
      listedForTests(null);
      await waited("the end of all", async () => (await left(exe)).length === 0);
    }
  });
  test("goes on once they can be listed again", async () => {
    const p = bare(`${beating("trap '' TERM; ")}: > reached; sleep 60 & wait`);
    await until("the program", () => there("reached"));
    let failures = 5;
    listedForTests(() => failures-- > 0 ? blind() : listed());
    expect(await askThenKill(p, 0)).toBeTrue();
    await noBeat();
  });
  test("may be tried again when it failed", async () => {
    let times = 0;
    const s = new Stop(async () => { if (times++ === 0) throw new Error("no"); return true; });
    await expect(s.stop()).rejects.toThrow("no");
    expect(s.begun).toBeFalse();
    expect([await s.stop(), await s.stop(), times]).toEqual([true, true, 2]);
  });

  // Nobody may read a repository then, however the output is read.
  test("that doesn't come is told by every kind of run", async () => {
    const exe = program("git", ": > reached; exec sleep 60"), stays: Listed[] = [];
    listedForTests(() => {
      const all = listed();
      if (stays.length === 0) for (const p of all) if (p.parent === process.pid && p.state !== "Z" && there("reached"))
        stays.push({ pid: 2 ** 31 - 2 - stays.length, parent: p.pid, group: 0, state: "S", start: "x" });
      return [...all, ...stays];
    });
    /** The error's promise of the end, which comes only once the last of it is gone. */
    const comes = async (end: Promise<void>): Promise<void> => {
      let ended = false;
      void end.then(() => { ended = true; });
      await Bun.sleep(300);
      expect(ended, "one still stays").toBeFalse();
      stays[0] = { ...stays[0]!, state: "Z" };
      await end;
    };
    for (const go of [() => run(exe), () => r.runSeparate(exe, [], tmp, 60_000, { askFirst: true })]) {
      rmSync(at("reached"), { force: true });
      stays.length = 0;
      const e = await failure(go) as StillRunning;
      expect(e).toBeInstanceOf(StillRunning);
      await comes(e.end);
      expect(events.at(-1)!.body["timedOut"]).toBeTrue();
    }
    // The same for one that the user stopped.
    r.waiting = ended => ended.then(() => true);
    for (const go of [() => run(exe), () => r.runSeparate(exe, [], tmp, 60_000, { askFirst: true })]) {
      rmSync(at("reached"), { force: true });
      stays.length = 0;
      const stop = new AbortController(), thrown = Cancel.by(stop.signal, () => failure(go));
      await until("the program", () => there("reached"));
      stop.abort();
      const e = await thrown as StoppedRunning;
      expect(e).toBeInstanceOf(StoppedRunning);
      await comes(e.end);
      expect(events.at(-1)!.body["cancelled"]).toBeTrue();
    }
  });

  test.if(LINUX)("counts one that has ended and that nobody has asked about yet as gone", async () => {
    const p = bare("sleep 0 & echo $! > child; exec sleep 60");
    await until("the child's end", () => there("child") && descendants(p.pid).length > 0 && descendants(p.pid).every(d => !stillRuns(d)));
    expect(readdirSync("/proc")).toContain(readFileSync(at("child"), "utf8").trim());
    await p.killTree(false);
  });
});
