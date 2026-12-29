import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { forModel, type AgentEngine } from "../../src/engine/agentengine.ts";
import { Clock, Engine, noScope, PROFILES, type Host, type Options } from "../../src/engine/engine.ts";
import { MB, texts } from "../../src/engine/wire.ts";
import { MARK } from "../../src/events/kin.ts";
import { limitNow } from "../../src/events/memorylimit.ts";
import { ENGINE, engine, files } from "../support/engine.ts";
import { until } from "../support/until.ts";

const open: AgentEngine[] = [];
const make = (...a: Parameters<typeof engine>): ReturnType<typeof engine> => { const m = engine(...a); open.push(m.e); return m; };
afterEach(() => { for (const e of open.splice(0)) e.close(); });

describe("AgentIsolateTest", () => {
  test("valuesOutputAndErrors", async () => {
    const { e, types } = make(), value = async (js: string): Promise<string | null> => (await e.run(js, files)).value;
    expect([await value("1 + 1"), await value("'hi'"), await value("({a:[1,2]})"), await value("undefined")]).toEqual(["2", "hi", '{"a":[1,2]}', null]);
    expect((await e.run("console.log('hello'); 3", files)).output).toBe("hello\n");
    const thrown = await e.run("const a = 1;\nconst b = 2;\nthrow new Error('boom');\n", files);
    expect([thrown.status, thrown.line]).toEqual(["error", 3]);
    expect(thrown.error).toContain("boom");
    expect(forModel(thrown)).toContain("Error at line 3");
    const syntax = await e.run("let x = ;", files);
    expect([syntax.status, syntax.line]).toEqual(["error", 1]);
    expect(types()).toContain("sandbox.run_started");
    expect(types()).toContain("sandbox.run_completed");
  });
  test("freshContextPerRunOnTheSameEngine", async () => {
    const { e } = make();
    expect((await e.run("globalThis.leftover = 1; leftover", files)).value).toBe("1");
    expect((await e.run("typeof leftover", files)).value).toBe("undefined");
  });
  test("noHostAccessBeyondApi", async () => {
    const { e } = make();
    for (const name of ["Java", "Polyglot", "Bun", "process", "require", "fetch"]) expect((await e.run("typeof " + name, files)).value, name).toBe("undefined");
    expect((await e.run("Object.isFrozen(api)", files)).value).toBe("true");
    expect((await e.run("api.readFile = () => 'x'; 'use strict'; (function(){'use strict'; api.x = 1})()", files)).status).toBe("error");
    expect((await e.run("new Worker('x')", files)).status).toBe("error");
  });
  test("cpuLimitTripsAndTheNextRunWorks", async () => {
    const { e, types } = make({ cpuMs: 1000 }, { "sandbox.MaxCPUTime": "1s" }), r = await e.run("while (true) {}", files);
    expect([r.status, r.limit, r.error]).toEqual(["limit", "sandbox.MaxCPUTime", "Maximum CPU time limit of 1s exceeded."]);
    expect(types()).toContain("sandbox.limit_exceeded");
    expect((await e.run("api.readFile('src/App.java').length > 0", files)).value).toBe("true");
  });
  // JavaScriptCore gives up on a slow pattern by itself; in a loop the limit ends it (product/differences.md).
  test("cpuLimitInsideRegexBacktrackingIsNamed", async () => {
    const { e } = make({ cpuMs: 1000 }), r = await e.run("for (;;) /^(a+)+\\1$/.test('a'.repeat(60) + '!')", files);
    expect([r.status, r.limit]).toEqual(["limit", "sandbox.MaxCPUTime"]);
    expect(r.error).toContain("CPU time");
    expect((await e.run("/^a+$/.test('a'.repeat(5000) + '!')", files)).status).toBe("ok");
  });
  test("heapLimitTripsAndTheNextRunWorks", async () => {
    const { e } = make({ heap: 64 * MB, memory: 256 * MB }), r = await e.run("const a = []; while (true) { a.push(new Array(100000).fill(1)); }", files);
    expect([r.status, r.limit]).toEqual(["limit", "sandbox.MaxHeapMemory"]);
    expect((await e.run("1 + 2", files)).value).toBe("3");
  });
  test("outputLimitTrips", async () => {
    const r = await make({ output: 1024 }).e.run("for (let i = 0; i < 1000; i++) console.log('x'.repeat(100));", files);
    expect(r.status).toBe("limit");
    expect(r.output.length).toBeLessThanOrEqual(2048);
  });
  test("what goes to the error stream counts apart, and stays in its place", async () => {
    const { e } = make({ output: 1000, errors: 500 }), many = (f: string, n: number): string => `for (let i = 0; i < ${n}; i++) ${f}('x'.repeat(99));`;
    for (const f of ["console.error", "console.warn", "printErr"]) {
      const both = await e.run(many("console.log", 10) + many(f, 5) + "'fine'", files);
      expect([f, both.status, both.value, both.output.length]).toEqual([f, "ok", "fine", 1500]);
      expect(await e.run(many(f, 6), files)).toMatchObject({ status: "limit", limit: "sandbox.MaxErrorStreamSize", error: "Maximum error stream size of 500 exceeded." });
    }
    for (const f of ["print", "console.info", "console.debug", "console.dir"])
      expect(await e.run(many(f, 5) + many("console.log", 6), files)).toMatchObject({ status: "limit", limit: "sandbox.MaxOutputStreamSize", error: "Maximum output stream size of 1000 exceeded." });
    expect((await e.run("console.log('a'); console.error('b'); console.log('c'); console.warn('d\\ud800\\ufffd')", files)).output).toBe("a\nb\nc\nd?\ufffd\n");
  });
  test("wallClockCancelsAndTheNextRunWorks", async () => {
    const { e, events } = make({ wallMs: 1000 }), t0 = performance.now(), r = await e.run("while (true) {}", files);
    expect([r.status, r.limit]).toEqual(["cancelled", "wallClock"]);
    expect(performance.now() - t0).toBeLessThan(8000);
    expect(events.some(x => x.type === "sandbox.watchdog" && x.body["step"] === "context_close")).toBe(true);
    expect((await e.run("1", files)).status).toBe("ok");
  });
  test("permissionWaitsDoNotCountTowardTheWallClock", async () => {
    const slow: Host = async (_, __, clock) => {
      clock.pause();
      await Bun.sleep(700);
      clock.resume();
      return '{"value":"x"}';
    };
    expect((await make({ wallMs: 1000 }).e.run("api.readFile('src/App.java'); api.readFile('src/App.java'); 'done'", slow)).value).toBe("done");
  });
});

