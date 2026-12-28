// One session is open in one program at a time: two would share its turns, checkpoints, log and state, and /undo in one would write the other's text.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { find, save, type SessionState } from "../../src/agent/sessionstate.ts";
import { Checkpoints } from "../../src/host/checkpoints.ts";
import { EventBus } from "../../src/events/bus.ts";
import { pathFor, SessionLog } from "../../src/events/sessionlog.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { Cli } from "../cli/help.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { js, open } from "./opened.ts";

afterEach(cleanUp);
const PROGRAM = join(import.meta.dir, "../../bin/here/jharness"), TAKEN = /^session s-\S+ is open in another jharness; close it there, or go on from a copy of it with --fork s-\S+$/;
const resumed = async (home: string, ws: string, fork = false) => ({ state: await find(home, ws, "last"), fork });

describe("a session that is open", () => {
  test("isn't opened a second time, but forked", async () => {
    const tmp = temp(), first = await open({ tmp, replies: ["hello"] });
    await first.turn("hi");
    const at = [first.home, first.root] as const, again = async (fork = false) => open({ tmp, replies: ["more"], resume: await resumed(...at, fork) });
    await expect(again(), "a new session has it from its start").rejects.toThrow(TAKEN);
    await using copy = await again(true);
    expect(copy.session.id).not.toBe(first.session.id);
    await expect(open({ tmp, resume: { state: (await find(...at, copy.session.id)), fork: false } }), "a fork too").rejects.toThrow(TAKEN);
    await first.close();
    await using later = await open({ tmp, replies: ["more"], resume: { state: await find(...at, first.session.id), fork: false } });
    expect(await later.turn("go on")).toMatchObject({ stopReason: "done" });
    // What was refused left the log as it was.
    expect(readFileSync(first.session.logPath, "utf8").split("\n").filter(l => l.includes('"type":"session.started"'))).toHaveLength(2);
  });
  test("goes on from what the program that had it saved last", async () => {
    const tmp = temp(), a = await open({ tmp, replies: ["one", "two"] });
    await a.turn("first");
    const early = await resumed(a.home, a.root);
    await a.turn("second");
    await a.close();
    await using b = await open({ tmp, resume: early, replies: ["three"] });
    expect(b.loop.conversation.map(m => m.content), "not from what was read before it closed").toEqual(["first", "one", "second", "two"]);
    await b.turn("third");
    expect((await find(b.home, b.root, "last")).turn).toBe(3);
  });
  test("saves nothing any more once it is closed", async () => {
    const s = await open({ replies: ["one"] });
    await s.turn("hi");
    await s.close();
    const state = await find(s.home, s.root, "last") as SessionState;
    await save({ ...state, turn: 9 }, s.home, s.root);
    await s.loop.saveState();
    expect((await find(s.home, s.root, "last")).turn, "it may be another program's by now").toBe(9);
  });
  test("a file system without locks gets a notice, and the session", async () => {
    const real = SessionLog.lock;
    SessionLog.lock = () => "unsupported";
    try {
      await using s = await open({ replies: ["one"] });
      expect(s.session.takeStartNotices().join("\n")).toContain("can't be locked");
      expect(await s.turn("hi")).toMatchObject({ stopReason: "done" });
    } finally { SessionLog.lock = real; }
  });
  test("of a program that was killed is free at once, whatever it left running", async () => {
    const c = new Cli(), SPIN = js("api.tool('nap', {op: 'x', background: true}); while (true) {}"), at = (...args: string[]): string[] => ["--home", c.home, "--cwd", c.ws, ...args];
    await TrustStore.load(c.home).record(c.ws, true);
    c.settings({ permissions: { mode: "auto" } });
    file(join(c.home, ".jharness/tools/nap.json"), '{"description": "naps", "executable": "sleep", "proxy": "none", "operations": {"x": {"args": ["20"]}}}');
    expect(await c.run("--replay", c.replay("Hello."), "-p", "hi")).toBe(0);
    const { session: id } = await find(c.home, c.ws, "last"), say = c.replay("Again.");
    const run = (...args: string[]) => { const p = Bun.spawnSync([PROGRAM, ...at(...args)], { env: { PATH: process.env["PATH"]! } }); return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() }; };
    const first = Bun.spawn([PROGRAM, ...at("--replay", c.replay(SPIN), "--resume", "-p", "spin")], { env: { PATH: process.env["PATH"]! }, stdio: ["ignore", "ignore", "ignore"] });
    try {
      await until("the first program's block and its process", () => c.logged("process.started").some(e => /(^|\/)sleep$/.test(String(e["executable"]))));
      const log = readFileSync(pathFor(c.home, c.ws, id), "utf8").split("\n").filter(l => l.includes("session.started")).length;
      for (const ref of [["--resume"], ["--resume", "last"], ["--resume", id]]) {
        const { code, err } = run("--replay", say, ...ref, "-p", "x");
        expect(code, err).toBe(2);
        expect(err).toContain(`jharness: session ${id} is open in another jharness; close it there, or go on from a copy of it with --fork ${id}`);
      }
      expect(readFileSync(pathFor(c.home, c.ws, id), "utf8").split("\n").filter(l => l.includes("session.started"))).toHaveLength(log);
      expect(run("--replay", say, "--fork", id, "-p", "x")).toMatchObject({ code: 0 });
      first.kill("SIGKILL");
      await first.exited;
      expect(run("--replay", say, "--resume", id, "-p", "x")).toMatchObject({ code: 0, out: "Again.\n" });
    } finally { first.kill("SIGKILL"); await first.exited; }
  }, 30_000);
});
describe("Checkpoints", () => {
  test("a saved copy never takes the place of one that is there", async () => {
    const tmp = temp(), ws = dir(tmp, "ws"), root = join(tmp, "home/.jharness/checkpoints/p/s-two"), bus = new EventBus("s-two"), of = (): Checkpoints => new Checkpoints(root, ws, bus, () => ({ agent: "main", turn: 1 }));
    // Two that know nothing of each other, as 0.0.4 and this program would be.
    const [a, b] = [of(), of()], fa = file(join(ws, "a.txt"), "A's text\n"), fb = file(join(ws, "b.txt"), "B's text\n");
    await a.beforeChange(1, fa, "a.txt");
    await b.beforeChange(1, fb, "b.txt");
    writeFileSync(fa, "new a");
    writeFileSync(fb, "new b");
    await a.afterChange(1, fa);
    await a.restore(0, true);
    await b.restore(0, true);
    expect([readFileSync(fa, "utf8"), readFileSync(fb, "utf8")]).toEqual(["A's text\n", "B's text\n"]);
    expect(existsSync(root)).toBeTrue();
  });
});
