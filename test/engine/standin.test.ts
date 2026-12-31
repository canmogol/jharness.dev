// The host's side of the engine against a program that says and does what the real one never would: it trusts nothing that comes from there.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, readlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { forModel } from "../../src/engine/agentengine.ts";
import { Clock, Engine, fault, neededSize, PROFILES, validate, type Host, type Limits, type Options, type Result } from "../../src/engine/engine.ts";
import { MB, texts } from "../../src/engine/wire.ts";
import { ENGINE, engine } from "../support/engine.ts";
import { chmod, cleanUp, MAC, temp } from "../support/help.ts";
import { gone, standIn, type StandIn } from "../support/standin.ts";
import { until } from "../support/until.ts";

const open: { close(): void }[] = [];
afterEach(() => { for (const e of open.splice(0)) e.close(); cleanUp(); });
const NO: Host = () => '{"error":"nothing here"}';
const make = (s: StandIn, limits: Partial<Limits> = {}, o: Options = {}): Engine => {
  const e = new Engine({ ...PROFILES.main, ...limits }, { program: s.program, bare: true, spare: false, ...o });
  open.push(e);
  return e;
};
/** One run of a stand-in that is ready, has read the job and then does this. */
const run = (script: string, limits: Partial<Limits> = {}, host = NO, o: Options = {}): Promise<Result> => make(standIn(`ready(); const j = job(); ${script}`), limits, o).run("the code", host);

test("systemd is asked only for an engine that is to have a limit from it", () => {
  const folder = temp(), asked = join(folder, "asked"), scopeProgram = join(folder, "systemd-run");
  writeFileSync(scopeProgram, `#!/bin/sh\necho asked >> ${asked}\nexit 1\n`, { mode: 0o755 });
  // In a program of its own: once no engine could be started that way, a program doesn't try it again.
  const code = `import { existsSync } from "node:fs";
    import { Engine, PROFILES } from ${JSON.stringify(join(import.meta.dir, "../../src/engine/engine.ts"))};
    const said = [], real = ${JSON.stringify(ENGINE)};
    for (const o of [{ program: ${JSON.stringify(standIn('ready(); job(); done("2");').program)}, bare: true }, { program: real, cgroup: "none" }, { program: real }]) {
      const e = new Engine(PROFILES.main, { spare: false, scopeProgram: ${JSON.stringify(scopeProgram)}, ...o });
      said.push((await e.run("1 + 1", () => "{}")).status, existsSync(${JSON.stringify(asked)}));
      e.close();
    }
    console.log(JSON.stringify(said));
    process.exit();`;
  const r = Bun.spawnSync([process.execPath, "-e", code], { env: { PATH: "/usr/bin:/bin" }, stderr: "inherit" }), said = JSON.parse(r.stdout.toString()) as unknown[];
  expect(said.slice(0, 4), "a stand-in, and the real one without a group").toEqual(["ok", false, "ok", false]);
  expect(said[5], "the last is one that asks, but on macOS, which has no systemd").toBe(!MAC);
}, 20_000);

test.if(!MAC)("the guard is still needed after a bubblewrap that another ended, and after nothing else", () => {
  const folder = temp(), script = (name: string, does: string): string => {
    writeFileSync(join(folder, name), `#!/bin/sh\n${does}\n`, { mode: 0o755 });
    return JSON.stringify(join(folder, name));
  };
  // In a program of its own, as it is said once for all of a program's processes. What bubblewrap leaves holds the output open, as the last one's sleep does.
  const code = `import { Engine, PROFILES } from ${JSON.stringify(join(import.meta.dir, "../../src/engine/engine.ts"))};
    import { allEnded, lastEnded } from ${JSON.stringify(join(import.meta.dir, "../../src/events/kin.ts"))};
    const said = [], real = ${JSON.stringify(ENGINE)}, spawn = Bun.spawn;
    // Asked after a start that failed, systemd always still makes scopes.
    Bun.spawn = (a, o) => Array.isArray(a) && a.at(-1) === "true" ? { exited: Promise.resolve(0) } : spawn(a, o);
    for (const o of [{ program: ${JSON.stringify(standIn('process.kill(process.pid, "SIGKILL"); deaf();').program)}, bare: true }, { program: real, cgroup: "none" },
      { program: real, startMs: 200, scopeProgram: ${script("waits", "read line")} }, { program: real, scopeProgram: ${script("dies", "/bin/sleep 3 &\nkill -KILL $$")} }]) {
      const e = new Engine(PROFILES.main, { spare: false, ...o });
      said.push((await e.run("1 + 1", () => "{}").catch(() => ({ status: "failed" }))).status);
      e.close();
      await lastEnded();
      said.push(allEnded());
    }
    console.log(JSON.stringify(said));
    process.exit();`;
  const r = Bun.spawnSync([process.execPath, "-e", code], { env: { PATH: "/usr/bin:/bin" }, stderr: "inherit", timeout: 15_000 });
  expect(JSON.parse(r.stdout.toString()), "no bubblewrap; closed; given up by us; ended by another").toEqual(["failed", true, "ok", true, "failed", true, "failed", false]);
}, 20_000);