describe("WatchdogTest", () => {
  test("pausedTimeIsNotCounted", async () => {
    const start = performance.now(), c = new Clock();
    c.pause();
    c.pause();
    const paused = performance.now();
    await Bun.sleep(150);
    const slept = performance.now() - paused;
    c.resume();
    expect(c.isPaused).toBe(true);
    c.resume();
    expect(c.isPaused).toBe(false);
    expect(c.wall, "all the time but what lies between the pause and the resume").toBeLessThanOrEqual(performance.now() - start - slept);
  });
});

// What the original tests through its agents, hooks and functions, or not at all.
describe("what a block starts with", () => {
  const calls = (): { host: Host; seen: string[] } => {
    const seen: string[] = [];
    return { seen, host: (m, a) => { seen.push(m + " " + a.join()); return '{"value":"{}"}'; } };
  };
  test("helpers are there, and run once even when the block declares a built-in's name", async () => {
    const { e } = make(), { host, seen } = calls();
    e.helpers = "api.stat('from helpers'); const Set = 'mine'; function twice(n) { return 2 * n; }";
    expect((await e.run("const Map = 1; [twice(4), Set, Map].join()", host)).value).toBe("8,mine,1");
    expect(seen).toEqual(["stat from helpers"]);
  });
  test("a mistake in the helpers, and a limit in them, say where it was", async () => {
    const { e } = make({ cpuMs: 1000 });
    e.helpers = "null.x";
    const r = await e.run("1", files);
    expect([r.status, r.line]).toEqual(["error", 0]);
    expect(r.error).toStartWith("in the agent's helpers.js: TypeError");
    e.helpers = "for (;;);";
    expect((await e.run("1", files)).error).toBe("in the agent's helpers.js: Maximum CPU time limit of 1s exceeded.");
  });
  test("a skill's broken helpers don't stop the block", async () => {
    const { e } = make();
    e.skillHelpers = () => [{ name: "bad", code: "nope()" }, { name: "good", code: "const fromSkill = 5" }];
    const r = await e.run("fromSkill", files);
    expect(r.value).toBe("5");
    expect(r.output).toStartWith("[the skill bad's helpers.js failed: ReferenceError");
  });
  test("saved functions load when used, and a broken one fails only then", async () => {
    const { e } = make();
    e.functions = () => [{ name: "add", code: "// Adds\nfunction add(a, b) { return a + b; }" }, { name: "bad", code: "function bad( {" }];
    expect((await e.run("fn.add(1, 2)", files)).value).toBe("3");
    expect((await e.run("fn.bad()", files)).error).toContain("fn.bad failed to load: ");
    expect((await e.run("fn.nope()", files)).error).toContain("there is no fn.nope; api.functions() lists the saved ones");
    e.functions = () => { throw new Error("the folder is gone"); };
    expect((await e.run("1", files)).value).toBe("1");
  });
  test("an error in a function that isn't the block's names the block's line", async () => {
    const { e } = make(), at = async (js: string): Promise<number> => (await e.run(js, files)).line;
    e.functions = () => [{ name: "parse", code: "// Parses\nfunction parse(s) {\n  return JSON.parse(s);\n}" },
      { name: "wrong", code: "// Fails\nfunction wrong() {\n\n\n  return null.x;\n}" }, { name: "made", code: "// Makes\nfunction made() {\n  return new Function('a b');\n}" }];
    e.helpers = "\n\n\n\n\n\n\n\nfunction helped(s) { return JSON.parse(s); }";
    const five = "const a = 1;\n".replace("a", "a1") + [2, 3, 4, 5].map(n => `const a${n} = 1;\n`).join("");
    for (const call of ["fn.parse('#');", "fn.wrong();", "fn.made();", "helped('#');", "JSON.parse('#');", "[1].map(() => fn.parse('{'));"])
      expect(await at(five + call), call).toBe(6);
    expect(await at("const go = () => fn.parse('#');\n\ngo();"), "where the block's own function calls it").toBe(1);
    expect([await at("let a;\n\nlet b = ;"), await at("let a;\nlet b;\nlet a;"), await at("\nthrow new SyntaxError('mine')")]).toEqual([3, 3, 2]);
  });
  test("a promise that fails is the block's error when it is its result", async () => {
    const { e } = make(), run = (js: string): ReturnType<typeof e.run> => e.run(js, files);
    expect(await run("async function main() {\n  throw new Error('lost');\n}\nmain();")).toMatchObject({ status: "error", error: "Error: lost", line: 2 });
    expect(await run("(async () => {\n  await null;\n  null.x;\n})()")).toMatchObject({ status: "error", error: expect.stringContaining("TypeError") });
    expect(await run("Promise.reject('no')")).toMatchObject({ status: "error", error: "no", line: 0 });
    expect(await run("Promise.reject(1).catch(() => 2)")).toMatchObject({ status: "ok" });
    for (const caught of ["const p = Promise.reject(1); p.catch(() => {}); p", "const p = (async () => { null.x })(); (async () => { try { await p } catch {} })(); p"])
      expect(await run(caught), "the code took care of it").toMatchObject({ status: "ok", value: "{}" });
    expect(await run("const p = Promise.reject(new Error('one')); p.then(() => 1); p"), "a taker that doesn't catch it").toMatchObject({ status: "error", error: "Error: one" });
    expect(await run("console.log('x'); Promise.reject(2); Promise.reject(3)"), "only the result's counts").toMatchObject({ error: "3", output: "x\n" });
    expect(await run("(async () => 5)()")).toMatchObject({ status: "ok", value: "{}" });
    expect(await run("new Proxy(Promise.resolve(1), {get() { throw 1; }}); 7")).toMatchObject({ status: "ok", value: "7" });
  });
  test("a block that only parses doesn't run", async () => {
    const { e } = make();
    expect(await e.check("while (true) {}")).toBeNull();
    expect(await e.check("let a;\nlet b = ;")).toEqual({ error: expect.stringContaining("SyntaxError"), line: 2 });
  });
  test("Esc ends a run, and one that waits for the host", async () => {
    const { e } = make();
    for (const js of ["for (;;);", "api.stat('x')"]) {
      setTimeout(() => e.cancel(), 100);
      const r = await e.run(js, () => new Promise<string>(() => {}));
      expect([r.status, r.error]).toEqual(["cancelled", "interrupted"]);
    }
  });
});

