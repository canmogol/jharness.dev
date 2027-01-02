// A run that ends while its call is under way: nothing goes on in its name, no file is half changed, and /undo has what was done and nothing else.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, rmSync, symlinkSync, renameSync, writeFileSync } from "node:fs";
import { Clock } from "../../src/engine/engine.ts";
import type { ApiServices, Subagents } from "../../src/host/apiservices.ts";
import { MAX_DELETE_FOLDERS } from "../../src/host/api/files.ts";
import { Cancel } from "../../src/events/cancel.ts";
import { Folder } from "../../src/events/safefs.ts";
import { browserMessage, message, type Checkpoints } from "../../src/host/checkpoints.ts";
import { lock } from "../../src/host/filelocks.ts";
import { hostApi } from "../../src/host/hostapi.ts";
import type { Planning } from "../../src/host/planning.ts";
import { PlanState } from "../../src/agent/planstate.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { allow, PermissionEngine, type Mode, type Reply } from "../../src/security/permissions.ts";
import { isThere, text } from "../support/files.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { cleanUp } from "../support/help.ts";

setDefaultTimeout(60_000);
let fx: Fixture, cp: Checkpoints;
beforeEach(async () => { fx = await Fixture.create(); cp = fx.checkpoints(); });
afterEach(() => { fx.close(); cleanUp(); });
type Answer = { value?: string; error?: string };
const call = async (s: ApiServices, stop: AbortController, method: string, ...args: (string | null)[]): Promise<Answer> =>
  JSON.parse(await hostApi(s)(method, args, new Clock(), stop.signal)) as Answer;
const read = (p: string): string | null => isThere(fx.path(p)) ? text(fx.path(p)) : null;
/** Does something right after a file was saved for /undo, which is right before it is changed. */
const onSaved = (f: (path: string) => void): void => fx.bus.subscribe(e => { if (e.type === "checkpoint.saved") f(e.body["path"] as string); });