test.if(!MAC)("whether systemd still makes scopes is asked after a start that failed, but not after one that was closed meanwhile", () => {
  const folder = temp(), log = join(folder, "log"), script = (name: string, does: string): string => {
    writeFileSync(join(folder, name), `#!/bin/sh\necho $$ >> ${log}\n${does}\nexit 1\n`, { mode: 0o755 });
    return join(folder, name);
  };
  // In a program of its own, whose systemd only counts the questions. The first engine ends when nobody writes to it any more, which is when it is closed.
  const code = `import { existsSync, readFileSync } from "node:fs";
    import { Engine, PROFILES } from ${JSON.stringify(join(import.meta.dir, "../../src/engine/engine.ts"))};
    const real = Bun.spawn, said = [], pids = () => existsSync("${log}") ? readFileSync("${log}", "utf8").split("\\n").filter(Boolean) : [];
    let asked = 0;
    Bun.spawn = (a, o) => Array.isArray(a) && a.at(-1) === "true" ? (asked++, { exited: Promise.resolve(0) }) : real(a, o);
    const closed = new Engine(PROFILES.main, { program: ${JSON.stringify(ENGINE)}, spare: true, scopeProgram: ${JSON.stringify(script("waits", "read line"))} });
    while (pids().length < 1) await Bun.sleep(5);
    closed.close();
    while (existsSync("/proc/" + pids()[0])) await Bun.sleep(5);
    await Bun.sleep(100);
    said.push(asked);
    const e = new Engine(PROFILES.main, { program: ${JSON.stringify(ENGINE)}, spare: false, scopeProgram: ${JSON.stringify(script("fails", ""))} });
    said.push((await e.run("1", () => "{}").catch(() => ({ status: "failed" }))).status, asked, pids().length);
    e.close();
    console.log(JSON.stringify(said));
    process.exit();`;
  const r = Bun.spawnSync([process.execPath, "-e", code], { env: { PATH: "/usr/bin:/bin" }, stderr: "inherit", timeout: 15_000 });
  expect(JSON.parse(r.stdout.toString()), "asked after the closed one; how the next ended, asked by then, and starts").toEqual([0, "failed", 2, 3]);
}, 20_000);