/**
 * The engines that are there: on Linux those that this program started, by the mark that bubblewrap gets for each, on macOS all that run this file. Not by
 * pgrep, which finds the pgrep of a test that runs beside it.
 */
const running = (): string[] => {
  const own = realpathSync(ENGINE), engine = (args: string): boolean => process.platform === "linux" ? args.includes(MARK) : args.startsWith(own);
  return Bun.spawnSync(["/bin/ps", "-axww", "-o", "pid=,args="], { env: {} }).stdout.toString().split("\n").map(l => /^\s*(\d+) (.*)$/.exec(l)).filter(m => m && engine(m[2]!)).map(m => m![1]!);
};
/** Runs a script that owns the whole worker. */
const owned = async (code: string, limits = {}, o: Options = {}, host: Host = files): Promise<Awaited<ReturnType<Engine["run"]>>> => {
  const e = new Engine({ ...PROFILES.main, ...limits }, { program: ENGINE, cgroup: "none", owned: true, ...o });
  try { return await e.run(code, host); }
  finally { e.close(); }
};
const RAW = "const raw = (k, s) => { const b = Buffer.alloc(5 + s.length); b.writeUInt32LE(s.length, 0); b[4] = k; b.write(s, 5, 'latin1'); for (let at = 0; at < b.length;) at += writeSync(1, b, at); }; ";