describe("Esc between the steps of a change", () => {
  test("a write, an edit and a deletion that didn't begin change nothing, and leave /undo nothing", async () => {
    for (const [method, ...args] of [["writeFile", "a.txt", "agent"], ["editFile", "a.txt", "user", "agent"], ["deleteFile", "a.txt"], ["moveFile", "a.txt",
      "b.txt"]] as const) {
      const stop = new AbortController(), own = fx.checkpoints();
      let on = true;
      onSaved(() => { if (on) stop.abort(); });
      fx.write("a.txt", "the user's");
      expect((await call(fx.services(undefined, { checkpoints: own }), stop, method, ...args)).error, method).toBe("interrupted");
      on = false;
      expect([read("a.txt"), read("b.txt")], method).toEqual(["the user's", null]);
      // A forced undo would put the copy over what the user wrote since.
      fx.write("a.txt", "the user's, later");
      expect((await own.restore(0, true)).restored, method).toEqual([]);
      expect(read("a.txt"), method).toBe("the user's, later");
    }
  });
  test("a write that is refused leaves /undo nothing either", async () => {
    fx.write("d/a.txt", "one");
    onSaved(() => { renameSync(fx.path("d"), fx.path("was")); symlinkSync("was", fx.path("d")); });
    expect((await call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "writeFile", "d/a.txt",
      "agent")).error).toContain("nothing was written");
    expect((await cp.restore(0, true)).restored).toEqual([]);
    expect(read("was/a.txt")).toBe("one");
  });
  test("a move whose target is written is finished", async () => {
    const stop = new AbortController();
    fx.write("a.txt", "x");
    onSaved(p => { if (p === "a.txt") stop.abort(); });
    expect((await call(fx.services(undefined, { checkpoints: cp }), stop, "moveFile", "a.txt", "b.txt")).value).toBe('{"from":"a.txt","to":"b.txt","bytes":1}');
    expect([read("a.txt"), read("b.txt")]).toEqual([null, "x"]);
  });
  test("a folder's folders stay from the next one on", async () => {
    for (let i = 0; i < 400; i++) mkdirSync(fx.path(`many/${i}/x`), { recursive: true });
    const stop = new AbortController(), gate = new Asked(() => { setTimeout(() => stop.abort(), 3); return true; });
    expect((await call(fx.services(gate), stop, "deleteFolder", "many")).error).toBe("interrupted");
    const left = readdirSync(fx.path("many")).length;
    expect(left).toBeGreaterThan(0);
    await Bun.sleep(100);
    expect(readdirSync(fx.path("many")).length).toBe(left);
  });
  test("a folder with too many folders is refused before anyone is asked", async () => {
    for (let i = 0; i < MAX_DELETE_FOLDERS; i++) mkdirSync(fx.path("many/" + i), { recursive: true });
    const no = new Asked();
    expect((await call(fx.services(no), new AbortController(), "deleteFolder", "many")).error).toBe("many has more than 10000 folders; delete smaller ones");
    expect(no.ops).toEqual([]);
  });

  /** Wherever Esc comes, the files are as before or as asked, nothing changes once the call has ended, and /undo gives back what was. */
  test("at every wait", async () => {
    const CALLS: [string[], (string | null)[][]][] = [[["writeFile", "a.txt", "new"], [["old", null], ["new", null]]], [["editFile", "a.txt", "old", "new"],
      [["old", null], ["new", null]]],
      [["moveFile", "a.txt", "b.txt"], [["old", null], [null, "old"]]], [["deleteFile", "a.txt"], [["old", null], [null, null]]]];
    for (const [[method, ...args], fine] of CALLS) {
      let ended = false, stops = 0;
      for (let n = 0; !ended; n++) {
        const stop = new AbortController(), own = fx.checkpoints();
        fx.write("a.txt", "old");
        if (isThere(fx.path("b.txt"))) await call(fx.services(), new AbortController(), "deleteFile", "b.txt");
        const r = call(fx.services(undefined, { checkpoints: own }), stop, method!, ...args).then(a => { ended = true; return a; });
        // After n turns of the queue of promises, each a place where the call may wait.
        for (let i = 0; i < n && !ended; i++) await Promise.resolve();
        const before: boolean = ended;
        stop.abort();
        const answer = await r, now = [read("a.txt"), read("b.txt")], where = `${method} after ${n}: ${JSON.stringify(answer)}`;
        ended = before;
        if (!before) stops++;
        expect(fine, where).toContainEqual(now);
        // Changed says so, and so does unchanged.
        expect(JSON.stringify(now) === JSON.stringify(fine[1]), where).toBe(answer.error === undefined);
        await Bun.sleep(0);
        expect([read("a.txt"), read("b.txt")], where).toEqual(now);
        expect((await own.restore(0, false)).done, where).toBe(true);
        expect([read("a.txt"), read("b.txt")], where).toEqual(["old", null]);
        if (n > 2000) throw new Error("it never ends");
      }
      expect(stops, method).toBeGreaterThan(5);
    }
  });
  test("before the question: nobody is asked, and no hook runs", async () => {
    const no = new Asked(), seen: string[] = [], hooks = { preTool: async () => { seen.push("pre"); return null; }, postTool: async () => { seen.push("post");
      } }, stop = new AbortController();
    stop.abort();
    expect((await call(fx.services(no, { hooks }), stop, "readContext")).error).toBe("interrupted");
    expect((await call(fx.services(no), stop, "readContext")).error).toBe("interrupted");
    expect([no.ops, seen]).toEqual([[], []]);
  });
  test("between the yes and the body", async () => {
    const stop = new AbortController(), ran: string[] = [];
    fx.bus.subscribe(e => { if (e.type === "permission.decided") stop.abort(); });
    const planning = { commands: () => { ran.push("commands"); return "[]"; } } as unknown as Planning;
    expect((await call(fx.services(undefined, { planning }), stop, "commands")).error).toBe("interrupted");
    expect(ran).toEqual([]);
  });
  test("in the body: no hook runs after it", async () => {
    const stop = new AbortController(), seen: string[] = [], hooks = { preTool: async () => null, postTool: async () => { seen.push("post"); } };
    const planning = { commands: () => { stop.abort(); return "[]"; } } as unknown as Planning;
    await call(fx.services(undefined, { planning, hooks }), stop, "commands");
    expect(seen).toEqual([]);
  });
});

