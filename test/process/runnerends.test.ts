// How processes end: which ones a kill reaches, what the guard hears of them, and what of their output is kept. The processes of another program whose number
// was given again are made up here (listedForTests), so that only the test's own ever get a signal.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as Kin from "../../src/events/kin.ts";
import { memoryWatch } from "../../src/events/memorywatch.ts";
import { askThenKill, Child, listed, listedForTests, orphans, reading, type Listed, type OutputFilter } from "../../src/process/runner.ts";
import { cleanUp } from "../support/help.ts";
import { box, policyOf, runner, sandbox, script } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

const mine: Bun.Subprocess[] = [];
afterEach(async () => {
  listedForTests(null);
  for (const p of mine.splice(0)) { p.kill("SIGKILL"); await p.exited; }
  cleanUp();
});
setDefaultTimeout(30_000);
const ENV = { PATH: "/usr/bin:/bin" }, sh = (script: string): Child => new Child(["/bin/sh", "-c", script], { cwd: "/", env: ENV, merge: true });
/** A process of the test's that nothing here started as its own. */
function sleeper(): Bun.Subprocess {
  const p = Bun.spawn(["/bin/sleep", "60"], { env: {}, stdio: ["ignore", "ignore", "ignore"] });
  mine.push(p);
  return p;
}
const row = (pid: number, parent: number, start: string, more: Partial<Listed> = {}): Listed => ({ pid, parent, group: 0, state: "S", start, ...more });
/** A number that no system gives. */
const NONE = 2 ** 31 - 2;

describe("a kill", () => {
  test("leaves a process alone that has the number of one that ended meanwhile", async () => {
    const other = sleeper(), still = sleeper(), c = sh("exec sleep 60");
    let looks = 0;
    listedForTests(() => [row(other.pid, c.pid, looks === 0 ? "its child" : "another's"), row(still.pid, c.pid, "b")]);
    await c.killTree(false, () => { looks++; });
    await still.exited;
    await Bun.sleep(100);
    expect([c.alive, still.signalCode, other.signalCode, other.exitCode]).toEqual([false, "SIGKILL", null, null]);
  });
  test("reaches what was there when nobody can say whether it still is", async () => {
    const child = sleeper(), c = sh("exec sleep 60");
    let looks = 0;
    listedForTests(() => { if (looks++ > 0) throw new Error("EMFILE"); return [row(child.pid, c.pid, "a")]; });
    await c.killTree(false);
    await child.exited;
    expect([c.alive, child.signalCode]).toEqual([false, "SIGKILL"]);
  });
  test("of it alone is known as ours, so that its end isn't told as the system's", async () => {
    const c = sh("exec sleep 60");
    expect(c.killed).toBeFalse();
    c.kill();
    await c.ended;
    expect([c.killed, c.exitCode]).toEqual([true, 137]);
  });
  test("comes for a sandbox with what it is about to start, and not for one that has ended or has none around it", async () => {
    for (const [wrappers, ends, kills] of [[2, false, [true]], [2, true, []], [0, false, []]] as const) {
      const end = Promise.withResolvers<void>(), asked: boolean[] = [];
      let alive = true;
      const over = (): void => { alive = false; end.resolve(); };
      listedForTests(() => alive ? [row(NONE, 1, "a")] : []);
      const c = { pid: NONE, get alive() { return alive; }, ended: end.promise, ask: () => {}, kill: over, killTree: async (wrapper: boolean) => { asked.push(wrapper); over(); } };
      if (ends) setTimeout(over, 20);
      expect(await askThenKill(c, wrappers, { asking: 60, going: 2000 })).toBeTrue();
      expect(asked, `${wrappers} ${ends}`).toEqual([...kills]);
    }
  });
});

describe("the guard", () => {
  test("hears of what a program started and left to init while that program still runs, and forgets each that ended", async () => {
    const said: string[] = [], end = Promise.withResolvers<void>(), left = NONE - 1;
    let alive = true, stays = true;
    Kin.guardWith(() => ({ started: pid => { said.push("+" + pid); }, ended: pid => { said.push("-" + pid); } }));
    Kin.starting();
    try {
      listedForTests(() => [...alive ? [row(NONE, 1, "git's", { group: NONE })] : [], ...stays ? [row(left, 1, "b", { group: NONE })] : []]);
      const over = (): void => { alive = false; end.resolve(); }, c = { pid: NONE, get alive() { return alive; }, ended: end.promise, ask: () => {}, kill: over, killTree: async () => {} };
      const ends = askThenKill(c, 0, { asking: 5000, going: 5000 });
      await until("the look", () => said.includes("+" + left));
      expect(alive, "before its end").toBeTrue();
      stays = false;
      await until("its end", () => said.includes("-" + left));
      over();
      expect(await ends).toBeTrue();
      expect(said.filter(s => s === "+" + left), "once").toHaveLength(1);
      await Kin.lastEnded();
      expect(Kin.allEnded(), "nothing was ended by another's signal").toBeTrue();
    } finally { Kin.guardWith(() => ({ started: () => {}, ended: () => {} })); Kin.starting(); }
  });
  test("ends only what init has taken over, never the child of a program that is there", async () => {
    const c = sh("sleep 60 & wait");
    try {
      await until("the sleep", () => listed().some(p => p.parent === c.pid));
      expect(orphans([c.pid])).toEqual([]);
    } finally { await c.killTree(false); }
  });
});

describe("the output", () => {
  test("is whole only when all of it was taken", async () => {
    const got: string[] = [];
    for (const [take, whole] of [[(b: Uint8Array): void => { got.push(Buffer.from(b).toString()); }, true], [(): void => { throw new Error("the disk is full"); }, false]] as const) {
      let last = 0;
      expect(await reading(sh("echo one").stdout, take, () => { last++; }).done).toBe(whole);
      expect(last).toBe(1);
    }
    expect(got.join("")).toBe("one\n");
  });

  test("is waited for as long as work on it goes on, though its program has ended", async () => {
    const b = box(), r = runner(await sandbox(policyOf(b)));
    const slow: OutputFilter = { feed: async s => { await Bun.sleep(1200); return s.toUpperCase(); }, end: () => "", exitCode: n => n };
    expect(await r.run(script(b.ws, "echo one; sleep 0.3; echo two"), [], b.ws, 20_000, { filter: slow })).toMatchObject({ exitCode: 0, output: "ONE\nTWO\n" });
  });

  test("ends with why the system ended the program, on a line of its own", async () => {
    const b = box(), r = runner(await sandbox(policyOf(b))), watch = spyOn(memoryWatch, "add").mockReturnValue({ over: () => "no memory was left" });
    try {
      for (const [says, output] of [["", ""], ["printf abc", "abc\n"], ["echo abc", "abc\n"]] as const) {
        const exe = script(b.ws, `${says}\nkill -9 $$`), why = "[no memory was left]\n";
        expect(await r.run(exe, [], b.ws, 20_000), says).toMatchObject({ exitCode: 137, output: output + why, endedFor: "no memory was left" });
        expect(await r.runSeparate(exe, [], b.ws, 20_000), says).toMatchObject({ exitCode: 137, stderr: why, endedFor: "no memory was left" });
      }
      expect(await r.run(script(b.ws, "exit 3"), [], b.ws, 20_000)).toMatchObject({ exitCode: 3, output: "" });
    } finally { watch.mockRestore(); }
  });
});