describe("what the engine's process sends", () => {
  test("a result, output and a call's answer arrive as they are", async () => {
    expect(await run('send("O", "one "); send("E", "two"); done(j.code);')).toMatchObject({ status: "ok", value: "the code", output: "one two", error: "", line: 0, limit: "" });
    expect(await run('done(null, "error", "it broke", "7");')).toMatchObject({ status: "error", value: null, error: "it broke", line: 7 });
    const asked: unknown[] = [];
    expect((await run('send("C", \'["stat","a",null]\'); done(next());', {}, (method, args) => { asked.push(method, args); return '{"value":"b"}'; })).value).toBe('{"value":"b"}');
    expect(asked).toEqual(["stat", ["a", null]]);
  });
  test("a host call that throws answers with the reason", async () => {
    const call = 'send("C", \'["stat","a"]\'); done(next());';
    expect((await run(call, {}, () => { throw new Error("no disk"); })).value).toBe('{"error":"host error: no disk"}');
    const reason: unknown = "no reason";
    expect((await run(call, {}, () => Promise.reject(reason))).value).toBe('{"error":"host error: no reason"}');
  });
  test("a frame may be as large as its kind allows, and no byte more", async () => {
    const limits = { output: 100, errors: 50 }, refused = (n: number): object => ({ status: "failed", value: null, error: `the engine's process sent a frame of ${n} bytes and was stopped` });
    // Three bytes for each that counts, and room for a few more. What is too much, but not too large, is a limit that the user can set.
    expect(await run('send("O", "x".repeat(364)); next();', limits)).toMatchObject({ status: "limit", limit: "sandbox.MaxOutputStreamSize" });
    expect(await run('send("O", "x".repeat(365)); next();', limits)).toMatchObject(refused(365));
    expect(await run('send("E", "x".repeat(214)); next();', limits)).toMatchObject({ status: "limit", limit: "sandbox.MaxErrorStreamSize" });
    expect(await run('send("E", "x".repeat(215)); next();', limits)).toMatchObject(refused(215));
    expect(await run('send("S", "x".repeat(64)); done("1");')).toMatchObject({ status: "ok" });
    expect(await run('send("S", "x".repeat(65)); next();')).toMatchObject(refused(65));
    // Only the length: the host must not wait for what it won't take.
    expect(await run('raw(head("C", 64 * 1048576 + 1)); next();')).toMatchObject(refused(67108865));
    expect(await run('raw(head("D", 25 * 1048576 + 1)); next();')).toMatchObject(refused(26214401));
    expect(await run('raw(head("D", 25 * 1048576)); process.exit(3);')).toMatchObject({ status: "failed", error: "the engine's process ended (code 3)" });
    expect(await run('raw(head("O", 0xffffffff)); next();')).toMatchObject(refused(4294967295));
  });
  test("what counts as output is held to its limit, to the byte", async () => {
    expect(await run('send("O", "é".repeat(25)); send("O", "é".repeat(25)); done("1");', { output: 100 })).toMatchObject({ status: "ok", output: "é".repeat(50) });
    expect(await run('send("O", "é".repeat(25)); send("O", "é".repeat(25)); send("O", "x"); next();', { output: 100 })).toMatchObject({ status: "limit", output: "é".repeat(50) });
  });
  test("frames of other kinds and shapes end the run", async () => {
    const said = async (script: string): Promise<string> => { const r = await run(script + " next();"); expect([r.status, r.value]).toEqual(["failed", null]); return r.error; };
    expect(await said('send("Z", \'["ok","1","","0"]\');')).toBe("the engine's process sent a frame of type 90 and was stopped");
    expect(await said('send("O", "");')).toBe("the engine's process sent empty output and was stopped");
    for (const call of ["{}", "[null]", "[1]", '[null,"a"]', "", '["a","b","c","d","e","f","g","h","i"]'])
      expect(await said(`send("C", ${JSON.stringify(call)});`), call).toBe("the engine's process sent a call that isn't a list of texts and was stopped");
    for (const done of ['["ok","1",""]', '["ok","1","","0","0"]', '["fine","1","","0"]', '["ok","1",null,"0"]', '["ok","1","","x"]', '["ok","1","","1.5"]', '["ok","1","","-1"]', "[]", "null"])
      expect(await said(`send("D", ${JSON.stringify(done)});`), done).toBe("the engine's process sent a result of the wrong shape and was stopped");
  }, 30_000);
  test("a value and an error are cut at their limits", async () => {
    const r = await run('done("x".repeat(4 * 1048576 + 200), "error", "y".repeat(70000));');
    expect([r.value!.length, r.error.length]).toEqual([4 * MB + 100, 64 << 10]);
  });
  test("a frame that its process doesn't finish is none", async () => {
    expect(await run('raw(head("D", 100)); raw(Buffer.from(\'["ok","1","","0"]\')); process.exit(4);')).toMatchObject({ status: "failed", value: null, error: "the engine's process ended (code 4)" });
    expect(await run("raw(Buffer.from([9, 0])); process.exit(5);")).toMatchObject({ status: "failed", error: "the engine's process ended (code 5)" });
  });
  test("many frames in one piece, and one in many, are read as they were sent", async () => {
    const r = await run('raw(Buffer.concat(Array.from({ length: 2000 }, (_, i) => { const t = Buffer.from(i + ","); return Buffer.concat([head("O", t.length), t]); }))); const end = \'["ok","ab","","0"]\'; for (const b of Buffer.concat([head("D", end.length), Buffer.from(end)])) { raw(Buffer.from([b])); Bun.sleepSync(2); } next();');
    expect(r).toMatchObject({ status: "ok", value: "ab", output: Array.from({ length: 2000 }, (_, i) => i + ",").join("") });
  });
});