describe("the host's side", () => {
  test("answers and arguments aren't kept until the run ends", async () => {
    const { e } = make(), big = JSON.stringify({ value: "x".repeat(MB) });
    Bun.gc(true);
    const before = process.memoryUsage().rss, r = await e.run("let n = 0; for (let i = 0; i < 1000; i++) n += api.readFile('x'.repeat(200000)).length; n", () => big);
    expect(r.value).toBe(String(1000 * MB));
    expect((process.memoryUsage().rss - before) / MB).toBeLessThan(400);
  }, 60_000);
  test("a run after close starts nothing", async () => {
    const { e } = make();
    e.close();
    expect(await e.run("1", files)).toMatchObject({ status: "failed", error: "this agent's isolate was stopped; start a new one" });
  });
  test("nothing is left of engines closed or cancelled while they start", async () => {
    const before = new Set(running());
    const there = new Engine(PROFILES.main, { program: ENGINE, cgroup: "none" }), { pids } = await there.idle();
    expect(running().filter(p => !before.has(p)), "one that is there is found").toContain(String(pids[0]));
    there.close();
    for (let i = 0; i < 25; i++) {
      const { e } = make(), r = e.run("for (;;);", files);
      await Bun.sleep(i);
      e.close();
      expect((await r).status).toBe("cancelled");
    }
    // One that is closed while it starts ends once it has started, which takes its time on a busy machine. Not as long as the 15 seconds after which one that
    // hangs in its start is ended anyway.
    let left: string[] = [];
    await until(() => "the end of the engines " + left.join(", "), () => (left = running().filter(p => !before.has(p))).length === 0, 10_000);
  }, 40_000);
  test("a process that never says it is ready is given up", async () => {
    const e = new Engine(PROFILES.main, { program: Bun.which("cat")!, bare: true, startMs: 300 }), t0 = performance.now();
    expect(await e.run("1", files)).toMatchObject({ status: "failed", error: expect.stringContaining("the engine's process did not start. If this goes on, ") });
    expect(performance.now() - t0).toBeLessThan(3000);
    e.close();
  });
  test("where no code can run, nothing is said of its memory", async () => {
    const said: string[] = [], run = async (o: Options): Promise<void> => {
      const e = new Engine(PROFILES.main, { program: ENGINE, spare: false, scopeProgram: "/no/such/program", onNotice: n => { said.push(n); }, ...o });
      try { await e.run("1", files); } finally { e.close(); }
    };
    await run({ without: "bubblewrap is not installed" });
    expect(said).toEqual([]);
    await run({});
    if (process.platform === "linux") expect(said).toEqual([noScope(limitNow())]);
  });
  test("a call ends when its engine has died, also while the clock stands still", async () => {
    let aborted = false;
    const r = await owned(RAW + "raw(67, '[\"stat\",\"a\"]'); Bun.sleepSync(100); process.exit(3)", {}, {}, (_m, _a, clock, signal) => {
      clock.pause();
      signal.onabort = () => { aborted = true; };
      return new Promise(() => {});
    });
    expect([r.status === "ok", aborted]).toEqual([false, true]);
  });
  test("memory that could be shared counts, and so do threads", async () => {
    if (process.platform !== "linux") return;
    const shared = `const {dlopen, FFIType: T, toBuffer} = require('bun:ffi'); const c = dlopen('libc.so.6', {mmap: {args: [T.u64, T.u64, T.i32, T.i32, T.i32, T.i64], returns: T.u64}}).symbols;
      const n = 600 * 1048576, b = toBuffer(Number(c.mmap(0, n, 3, 0x21, -1, 0)), 0, n); b.fill(1); const t = performance.now(); while (performance.now() - t < 500); return 'kept';`;
    expect(await owned(shared)).toMatchObject({ status: "limit", limit: "sandbox.MaxHeapMemory" });
    const threads = `const {dlopen, FFIType: T, ptr} = require('bun:ffi'); const c = dlopen('libc.so.6', {sleep: {args: [T.u32], returns: T.u32},
      pthread_create: {args: [T.ptr, T.ptr, T.ptr, T.ptr], returns: T.i32}}).symbols; const id = new BigUint64Array(1), n = new Uint32Array([5]);
      for (let i = 0; i < 100; i++) c.pthread_create(ptr(id), null, c.sleep.ptr, 5); const t = performance.now(); while (performance.now() - t < 2000); return 'kept';`;
    expect(await owned(threads, { heap: 1500 * MB, memory: 1900 * MB })).toMatchObject({ status: "failed", limit: "", error: "the engine's process started more than 64 threads and was stopped" });
  });
  // macOS hardly counts memory that a program gave back and took again: of the 180 MB in the second round it counts about 90.
  test("memory that a script takes once more after a pause counts too", async () => {
    const held: string[] = [], code = `const hold = n => { const a = []; for (let i = 0; i < n; i++) a.push(new Array(131072).fill(1.5)); return a.length; };
      api.stat(String(hold(90)));
      for (let i = 0; i < 16; i++) { for (let k = 0; k < 40; k++) new Uint8Array(262144); api.stat("pause"); }
      api.stat(String(hold(180)));`;
    const { e } = make({ heap: 160 * MB, memory: 190 * MB }), r = await e.run(code, async (_m, [n]) => { held.push(n!); await Bun.sleep(100); return '{"value":"{}"}'; });
    // Room for what the pauses leave to the collector: it is the second time that has to be too much.
    expect(held.slice(0, 17), "what is allowed is").toEqual(["90", ...Array<string>(16).fill("pause")]);
    expect(r).toMatchObject({ status: "limit", limit: expect.stringMatching(/^(sandbox\.MaxHeapMemory|engine\.MaxIsolateMemory)$/) });
  }, 20_000);
  test("a script that makes a frame too large gets an error it can catch", async () => {
    const r = await make().e.run("try { api.writeFile('a', '\\x01'.repeat(12 * 1048576)) } catch (e) { e.message }", files);
    expect(r.value).toBe("the arguments of this api call are too large");
  });
  test("a list of texts, and nothing else", () => {
    for (const ok of ['["a"]', '["a",null,"b\\"c","\\\\"]', "[null]", '["\\u0041, ]["]']) expect(texts(ok, 8), ok).toEqual(JSON.parse(ok));
    for (const bad of ["[]", "[1]", "[{}]", '["a"', '["a",]', '["a"]x', '["a" ]', '"a"', "", "[", "]", "[[]]", '["a"]]', '["\\"]', '["\n"]', '["a","b","c"]'])
      expect(texts(bad, 2), bad).toBeNull();
  });
});