describe("a file that another agent is changing", () => {
  const on = new AbortController().signal;
  test("is waited for by every change of it", async () => {
    const CALLS = [["a.txt", "writeFile", "a.txt", "new"], ["a.txt", "editFile", "a.txt", "old", "new"], ["a.txt", "deleteFile", "a.txt"], ["a.txt", "moveFile",
      "a.txt", "b.txt"],
      ["b.txt", "moveFile", "a.txt", "b.txt"], ["d/x.txt", "deleteFolder", "d"]] as const;
    for (const [held, method, ...args] of CALLS) {
      fx.write("a.txt", "old");
      fx.write("d/x.txt", "x");
      if (read("b.txt") !== null) rmSync(fx.path("b.txt"));
      const letGo = await lock([fx.path(held)], on), state = (): unknown => [read("a.txt"), read("b.txt"), read("d/x.txt")], before = state(),
        from = fx.events.length;
      let ended = false;
      const r = call(fx.services(undefined, { checkpoints: fx.checkpoints() }), new AbortController(), method, ...args).then(a => { ended = true; return a; });
      while (!fx.events.slice(from).some(e => e.type === "permission.decided")) await Bun.sleep(1);
      await Bun.sleep(60);
      expect([ended, state()], `${method}, ${held} held`).toEqual([false, before]);
      letGo();
      expect((await r).error, method).toBeUndefined();
      expect(state(), method).not.toEqual(before);
    }
  });
  test("isn't waited for once the run is over, by Esc or by the wall clock", async () => {
    fx.write("a.txt", "old");
    const letGo = await lock([fx.path("a.txt")], on), stop = new AbortController(), s = fx.services();
    setTimeout(() => stop.abort(), 50);
    expect((await call(s, stop, "writeFile", "a.txt", "new")).error).toBe("interrupted");
    fx.engine({ wallClock: "1s" });
    const from = performance.now(), r = await fx.run("api.writeFile('a.txt', 'new')");
    expect(r.error).toContain("wall-clock");
    expect(performance.now() - from).toBeLessThan(5000);
    letGo();
    await Bun.sleep(20);
    expect(read("a.txt")).toBe("old");
    expect((await call(s, new AbortController(), "writeFile", "a.txt", "new")).error).toBeUndefined();
  });
});

describe("a file swapped right after it was written", () => {
  for (const [how, now, says] of [["another file", "another program's",
    "the text written couldn't be put there again (something else has the name now, left as it is)"],
    ["a link", "agent", "the text written was put there again"]] as const) test(`keeps its old text for /undo: ${how}`, async () => {
    fx.write("k.txt", "PRECIOUS");
    const rename = Folder.prototype.rename;
    let once = true;
    Folder.prototype.rename = function (a: string, b: string): void {
      rename.call(this, a, b);
      if (!once || b !== "k.txt") return;
      once = false;
      renameSync(fx.path("k.txt"), fx.path("moved"));
      if (how === "a link") symlinkSync("/etc/hostname", fx.path("k.txt"));
      else fx.write("k.txt", now);
    };
    try {
      const { error } = await call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "writeFile", "k.txt", "agent");
      expect(error).toContain("k.txt was changed by someone else while it was written");
      expect(error).toContain(says);
      expect(error).not.toMatch(/old text|nothing was written/);
    } finally { Folder.prototype.rename = rename; }
    expect(read("k.txt")).toBe(now);
    expect((await cp.restore(0, true)).restored).toEqual(["k.txt"]);
    expect(read("k.txt")).toBe("PRECIOUS");
  });
});

test("a folder that can't be made is named with its path, as in the original", async () => {
  mkdirSync(fx.path("ro"));
  chmodSync(fx.path("ro"), 0o500);
  expect((await call(fx.services(), new AbortController(), "writeFile", "ro/er/c.js", "x")).error).toBe(`AccessDeniedException: ${fx.path("ro/er")}`);
});