describe("how a run ends", () => {
  test("a process that ends by itself is told by its code or signal, and only SIGKILL is the memory limit's", async () => {
    expect(await run("process.exit(3);")).toMatchObject({ status: "failed", limit: "", error: "the engine's process ended (code 3)" });
    expect(await run('process.kill(process.pid, "SIGTERM"); deaf();')).toMatchObject({ status: "failed", limit: "", error: "the engine's process ended (SIGTERM)" });
    expect(await run('process.kill(process.pid, "SIGKILL"); deaf();')).toMatchObject({ status: "limit", limit: "engine.MaxIsolateMemory", error: `Maximum engine memory of ${512 * MB} bytes exceeded.` });
  });
  test("the first reason to stop a run is the one it names", async () => {
    let e: Engine | null = null;
    const host: Host = (_m, _a, _c, signal) => { signal.onabort = () => e!.cancel(); return new Promise(() => {}); };
    e = make(standIn('ready(); job(); send("C", \'["stat"]\'); next();'), { wallMs: 200 });
    expect(await e.run("", host)).toMatchObject({ status: "cancelled", limit: "wallClock", error: "stopped by the wall-clock watchdog after 0.2 s" });
  });
  test("a limit says when it struck in the agent's helpers; Esc doesn't", async () => {
    const e = make(standIn('ready(); job(); send("S", "helpers"); send("C", \'["stat"]\'); next();'));
    expect(await e.run("", () => { e.cancel(); return "{}"; })).toMatchObject({ status: "cancelled", limit: "", error: "interrupted" });
    expect((await run('send("S", "helpers"); send("O", "xx"); next();', { output: 1 })).error).toBe("in the agent's helpers.js: Maximum output stream size of 1 exceeded.");
    expect((await run('send("S", "helpers"); send("S", "code"); send("O", "xx"); next();', { output: 1 })).error).toBe("Maximum output stream size of 1 exceeded.");
  });
  test("a second run beside the first is refused, and the first goes on", async () => {
    const e = make(standIn('ready(); job(); send("C", \'["stat"]\'); done(next());'));
    let second: unknown = null;
    const r = await e.run("", async () => { second = await e.run("", NO).catch((x: unknown) => x); return "answer"; });
    expect([(second as Error).message, r.status, r.value]).toEqual(["this engine is running", "ok", "answer"]);
  });
  test("its time is the run's own", async () => {
    const t0 = performance.now(), r = await run('Bun.sleepSync(100); done("1");');
    expect(r.ms).toBeGreaterThanOrEqual(100);
    expect(r.ms).toBeLessThanOrEqual(performance.now() - t0);
  });
  test("its CPU time is all that the process used since the run began, the system's part too", async () => {
    // By what it used and not by the clock: on a busy machine that takes longer, and no more. What it used before is a good deal, and isn't the run's.
    const r = await make(standIn(`while (process.cpuUsage().user < 300_000); ready(); job(); const from = process.cpuUsage(), used = () => process.cpuUsage(from);
      while (used().system < 250_000) for (let i = 0; i < 1000; i++) statSync("/");
      const u = used(); done(String((u.user + u.system) / 1000)); next();`)).run("", NO);
    expect(r.status).toBe("ok");
    expect(Math.abs(r.cpuMs - Number(r.value)), `${r.cpuMs} ms counted, ${r.value} ms used`).toBeLessThan(80);
  }, 20_000);
  test("memory that it held before the run isn't the run's", async () => {
    const s = standIn("const held = Buffer.alloc(100 * 1048576, 1); ready(); job(); Bun.sleepSync(300); done(String(held[5]));"), { idleMB } = await make(s).idle();
    expect(idleMB).toBeGreaterThan(100);
    // It holds twice as much from the start.
    expect(await make(s, { heap: 50 * MB }).run("", NO)).toMatchObject({ status: "ok", value: "1" });
    // All that a process holds is the group's to limit, which this one has none of. macOS has no groups, so there JHarness itself ends the run.
    expect(await make(s, { heap: 50 * MB, memory: 90 * MB }).run("", NO)).toMatchObject(MAC ? { status: "limit", limit: "engine.MaxIsolateMemory" } : { status: "ok", value: "1" });
  }, 20_000);
});