describe("names of built-ins in agent code", () => {
  test.each([
    ["const Map = 1; let {Set, Promise: Date} = {Set: 2, Promise: 3}; [Map, Set, Date].join()", "1,2,3"],
    ["if (true) { function Set() { return 5; } } Set()", "5"], ["eval('var Map = 1'); Map", "1"], ["const M\\u0061p = 1; Map", "1"],
    ["const {a = 1, /* b */ Map = 2} = {}; Map", "2"], ["const /*c*/ Map = 1; Map", "1"], ["globalThis.Map = 7; Map", "7"], ["let Map\n(1)\nMap = 3; Map", "3"],
    ["function Error() {} class Array {}; typeof Array", "function"], ["Math.max(1, new Map([[1, 2]]).get(1))", "2"], ["var String = 5; String", "5"], ["let api = 1; api", "1"], ["const fn = 3; fn", "3"],
  ])("%s", async (js, want) => expect(await make().e.run(js, files)).toMatchObject({ status: "ok", value: want }));
  test("code runs once", async () => {
    const seen: string[] = [];
    await make().e.run("api.stat('x'); ({a: 1, Map}); const JSONs = [Map]; JSONs.length", (m) => { seen.push(m); return '{"value":"{}"}'; });
    expect(seen).toEqual(["stat"]);
  });
  test("an error with an odd line keeps its message", async () => {
    expect(await make().e.run("const e = new SyntaxError('x'); e.line = 1.5; throw e", files)).toMatchObject({ status: "error", error: "SyntaxError: x" });
  });
});