test("a text over 10 MB is refused before anyone is asked", async () => {
  const no = new Asked(), max = 10 << 20;
  for (const s of ["x".repeat(max + 1), "é".repeat(max / 2) + "x"])
    expect((await call(fx.services(no), new AbortController(), "writeFile", "a.txt", s)).error).toBe(`content is ${max + 1} bytes; the limit is ${max}`);
  expect(no.ops).toEqual([]);
  expect((await call(fx.services(), new AbortController(), "writeFile", "a.txt", "x".repeat(max))).error).toBeUndefined();
});

test("a change of the setup whose second check outlasts the run isn't made", async () => {
  const done: string[] = [], asked = { scope: "user", path: "/x", fingerprint: "f" };
  for (const over of [false, true]) for (const kind of ["commands", "agents", "functions", "skillStore", "plugins", "mounts"] as const) {
    const stop = new AbortController(), p = new PlanState(fx.bus, null, null, false), check = async (): Promise<object> => { if (over) stop.abort();
      return { scope: "user", fingerprint: "f" }; };
    p.stores[kind] = { check: kind === "mounts" ? () => "/x" : check, list: async () => { await check(); return []; }, defaultScope: () => "user",
      apply: async () => { done.push(kind); return "{}"; }, add: async () => { done.push(kind); return { scope: "user", said: "" }; } } as never;
    const go = { commands: () => p.applyCommandChange("{}", false, null as never, asked), agents: () => p.applyAgentChange("{}", false, "main", asked),
      functions: () => p.applyFunctionChange("{}", false, null as never, asked), skillStore: () => p.applySkillChange("{}", asked),
      plugins: () => p.applyPluginChange("{}", "main", asked),
      mounts: () => p.applyMount('{"path":"/x","reason":"r"}', asked) }[kind], r = Cancel.by(stop.signal, go);
    if (over) await expect(r, kind).rejects.toThrow("interrupted");
    else await r;
  }
  expect(done).toEqual(["commands", "agents", "functions", "skillStore", "plugins", "mounts"]);
});

describe("an answer that comes too late", () => {
  /** The session's own permissions, whose question waits for `answer`. */
  function waiting(mode: Mode): { engine: PermissionEngine; prompter: () => Promise<Reply>; asked: () => boolean; answer: (r: Reply) => void } {
    const later = Promise.withResolvers<Reply>();
    let asked = false;
    const prompter = (): Promise<Reply> => { asked = true; return later.promise; };
    return { engine: new PermissionEngine(mode, ProjectRules.load(fx.home, fx.root), prompter, fx.bus, fx.origin), prompter, asked: () => asked,
      answer: later.resolve };
  }
  const until = async (f: () => boolean): Promise<void> => { while (!f()) await Bun.sleep(5); };
  test("always saves no rule", async () => {
    const w = waiting("ask"), stop = new AbortController(), r = call(fx.services(w.engine), stop, "writeFile", "a.txt", "x");
    await until(w.asked);
    stop.abort();
    expect((await r).error).toBe("interrupted");
    w.answer({ answer: "always", by: "terminal" });
    await Bun.sleep(20);
    expect(fx.types()).not.toContain("permission.rule_added");
    expect(isThere(ProjectRules.fileFor(fx.home, fx.root))).toBe(false);
    // In time, it does.
    const now = new PermissionEngine("ask", ProjectRules.load(fx.home, fx.root), async () => ({ answer: "always" }), fx.bus, fx.origin);
    await call(fx.services(now), new AbortController(), "writeFile", "a.txt", "x");
    expect(fx.of("permission.rule_added").length).toBe(1);
  });
  test("a yes to a plan leaves plan mode on", async () => {
    const w = waiting("plan"), stop = new AbortController(), planning = new PlanState(fx.bus, w.engine, w.prompter, false);
    const r = call(fx.services(w.engine, { planning }), stop, "proposePlan", "1. do it");
    await until(w.asked);
    stop.abort();
    // The call ends at once, not with the answer.
    expect((await r).error).toBe("interrupted");
    w.answer({ answer: "once", by: "terminal" });
    await Bun.sleep(20);
    expect(w.engine.mode).toBe("plan");
    expect(fx.types()).not.toContain("plan.decided");
  });
});