describe("starting and ending the process", () => {
  /** Answers each job with its own number; the code "call" asks the host first. */
  const GOOD = 'ready(); for (;;) { const j = job(); if (j.code === "call") { send("C", \'["stat"]\'); next(); } done(String(process.pid)); }';
  /** As long as a process that comes too many would need to show itself. */
  const settled = (): Promise<void> => Bun.sleep(500);

  test("the next one starts ahead, once, unless the engine rests or is closed", async () => {
    const s = standIn(GOOD), e = make(s, {}, { spare: true }), starts = (): number => s.pids().length;
    await until("the first process", () => starts() === 1);
    expect((await e.run("", NO)).value).toBe(String(s.pids()[0]));
    await until("the one ahead", () => starts() === 2);
    await until("the end of the first, as each run has its own", () => gone(s.pids()[0]!));
    e.rest();
    await until("the end of the one that waited", () => gone(s.pids()[1]!));
    expect((await e.run("", NO)).value, "a run meanwhile starts its own").toBe(String(s.pids()[2]));
    await settled();
    expect(starts(), "and none after it").toBe(3);
    let during = 0;
    await e.run("call", async () => { e.wake(); await settled(); during = starts(); return "{}"; });
    expect(during, "none while a run goes on").toBe(4);
    await until("the one after the run", () => starts() === 5);
    e.rest();
    e.wake();
    await until("the one after the rest", () => starts() === 6);
    expect((await e.run("call", () => { e.close(); return "{}"; })).status).toBe("cancelled");
    // One that was closed while it started ends once it has started, which takes its time on a busy machine.
    await until("the end of all", () => s.pids().every(gone));
    await settled();
    expect(starts(), "a closed one starts none").toBe(6);
  }, 30_000);
  test("the options say whether one starts ahead, and it does when they don't", async () => {
    const ahead = standIn(GOOD), none = standIn(GOOD), e = new Engine(PROFILES.main, { program: ahead.program, bare: true });
    open.push(e);
    const without = make(none);
    await until("the process ahead", () => ahead.pids().length === 1);
    expect(none.pids()).toEqual([]);
    expect((await without.run("", NO)).status).toBe("ok");
    await settled();
    expect(none.pids()).toHaveLength(1);
  });
  test("one process for every run only where that is asked for", async () => {
    const twice = async (o: Options): Promise<number> => { const e = make(standIn(GOOD), {}, o); return new Set([(await e.run("", NO)).value, (await e.run("", NO)).value]).size; };
    expect([await twice({ reuse: true }), await twice({})]).toEqual([1, 2]);
  });
  test("one that doesn't start is tried twice, and the run says that none of its code ran", async () => {
    const s = standIn("process.exit(1);"), r = await make(s).run("", NO);
    expect(r).toMatchObject({ status: "failed", unstarted: true, value: null });
    // A script is no program for the system, which the file says; one that is ends without a word.
    expect(r.error).toStartWith(`agent code can't run here: ${s.program} isn't a program for this system. `);
    expect(s.pids()).toHaveLength(2);
    const program = Bun.which("false", { PATH: "/usr/bin:/bin" })!;
    expect((await make({ program, pids: () => [] }).run("", NO)).error).toStartWith(`the engine's process did not start. If this goes on, ${program} may be damaged; this installs both programs again: `);
    // The second may work, and then nothing is said.
    const once = standIn('if (readFileSync(LOGGED, "utf8").trim().split("\\n").length < 2) process.exit(1); ready(); job(); done("1");'.replace("LOGGED", 'import.meta.dir + "/log"'));
    const second = await make(once).run("", NO);
    expect([second.status, second.unstarted, once.pids().length]).toEqual(["ok", undefined, 2]);
  });
  // What such a one had started holds its output open, as bubblewrap's first process does when a signal ends bubblewrap in the middle of its start.
  test("one that a signal ends while it starts is given up at once, whoever holds its output", async () => {
    const s = standIn(`log(Bun.spawn(["/bin/sleep", "30"], { env: {}, stdio: ["ignore", "inherit", "ignore"] }).pid); process.kill(process.pid, "SIGINT"); deaf();`), t0 = performance.now();
    try {
      expect(await make(s).run("", NO)).toMatchObject({ status: "failed", unstarted: true });
      expect(performance.now() - t0).toBeLessThan(10_000);
    } finally { for (const p of s.pids()) try { process.kill(p, "SIGKILL"); } catch { /* it has ended */ } }
  }, 40_000);
  test("a known reason why none can start is told when none does", async () => {
    const o = { without: "there is no bubblewrap" };
    expect(await make(standIn("process.exit(1);"), {}, o).run("", NO)).toMatchObject({ status: "failed", unstarted: true, error: "agent code can't run here: there is no bubblewrap" });
    expect(await make(standIn('ready(); job(); done("1");'), {}, o).run("", NO)).toMatchObject({ status: "ok", error: "" });
  });
  test("one that is closed while it starts ends as soon as it has started, though it listens to nobody", async () => {
    const s = standIn("Bun.sleepSync(300); ready(); deaf();"), e = make(s, {}, { spare: true });
    await until("its start", () => s.pids().length === 1);
    e.close();
    await until("its end", () => gone(s.pids()[0]!), 8000);
  }, 15_000);
  test("one that never says it is ready is ended with what it started", async () => {
    const s = standIn(`log(Bun.spawn(["/bin/sleep", "15"], { env: {}, stdio: ["ignore", "ignore", "ignore"] }).pid); deaf();`);
    expect(await make(s, {}, { startMs: 2000 }).run("", NO)).toMatchObject({ status: "failed", unstarted: true });
    // On macOS the real one starts nothing, so nobody looks for more.
    const [first, , second] = s.pids();
    await until("its end", () => (MAC ? [first!, second!] : s.pids()).every(gone), 5000);
    expect(s.pids()).toHaveLength(4);
  }, 20_000);
  test("it gets nothing of this program's environment", async () => {
    const names = JSON.parse((await run("done(JSON.stringify(Object.keys(process.env)));", {}, NO, { env: { MINE: "1" } })).value!) as string[];
    expect(names).toContain("MINE");
    expect(names.filter(n => !n.startsWith("BUN_JSC_") && !["MINE", "__CF_USER_TEXT_ENCODING"].includes(n))).toEqual([]);
  });
  test.if(!MAC)("the real one is held by bubblewrap, which is told its CPU time and little else, and its filter's file is closed", async () => {
    const e = new Engine(PROFILES.main, { program: ENGINE, cgroup: "none", spare: false });
    open.push(e);
    const { pid, pids } = await e.idle(), of = (p: number, file: string): string[] => readFileSync(`/proc/${p}/${file}`, "latin1").split("\0").filter(Boolean);
    expect([pids.length, pids[2]]).toEqual([3, pid]);
    expect(of(pid, "cmdline"), "five seconds more than the limit, which the host keeps").toEqual(["/engine", "cpu=35"]);
    const names = of(pids[0]!, "environ").map(v => v.split("=")[0]!), bus = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
    expect(names.sort()).toEqual(["PATH", ...bus.filter(n => process.env[n])].sort());
    const files = readdirSync("/proc/self/fd").map(f => { try { return readlinkSync("/proc/self/fd/" + f); } catch { return ""; } });
    expect(files.filter(f => f.includes(".bpf"))).toEqual([]);
  });
});

describe("limits and the clock", () => {
  test("limits must be numbers above 0 that fit each other", () => {
    for (const name of Object.keys(PROFILES.main))
      for (const v of [0, -1, NaN, Infinity]) expect(() => validate({ ...PROFILES.main, [name]: v }), `${name} ${v}`).toThrow(`the limit ${name} is missing or out of range`);
    for (const l of Object.values(PROFILES)) expect(validate(l)).toBe(l);
    const of = (memory: number, heap: number) => (): Limits => validate({ ...PROFILES.main, memory, heap });
    expect(of(64 * MB, 64 * MB), "a heap as large as all memory").not.toThrow();
    for (const bad of [of(64 * MB, 64 * MB + 1), of(64 * MB - 1, MB)]) expect(bad).toThrow("the memory limits are out of range");
  });
  test("a clock counts what lies outside its pauses, however they nest", () => {
    let now = 1000;
    const spy = spyOn(performance, "now").mockImplementation(() => now);
    try {
      const c = new Clock(), after = (ms: number): number => { now += ms; return c.wall; };
      expect(after(10)).toBe(10);
      c.resume();
      expect([c.isPaused, after(5)], "a resume too many does nothing").toEqual([false, 15]);
      c.pause();
      expect([c.isPaused, after(100)]).toEqual([true, 15]);
      c.pause();
      expect(after(100)).toBe(15);
      c.resume();
      expect([c.isPaused, after(100)]).toEqual([true, 15]);
      c.resume();
      expect([c.isPaused, after(7)]).toEqual([false, 22]);
      c.pause();
      now += 50;
      c.resume();
      expect(after(1)).toBe(23);
    } finally { spy.mockRestore(); }
  });
});