describe("a move", () => {
  test("keeps a source that someone wrote meanwhile, and says so", async () => {
    fx.write("from.txt", "old");
    onSaved(p => { if (p === "from.txt") writeFileSync(fx.path("from.txt"), "written meanwhile"); });
    expect((await call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "moveFile", "from.txt", "to.txt")).error)
      .toBe("from.txt changed while it was moved: it stays with its new text, and to.txt has the text from before");
    expect([read("from.txt"), read("to.txt")]).toEqual(["written meanwhile", "old"]);
    expect(fx.of("file.changed")).toEqual([{ path: "to.txt", diff: expect.any(String) }]);
    // The text from before is nowhere else, though nobody changed that file.
    const only = "the only copy of the text that from.txt had before someone else changed or removed it during a move", r = await cp.restore(0, false);
    expect([r.done, r.conflicts, r.only]).toEqual([false, ["to.txt"], [{ file: "to.txt", from: "from.txt", replaces: false }]]);
    expect(message(r)).toBe(`Not undone: to.txt has ${only}. Move it elsewhere to keep it, or use --force to undo anyway.`);
    expect(browserMessage(r)).toBe(`Not undone: to.txt has ${only}. Move it elsewhere to keep it, or run the same command with --force in the terminal to undo anyway.`);
    expect(message(await cp.restore(0, true))).toBe(`Undid turn 1. Restored to.txt. Removed to.txt, which had ${only}.`);
    expect([read("from.txt"), read("to.txt")]).toEqual(["written meanwhile", null]);
  });
  /** A move that stopped as someone else wrote the source: the target has the source's old text. */
  async function stranded(): Promise<void> {
    fx.write("from.txt", "old");
    let on = true;
    onSaved(p => { if (on && p === "from.txt") { on = false; fx.write("from.txt", "newer"); } });
    await call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "moveFile", "from.txt", "to.txt");
    expect([read("from.txt"), read("to.txt")]).toEqual(["newer", "old"]);
  }
  test("whose source has its text again holds no undo back", async () => {
    await stranded();
    fx.write("from.txt", "old");
    const r = await cp.restore(0, false);
    expect([r.done, message(r), read("from.txt"), read("to.txt")]).toEqual([true, "Undid turn 1. Restored to.txt.", "old", null]);
  });
  test("whose source can't be read now is named by its target, and forced it is undone", async () => {
    await stranded();
    chmodSync(fx.path("from.txt"), 0);
    expect((await cp.restore(0, false)).conflicts).toEqual(["to.txt"]);
    expect((await cp.restore(0, true)).done).toBe(true);
    chmodSync(fx.path("from.txt"), 0o644);
    expect([read("from.txt"), read("to.txt")]).toEqual(["newer", null]);
  });
  test("whose target can be moved away or must be copied: the message says what works", async () => {
    await stranded();
    renameSync(fx.path("to.txt"), fx.path("kept.txt"));
    expect((await cp.restore(0, false)).done).toBe(true);
    // The undo writes this one, so it would miss it.
    fx.write("to.txt", "from the start");
    await call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "deleteFile", "to.txt");
    await stranded();
    const r = await cp.restore(0, false);
    expect(message(r)).toEndWith("during a move. To keep it, copy it elsewhere; then use --force to undo anyway.");
    expect(browserMessage(r)).toEndWith("To keep it, copy it elsewhere; then run the same command with --force in the terminal to undo anyway.");
    expect(message(await cp.restore(0, true))).toContain("Replaced to.txt, which had the only copy");
    expect(read("to.txt")).toBe("from the start");
  });
  test("that stops while nothing can be recorded still says what is where", async () => {
    fx.write("from.txt", "old");
    const no = async (): Promise<never> => { throw new Error("cannot save checkpoint for x"); };
    onSaved(p => { if (p === "from.txt") { fx.write("from.txt", "newer"); cp.forget = cp.stranded = no; } });
    expect((await call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "moveFile", "from.txt", "to.txt")).error)
      .toBe("from.txt changed while it was moved: it stays with its new text, and to.txt has the text from before");
  });
  test("whose source someone removed meanwhile leaves its text where undo names it", async () => {
    fx.write("from.txt", "old");
    let on = true;
    onSaved(p => { if (on && p === "from.txt") rmSync(fx.path("from.txt")); });
    const move = (): Promise<Answer> => call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "moveFile", "from.txt", "to.txt");
    expect((await move()).error).toContain("no such file");
    on = false;
    expect([read("from.txt"), read("to.txt")]).toEqual([null, "old"]);
    // The turn's copy has the text too, so only the removal is someone else's.
    expect((await cp.restore(0, false)).conflicts).toEqual(["from.txt"]);
    expect((await cp.restore(0, true)).done).toBe(true);
    expect([read("from.txt"), read("to.txt")]).toEqual(["old", null]);
  });
  test("whose source is gone before its copy was made says that the target is the last one", async () => {
    fx.write("from.txt", "old");
    const after = cp.afterChange.bind(cp);
    cp.afterChange = async (turn, file, left) => { await after(turn, file, left); if (file.endsWith("/to.txt")) rmSync(fx.path("from.txt")); };
    expect((await call(fx.services(undefined, { checkpoints: cp }), new AbortController(), "moveFile", "from.txt", "to.txt")).error).toContain("no such file");
    const r = await cp.restore(0, false);
    expect(r.conflicts).toEqual(["to.txt"]);
    expect(message(r)).toContain("to.txt has the only copy of the text that from.txt had");
    expect(message(await cp.restore(0, true))).toStartWith("Undid turn 1. Restored to.txt. Removed to.txt, which had the only copy");
  });
  test("that the agent then changes or moves on keeps the old text named", async () => {
    fx.write("from.txt", "old");
    let on = true;
    onSaved(p => { if (on && p === "from.txt") writeFileSync(fx.path("from.txt"), "written meanwhile"); });
    const s = fx.services(undefined, { checkpoints: cp }), go = (...a: [string, ...string[]]): Promise<Answer> => call(s, new AbortController(), ...a);
    await go("moveFile", "from.txt", "to.txt");
    on = false;
    await go("moveFile", "to.txt", "on.txt");
    expect((await cp.restore(0, false)).only).toEqual([{ file: "on.txt", from: "from.txt", replaces: false }]);
    await go("editFile", "on.txt", "old", "older");
    // No longer that very text.
    const r = await cp.restore(0, false);
    expect([r.conflicts, r.only]).toEqual([["on.txt"], []]);
  });
  test("refuses a file that grew too large for /undo while the question waited", async () => {
    fx.write("a.bin", "small");
    const gate = new Asked(() => { writeFileSync(fx.path("a.bin"), Buffer.alloc((10 << 20) + 1)); return true; });
    expect((await call(fx.services(gate), new AbortController(), "moveFile", "a.bin", "b.bin")).error).toBe("a.bin grew past 10485760 bytes");
    expect(read("b.bin")).toBeNull();
  });
  test("two that cross don't wait for each other", async () => {
    for (let i = 0; i < 20; i++) {
      fx.write("x.txt", "x");
      fx.write("y.txt", "y");
      const s = fx.services(undefined, { checkpoints: cp }), stop = new AbortController();
      await Promise.all([call(s, stop, "moveFile", "x.txt", "y.txt"), call(s, stop, "moveFile", "y.txt", "x.txt"), call(s, stop, "deleteFile", "x.txt"), call(s,
        stop, "writeFile", "y.txt", "z")]);
    }
  });
});