describe("the engine's file", () => {
  /** The headers of a program for this system that says it is this long. */
  function headers(length: number): Buffer {
    const b = Buffer.alloc(256);
    if (MAC) {
      b.write("cffaedfe", 0, "hex");
      b.writeUInt32LE(1, 16);
      b.writeUInt32LE(0x19, 32);
      b.writeUInt32LE(72, 36);
      b.writeBigUInt64LE(BigInt(length), 80);
    } else {
      b.write("\x7fELF", 0, "latin1");
      b.writeUInt16LE(process.arch === "x64" ? 0x3e : 0xb7, 18);
      b.writeBigUInt64LE(64n, 32);
      b.writeUInt16LE(56, 54);
      b.writeUInt16LE(1, 56);
      b.writeBigUInt64LE(BigInt(length), 96);
    }
    return b;
  }
  const said = (path: string): string | null => fault(path, false)?.replace(path + " ", "").replace(/\. This installs .*/, "") ?? null;
  test("is right when it is whole, to the byte, and made for this system", () => {
    const at = join(temp(), "engine"), write = (b: Buffer, length: number): void => { writeFileSync(at, b, { mode: 0o755 }); truncateSync(at, length); };
    write(headers(5000), 5000);
    expect(said(at)).toBeNull();
    truncateSync(at, 4999);
    expect(said(at)).toBe("is cut short: it has 4999 bytes of at least 5000");
    const other = headers(5000);
    if (MAC) other.write("cefaedfe", 0, "hex"); else other.writeUInt16LE(0x28, 18); // a 32-bit processor's
    write(other, 5000);
    expect(said(at)).toBe("isn't a program for this system");
    write(Buffer.from("MZ"), 5000);
    expect(said(at)).toBe("isn't a program for this system");
    write(Buffer.alloc(0), 0);
    expect(said(at), "an empty one").toBe("isn't a program for this system");
  });
  test("may be one that can be started and not read, but no pipe", () => {
    const folder = temp(), at = join(folder, "engine"), pipe = join(folder, "pipe");
    writeFileSync(at, "nobody can read this");
    chmod(at, 0o111);
    if (process.getuid!() !== 0) expect(said(at)).toBeNull(); // root reads everything
    expect(Bun.spawnSync(["mkfifo", "-m", "755", pipe], { env: { PATH: "/usr/bin:/bin" } }).exitCode).toBe(0);
    expect(said(pipe)).toBe("isn't a program");
  });
  test("says its length in a Mac's headers only by its segments, and only as many as it counts", () => {
    const b = Buffer.alloc(300), command = (at: number, kind: number, length: number): void => {
      b.writeUInt32LE(kind, at);
      b.writeUInt32LE(72, at + 4);
      b.writeBigUInt64LE(BigInt(length), at + 48);
    };
    b.write("cffaedfe", 0, "hex");
    b.writeUInt32LE(2, 16);
    command(32, 0x19, 500);
    command(104, 0x1b, 9000); // of another kind
    command(176, 0x19, 7000); // after the last
    expect(neededSize(b)).toBe(500);
    b.write("cefaedfe", 0, "hex");
    expect(neededSize(b), "another kind of file").toBe(0);
  });
});