describe("what a call may go without asking, and what never", () => {
  const planning = (user: boolean): Planning => ({ functionChange: async () => ({ summary: "save fn.x", path: "p", user }),
    applyFunctionChange: async () => "{}" }) as unknown as Planning;
  test("the user's own function always asks; a project's is decided like a write", async () => {
    for (const [mode, user, asks] of [["ask", true, 1], ["accept-edits", true, 1], ["auto", true, 1], ["ask", false, 1], ["accept-edits", false, 0], ["auto",
      false, 0]] as const) {
      let asked = 0;
      const engine = new PermissionEngine(mode, ProjectRules.load(fx.home, fx.root), async () => { asked++; return { answer: "once" }; }, fx.bus, fx.origin);
      for (const method of ["saveFunction", "deleteFunction"]) {
        asked = 0;
        await call(fx.services(engine, { planning: planning(user) }), new AbortController(), method, "{}");
        expect(asked, `${method} in ${mode}, user ${user}`).toBe(asks);
      }
    }
  });
  test("a mount is asked for though the gate refuses other changes of the setup without a question", async () => {
    const asked = new Asked(() => true), gate = { decide: asked.decide.bind(asked), precheck: () => ({ allowed: false, reason: "no", by: null }) };
    const mounts = { mountRequest: async () => ({ summary: "mount it", path: "/x" }), applyMount: async () => "{}" } as unknown as Planning;
    expect((await call(fx.services(gate, { planning: mounts }), new AbortController(), "requestMount", "{}")).value).toBe("{}");
    expect(asked.summaries).toEqual(["mount it"]);
  });
  test("a hook that fails after a call changes nothing of its result", async () => {
    const hooks = { preTool: async () => null, postTool: async () => { throw new Error("broken"); } };
    expect((await call(fx.services(undefined, { hooks }), new AbortController(), "stat", "nope")).value).toBe('{"path":"nope","exists":false,"type":null}');
    expect(fx.of("api.call").length).toBe(1);
  });
  test("the clock stands still for what has a time of its own, or waits for a person", async () => {
    const clock = new Clock(), stood: string[] = [], note = (what: string) => async (): Promise<any> => { if (clock.isPaused) stood.push(what);
      return { summary: "s", user: true }; };
    const p = { proposePlan: note("proposePlan"), commandChange: note("commandChange"), functionChange: note("functionChange"),
      applyCommandChange: async () => "", applyFunctionChange: async () => "" };
    const subagents = { spawn: note("spawn"), stopAgent: note("stopAgent"), message: note("message") } as unknown as Subagents;
    const api = hostApi(fx.services({ decide: async () => { if (clock.isPaused) stood.push("gate"); return allow("y"); } },
      { planning: p as unknown as Planning, subagents }));
    for (const [m, a] of [["proposePlan", "x"], ["saveCommand", "{}"], ["saveFunction", "{}"], ["spawnAgent", '{"task":"x"}'], ["stopAgent", "s"],
      ["messageAgent", '{"agent":"s"}']] as const)
      await api(m, [a], clock, new AbortController().signal);
    expect(stood).toEqual(["gate", "proposePlan", "commandChange", "gate", "functionChange", "gate", "gate", "spawn", "gate", "stopAgent", "gate", "message"]);
    expect(clock.isPaused).toBe(false);
  });
  test("a hidden file in a folder to delete is counted, never named", async () => {
    fx.write("d/a.txt", "x");
    fx.write("d/b.txt", "x");
    const { files } = fx, hidden = files.hidden.bind(files), no = new Asked();
    files.hidden = p => p.endsWith("b.txt") || hidden(p);
    await call(fx.services(no), new AbortController(), "deleteFolder", "d");
    expect(no.summaries).toEqual(["delete folder d/ and its 2 files (2 bytes): d/a.txt, …"]);
  });
  test("nor by a message or a checkpoint, when it became one while the question waited", async () => {
    for (const checkpoints of [null, cp]) {
      fx.write("app/target/prod.key", "decoy");
      fx.write("conf/secrets/prod.key", "SECRET");
      let n = 0;
      const gate = new Asked(() => { renameSync(fx.path("app/target"), fx.path("app/was" + ++n + Boolean(checkpoints))); symlinkSync(fx.path("conf/secrets"),
        fx.path("app/target")); return true; });
      const { error } = await call(fx.services(gate, { checkpoints }), new AbortController(), "deleteFile", "app/target/prod.key");
      expect(error).toContain(checkpoints ? "cannot save checkpoint for app/target/(file on the deny list 1)"
        : "a file on the deny list changed after it was checked; it was not deleted");
      expect(error).not.toContain("prod.key");
      expect(read("conf/secrets/prod.key")).toBe("SECRET");
      renameSync(fx.path("app/target"), fx.path("app/link" + Boolean(checkpoints)));
    }
  });
});