test("a list of texts is read as JSON reads it, and everything else is refused", () => {
  // Every text of up to five of these, in brackets.
  const parts = ["[", "]", "{", "}", '"', "\\", ",", ":", "1", "null"], right = (s: string): unknown[] | null => {
    let v: unknown;
    try { v = JSON.parse(s); } catch { return null; }
    return Array.isArray(v) && v.length > 0 && v.length <= 2 && v.every(x => x === null || typeof x === "string") ? v : null;
  };
  let lists = 0;
  const wrong: string[] = [], look = (s: string, more: number): void => {
    const json = `[${s}]`, want = right(json);
    if (want) lists++;
    if (JSON.stringify(texts(json, 2)) !== JSON.stringify(want)) wrong.push(json);
    if (more > 0) for (const p of parts) look(s + p, more - 1);
  };
  look("", 5);
  expect(wrong).toEqual([]);
  expect(lists).toBeGreaterThan(50);
});

describe("what the loop and the log get of a run", () => {
  const agent = (script: string, limits: Partial<Limits> = {}, values: Record<string, string> = {}): ReturnType<typeof engine> => {
    const m = engine(limits, values, { program: standIn(script).program, bare: true, spare: false, cgroup: undefined });
    open.push(m.e);
    return m;
  };
  const last = (m: ReturnType<typeof engine>): Record<string, unknown> => { const { durationMs, ...rest } = m.events.at(-1)!.body; expect(durationMs).toBeNumber(); return rest; };
  test("a run that went well has no error, no limit and no word of a start that failed", async () => {
    const m = agent('ready(); job(); done("5", "ok", "", "3");'), r = await m.e.run("", NO);
    expect(r).toEqual({ status: "ok", value: "5", error: null, line: 0, limit: null, output: "", durationMs: r.durationMs });
    expect(m.types()).toEqual(["sandbox.run_started", "sandbox.run_completed"]);
    expect(last(m)).toEqual({ status: "ok" });
  });
  test("an error has its line, and its text stays as it is, whatever it speaks of", async () => {
    const m = agent('ready(); job(); done("5", "error", "Maximum CPU time limit of 9s, he said", "3");', {}, { "sandbox.MaxCPUTime": "30s" }), r = await m.e.run("", NO);
    expect(r).toMatchObject({ status: "error", value: null, error: "Maximum CPU time limit of 9s, he said", line: 3 });
    expect(m.types()).toEqual(["sandbox.run_started", "sandbox.run_completed"]);
    expect(last(m)).toEqual({ status: "error", error: r.error, line: 3 });
    expect(forModel(r)).toBe("Error at line 3: Maximum CPU time limit of 9s, he said");
    expect(forModel({ ...r, line: 0 })).toBe("Error: Maximum CPU time limit of 9s, he said");
  });
  test("a CPU limit is named as the user wrote it, and is an event of its own", async () => {
    const m = agent("ready(); job(); for (const t = performance.now(); performance.now() - t < 15_000;);", { cpuMs: 200 }, { "sandbox.MaxCPUTime": "0.2 of a second" }), r = await m.e.run("", NO);
    expect(r).toMatchObject({ status: "limit", limit: "sandbox.MaxCPUTime", error: "Maximum CPU time limit of 0.2 of a second exceeded." });
    expect(m.types()).toEqual(["sandbox.run_started", "sandbox.limit_exceeded", "sandbox.run_completed"]);
  });
  test("one that nothing could start says so", async () => {
    expect((await agent("process.exit(1);").e.run("", NO)).unstarted).toBe(true);
  });
  test("a call that goes on without its run has a word in the log, and one that ended has none", async () => {
    const CALL = 'ready(); job(); send("C", \'["stat"]\'); done(next()); next();', host = (answer: Promise<string>, then = (): void => {}): Host => (_m, _a, clock) => {
      clock.endMs = 100;
      clock.unheard = () => ({ left: "a lock" });
      setTimeout(then, 50);
      return answer;
    };
    const m = agent(CALL);
    expect((await m.e.run("", host(new Promise(() => {}), () => m.e.cancel()))).status).toBe("cancelled");
    expect(last(m)).toEqual({ status: "cancelled", error: "interrupted", line: 0, left: "a lock" });
    expect(m.types()).toEqual(["sandbox.run_started", "sandbox.run_completed"]);
    const well = agent(CALL);
    expect((await well.e.run("", host(Promise.resolve("{}")))).status).toBe("ok");
    expect(last(well)).toEqual({ status: "ok" });
  });
});
