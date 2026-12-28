// What keeps subagents, plugins and their questions in bounds, where the usual path never gets: late answers, connections, the end of a session, reloads.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as Agents from "../../src/agent/agentdefinition.ts";
import { reloadExtensions, reloadPlugins } from "../../src/agent/extensionreload.ts";
import { pluginGate } from "../../src/agent/gates.ts";
import { HeldQuestions } from "../../src/agent/heldquestions.ts";
import { hookNow } from "../../src/agent/hookrunner.ts";
import { LivePlugin } from "../../src/agent/pluginrun.ts";
import { Turnstile } from "../../src/agent/turnstile.ts";
import type { AgentEngine } from "../../src/engine/agentengine.ts";
import { inSlices } from "../../src/events/slices.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { descendants } from "../../src/process/runner.ts";
import { yesNoOnly, type Operation } from "../../src/security/operation.ts";
import { allowAll, Caller, Unattended, type Reply } from "../../src/security/permissions.ts";
import { letGo, runsUntilLetGo } from "../support/agentwaits.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put } from "./help.ts";
import { Asking, js } from "./opened.ts";
import { held, openSubs, quiet, waits, type OpenedSubs, type WithSubs } from "./subs.ts";

afterEach(cleanUp);
const WRITE = js("api.writeFile('a.txt', 'x')"), SPIN = js("while (true) {}"), HOST = "203.0.113.5";
const later = (ms = 100): Promise<void> => Bun.sleep(ms);
/** A session whose sub-1 (and sub-2) started in the background. */
async function started(subs: Record<string, string[]>, o: WithSubs = {}): Promise<OpenedSubs> {
  const s = await openSubs({ interactive: true, replies: [js(Object.keys(subs).map(() => "api.spawnAgent({task: 'x', background: true})").join(";")), "ok",
    js("1"), "ok"], subs, ...o });
  await s.turn("go");
  return s;
}
const plugin = (home: string, name: string, code: string, tools = "[]"): void => {
  put(home, `plugins/${name}/plugin.json`, `{"description": "x", "events": ["custom.*"], "tools": ${tools}}`);
  put(home, `plugins/${name}/plugin.js`, code);
};
/** A session with one plugin, "p". */
const plugged = (code = "function onEvents() {}", tools = "[]", o: WithSubs = {}): Promise<OpenedSubs> =>
  openSubs({ interactive: true, plugins: true, replies: ["ok", "ok"], subs: {}, ...o, before: p => { plugin(p.home, "p", code, tools); o.before?.(p); } });
const event = (s: OpenedSubs): void => void s.bus.publishGuest({ agent: "main", turn: 0 }, '{"type": "custom.x"}');
const idle = async (s: OpenedSubs): Promise<void> => { expect(await s.session.plugins!.awaitIdle(20_000)).toBeTrue(); };
const connect = (s: OpenedSubs, agent: string, host = HOST): Promise<boolean> => s.session.proxy.check(host, 80, agent).then(a => a !== null);
const asks = (s: OpenedSubs): Promise<void> => until("a held question", () => s.session.held().length === 1);
/** Changes each engine that the session makes from now on. */
function engines(s: OpenedSubs, change: (e: AgentEngine, agent: string) => void): void {
  const { engine } = s.session;
  s.session.engine = (agent, ...a) => { const e = engine.call(s.session, agent, ...a); change(e, agent); return e; };
}

describe("the end of a session", () => {
  test("no model request starts once the close has begun, though a reload waits", async () => {
    const s = await started({ "sub-1": [SPIN], "sub-2": Array<string>(400).fill(js("api.readFile('src/App.java')")) },
      { settings: '{"agent": {"subagentMaxSteps": 100}}' });
    await until("both at work", () => s.subs.get("sub-2")!.requests.length > 2 && s.events.some(e => e.type === "sandbox.run_started" && e.agent === "sub-1"));
    file(join(s.root, "AGENTS.md"), "new");
    await reloadExtensions(s.session, "terminal");
    const t0 = performance.now(), closing = s.session.close(), before = s.of("model.request").length;
    expect(await s.agents.spawn({ task: "late" }).catch((e: Error) => e.message)).toBe("the session is closed");
    await closing;
    expect(performance.now() - t0, "nothing is left to wait for").toBeLessThan(4000);
    expect(s.of("model.request")).toHaveLength(before);
    expect(s.of("extensions.reloaded"), "the reload wasn't under way").toEqual([]);
  });
  test("nobody is told of a subagent that the close ended", async () => {
    const s = await started({ "sub-1": [SPIN] });
    let told = 0;
    s.agents.onFinished = () => { told++; };
    await s.close();
    expect(told).toBe(0);
  });
});

describe("a reload and the blocks of agents", () => {
  test("a held question keeps no reload waiting", async () => {
    await using s = await started({ "sub-1": [WRITE, "Wrote it."] });
    await waits(s);
    file(join(s.root, "AGENTS.md"), "new");
    expect((await reloadExtensions(s.session, "terminal")).waitsFor).toEqual([]);
    await until("the reload", () => s.of("extensions.reloaded").length === 1, 3000);
    expect(s.session.answerWith("sub-1", held(s, "sub-1"), "once")).toBeNull();
    await quiet(s);
    expect(readFileSync(join(s.root, "a.txt"), "utf8"), "the block went on").toBe("x");
  });
  test("it says whose block it waits for", async () => {
    await using s = await started({ "sub-1": [SPIN], "sub-2": ["done"] });
    await until("its loop", () => s.events.some(e => e.type === "sandbox.run_started" && e.agent === "sub-1"));
    expect((await reloadExtensions(s.session, "terminal")).waitsFor).toEqual(["sub-1"]);
    await later();
    expect(s.of("extensions.reloaded")).toEqual([]);
    await s.agents.stop("sub-1");
    await until("the reload", () => s.of("extensions.reloaded").length === 1);
  });
  test("blocks that overlap don't put it off for ever", async () => {
    const blocks = (agent: string): string[] => Array.from({ length: 60 }, (_, i) => js(runsUntilLetGo(`${agent}-${i}`)));
    // Each block goes on for 150 ms after it is seen to run, the first of sub-2 for half of that: so there is always one that runs when the other's ends.
    const seen = new Set<string>();
    await using s = await started({ "sub-1": blocks("sub-1"), "sub-2": blocks("sub-2") });
    s.bus.subscribe(({ type, body }) => {
      const name = type === "api.call" ? /^stat (sub-\d-\d+)\.now$/.exec(String(body["summary"]))?.[1] : undefined;
      if (name === undefined || seen.has(name)) return;
      seen.add(name);
      setTimeout(() => { if (existsSync(s.root)) letGo(s.root, name); }, name === "sub-2-0" ? 75 : 150);
    });
    await until("both at work", () => s.of("loop.code").length > 3);
    await reloadExtensions(s.session, "terminal");
    await until("the reload", () => s.of("extensions.reloaded").length === 1, 3000);
    await s.agents.stopAll();
  });
  /** The user's load of the commands holds their lock, and a block that the reload waits for asks for them too. */
  test("commands that load while a reload waits for a block that asks for them", async () => {
    await using s = await started({ "sub-1": [js(runsUntilLetGo() + "\napi.commands().length"), "Listed."] },
      { before: p => { for (const n of ["one", "two"]) put(p.home, `commands/${n}.js`, `// ${n}\nfunction run(args) {}\n`); } });
    await until("its block", () => s.events.some(e => e.type === "sandbox.run_started" && e.agent === "sub-1"));
    expect((await reloadExtensions(s.session, "terminal")).waitsFor).toEqual(["sub-1"]);
    const loading = s.session.commands();
    letGo(s.root);
    expect([...(await loading).commands.keys()]).toEqual(expect.arrayContaining(["one", "two"]));
    await quiet(s);
    expect(s.told("sub-1", 1)).toContain("Result: ");
    await until("the reload", () => s.of("extensions.reloaded").length === 1);
  });
  test("a block inside another goes on while a reload waits for them", async () => {
    const t = new Turnstile(), order: string[] = [], inner = Promise.withResolvers<void>();
    const outer = t.enter(async () => { await inner.promise; await t.enter(async () => { order.push("inside"); }, "sub-1"); order.push("outer"); });
    const alone = t.alone(async () => { order.push("alone"); }), next = t.enter(async () => { order.push("next"); });
    inner.resolve();
    await Promise.all([outer, alone, next]);
    expect(order).toEqual(["inside", "outer", "alone", "next"]);
  });
  test("a block set aside comes back only when nobody is alone", async () => {
    const t = new Turnstile(), order: string[] = [], answer = Promise.withResolvers<void>(), reload = Promise.withResolvers<void>();
    const block = t.enter(async () => { await Turnstile.aside(() => answer.promise); order.push("back"); });
    const alone = t.alone(async () => { order.push("alone"); await reload.promise; order.push("over"); });
    await later(10);
    answer.resolve();
    await later(10);
    reload.resolve();
    await Promise.all([block, alone]);
    expect(order).toEqual(["alone", "over", "back"]);
    // One that ended while it was set aside isn't counted again.
    let asideEnds: Promise<void> | undefined;
    const late = Promise.withResolvers<void>();
    await t.enter(async () => { asideEnds = Turnstile.aside(() => late.promise); });
    late.resolve();
    await asideEnds;
    expect(t.inside).toEqual([]);
  });
});

describe("answers and their questions", () => {
  test("a yes to a question that is over doesn't go to the next one", async () => {
    const waitsFor = [300, 60_000];
    await using s = await started({ "sub-1": [js("try { api.writeFile('harmless.txt', 'x') } catch (e) {}\napi.deleteFile('src/App.java')"), "done"] },
      { made: { questionWait: () => waitsFor.shift() ?? 60_000 } });
    await waits(s);
    const shown = held(s, "sub-1");
    await until("the next question", () => s.session.heldQuestions().get("sub-1")?.summary.startsWith("delete") ?? false);
    expect(s.session.answerRefusal("sub-1", shown)).toBe("That question of sub-1 is over; it asks another one now.");
    expect(s.session.answerWith("sub-1", shown, "once")).toBe("That question of sub-1 is over; it asks another one now.");
    expect(s.session.held(), "the next one still waits").toEqual(["sub-1"]);
    expect(s.session.answerWith("sub-1", held(s, "sub-1"), "deny")).toBeNull();
    await quiet(s);
    expect(existsSync(join(s.root, "src/App.java"))).toBeTrue();
  });
  test("a plugin that was loaded again gives no id once more", async () => {
    await using s = await plugged();
    const ask = async (): Promise<string> => { const c = connect(s, "plugin-p"); await asks(s); const id = held(s, "plugin-p"); s.session.answerWith("plugin-p",
      id, "deny"); await c; return id; };
    const first = await ask();
    plugin(s.home, "p", "function onEvents() { return null; }");
    await reloadPlugins(s.session, "terminal");
    expect(await ask()).not.toBe(first);
  });

  const op = (summary: string): Operation => ({ api: "x", kind: "write", summary, detail: {} });
  const questions = (o: { attended?: boolean; over?: () => boolean } = {}): [HeldQuestions, string[]] => {
    const said: string[] = [];
    return [new HeldQuestions("sub-1", (type, b) => { said.push(`${type} ${String(b["summary"] ?? b["outcome"])}`); }, () => o.attended ?? false,
      o.over ?? (() => false)), said];
  };
  const never = (): Promise<Reply> => new Promise(() => {});
  test("one question waits at a time", async () => {
    const [h] = questions(), first = h.hold(op("a"), never, 60_000), second = h.hold(op("b"), never, 60_000);
    await later(5);
    expect(h.waiting!.summary).toBe("a");
    h.answerWith(h.waiting!.id, "once");
    expect((await first).answer).toBe("once");
    await until("the second", () => h.waiting?.summary === "b");
    h.answerWith(h.waiting!.id, "deny");
    expect((await second).answer).toBe("deny");
  });
  test("nobody is asked for an agent that ended", async () => {
    let asked = 0;
    const real = async (): Promise<Reply> => { asked++; return { answer: "always" }; };
    const [attended] = questions({ attended: true, over: () => true });
    expect(await attended.hold(op("a"), real, 60_000)).toEqual({ answer: "unattended" });
    const [waiting, said] = questions({ over: () => true });
    expect(await waiting.hold(op("a"), real, 60_000)).toEqual({ answer: "unattended" });
    expect(said).toEqual(["subagent.waiting a", "subagent.wait_ended stopped"]);
    expect(asked).toBe(0);
  });
  test("an answer in the moment that the call ends counts for nothing", async () => {
    const cut = new AbortController(), [h] = questions({ attended: true });
    expect(await Cancel.by(cut.signal, () => h.hold(op("a"), async () => { cut.abort(); return { answer: "always" }; },
      60_000))).toEqual({ answer: "unattended" });
    const other = new AbortController(), waits = Cancel.by(other.signal, () => h.hold(op("b"), never, 60_000));
    setTimeout(() => other.abort(), 10);
    expect(await waits, "nor does anyone wait for one").toEqual({ answer: "unattended" });
  });
  test("a hook's question says whose it is", async () => {
    const [h, said] = questions(), asked = hookNow.run("note", () => h.hold(op("write a"), never, 60_000));
    await later(5);
    h.stop();
    await asked;
    expect(said[0]).toBe("subagent.waiting write a (asked by hook note)");
  });
  test("a no to a hook's question isn't held against the plugin", async () => {
    await using s = await plugged(`function onEvents(e, n) {
      n = (n || 0) + 1;
      if (n < 5) { try { api.readFile('src/App.java') } catch (x) {} return {state: n}; }
      try { api.writeFile('own.txt', 'x') } catch (x) {}
      return {state: n};
    }`, '["readFile", "writeFile"]', { settings: '{"plugins": {"minInterval": "100ms"}}',
      before: p => void put(p.home, "hooks/note.js", "function preTool(c) { if (c.api === 'readFile') api.writeFile('noted.txt', 'x'); }") });
    for (let i = 0; i < 5; i++) {
      event(s);
      await asks(s);
      const [q] = s.session.heldQuestions().values();
      expect(q!.summary).toBe(i < 4 ? "write noted.txt (1 bytes) (asked by hook note)" : "write own.txt (1 bytes)");
      s.session.answerWith("plugin-p", q!.id, "deny");
      await idle(s);
    }
    expect(s.session.plugins!.list()[0]!.asked, "only its own").toBe(1);
  });
});

describe("questions for connections", () => {
  test("they are asked as the agent's own", async () => {
    const who: string[] = [];
    await using s = await started({ "sub-1": ["done"] }, { plugins: true, before: p => plugin(p.home, "p", "function onEvents() {}"),
      prompter: async op => { who.push(`${op.summary} as ${Caller.current()}${Unattended.active() ? ", unattended" : ""}`); return { answer: "deny" }; } });
    await quiet(s);
    for (const agent of ["sub-1", "plugin-p"]) {
      const c = connect(s, agent);
      await asks(s);
      expect(await s.session.answer(agent)).toBeTrue();
      expect(await c).toBeFalse();
    }
    expect(who).toEqual(["sub-1", "plugin-p"].map(a => `connect ${HOST}:80 (for ${a}) as ${a}, unattended`));
  });
  test("one yes answers all that wait for the same host", async () => {
    await using s = await started({ "sub-1": ["done"] }, { plugins: true, before: p => plugin(p.home, "p", "function onEvents() {}") });
    await quiet(s);
    for (const [i, agent] of ["sub-1", "plugin-p"].entries()) {
      const all = Promise.all([1, 2, 3].map(() => connect(s, agent, `203.0.113.${i + 1}`)));
      await asks(s);
      expect(s.session.answerWith(agent, held(s, agent), "once")).toBeNull();
      expect(await all).toEqual([true, true, true]);
    }
    expect(s.of("subagent.waiting")).toHaveLength(2);
    // Those of an agent that the user talks to are asked one after the other too.
    s.agents.attend("sub-1");
    expect(await Promise.all([1, 2, 3].map(() => connect(s, "sub-1")))).toEqual([true, true, true]);
    expect(s.ask.ops).toHaveLength(1);
  });
  test("a foreground subagent's is asked at once", async () => {
    await using s = await openSubs({ interactive: true, subs: { "sub-1": [js(`try { api.http({url: 'http://${HOST}/'}) } catch (e) { e.message }`), "done"] },
      replies: [js("api.spawnAgent({task: 'x'})"), "ok"], ask: new Asking("deny") });
    await s.turn("go");
    expect(s.ask.apis).toEqual(["network"]);
    expect(s.of("subagent.waiting")).toEqual([]);
  });
  test("stopping or closing a subagent ends the one that waits", async () => {
    await using s = await started({ "sub-1": [SPIN], "sub-2": ["done"] });
    for (const [agent, end] of [["sub-1", () => s.agents.stop("sub-1")], ["sub-2", () => s.agents.closeByUser("sub-2", "/close")]] as const) {
      const c = connect(s, agent);
      await asks(s);
      void end();
      expect(await c).toBeFalse();
    }
    expect(s.ask.ops).toEqual([]);
  });
  test("a plugin's are refused in plan mode, once it is off, once it is silenced and once it is gone", async () => {
    await using s = await plugged();
    const refused = async (why: string): Promise<void> => {
      const waited = s.of("subagent.waiting").length;
      expect(await connect(s, "plugin-p", "203.0.113.9"), why).toBeFalse();
      expect(s.of("subagent.waiting"), why).toHaveLength(waited);
    };
    s.session.switchMode("plan", "user");
    await refused("plan mode");
    s.session.switchMode("ask", "user");
    s.session.plugins!.toggle("p", false, "user");
    await refused("off");
    s.session.plugins!.toggle("p", true, "user");
    // Four at once: the one that still waits after three refusals isn't asked any more.
    const four = [1, 2, 3, 4].map(i => connect(s, "plugin-p", "203.0.113." + i));
    for (let i = 0; i < 3; i++) {
      await until("the next question", () => s.session.heldQuestions().get("plugin-p")?.summary.includes(`203.0.113.${i + 1}:`) ?? false);
      s.session.answerWith("plugin-p", held(s, "plugin-p"), "deny");
    }
    expect(await Promise.all(four)).toEqual([false, false, false, false]);
    expect(s.of("subagent.wait_ended").map(e => e["outcome"])).toEqual(["answered", "answered", "answered", "stopped"]);
    await refused("silenced");
    rmSync(join(s.home, ".jharness/plugins/p"), { recursive: true });
    await reloadPlugins(s.session, "terminal");
    await refused("gone");
    expect(s.ask.ops, "never as main's").toEqual([]);
  });
  test("a plugin's take yes or no, and an always counts once", async () => {
    await using s = await plugged();
    const c = connect(s, "plugin-p");
    await asks(s);
    expect(yesNoOnly(s.session.heldQuestions().get("plugin-p")!)).toBeTrue();
    s.ask.answer = "always";
    await s.session.answer("plugin-p");
    expect(await c).toBeTrue();
    expect(existsSync(join(s.root, ".jharness/network.rules")) || existsSync(join(s.home, ".jharness/network.rules")), "no rule is saved").toBeFalse();
  });
});

describe("a plugin's runs", () => {
  const DISPLAY = "function onEvents(e, n) { n = (n || 0) + 1; return {state: n, display: {line: 'run ' + n}}; }";
  test("what a run gives in the moment that the plugin is turned off changes nothing", async () => {
    await using s = await openSubs({ interactive: true, plugins: true, replies: [], subs: {} });
    let off = false;
    engines(s, e => { const { run } = e; e.run = async (...a) => { const r = await run.apply(e, a); if (off) s.session.plugins!.toggle("p", false,
      "user"); return r; }; });
    plugin(s.home, "p", DISPLAY);
    await reloadPlugins(s.session, "terminal");
    off = true;
    event(s);
    await idle(s);
    expect(s.of("plugins.display")).toEqual([]);
    expect(s.session.plugins!.list()[0]).toMatchObject({ status: "off", line: "" });
  });
  test("one that is turned off before its code begins never runs", async () => {
    await using s = await openSubs({ interactive: true, plugins: true, replies: [], subs: {} });
    let runs = 0;
    engines(s, e => { const { run } = e; e.run = (...a) => { runs++; return run.apply(e, a); }; });
    plugin(s.home, "p", DISPLAY);
    await reloadPlugins(s.session, "terminal");
    expect(runs, "to see what it defines").toBe(1);
    // Other work takes the slices that its run is prepared in.
    let busy = true;
    const hog = inSlices((function* () { while (busy) { for (const end = performance.now() + 12; performance.now() < end;); yield; } })());
    event(s);
    await later(30);
    s.session.plugins!.toggle("p", false, "user");
    busy = false;
    await hog;
    await idle(s);
    expect(runs).toBe(1);
  });
  test("no call of one that is off is let through", async () => {
    await using s = await plugged();
    const p = new LivePlugin({ name: "x", scope: "user", json: "", code: "", manifest: { description: "x", events: ["*"], tools: new Set(["readFile"]) } },
      s.session, {});
    const read: Operation = { api: "readFile", kind: "read", summary: "read", detail: {} };
    expect(p.take(read)).toBeNull();
    p.toggle(false, "user");
    expect(p.take(read)).toBe("plugin x is off");
    await p.end();
  });
  test("a hundred picked actions wait, and no more", async () => {
    await using s = await plugged("function init() { return {actions: [{id: 'go', label: 'Go'}]}; }\nfunction onAction() {}");
    await idle(s);
    for (let i = 0; i < 100; i++) s.session.plugins!.pick("p", "go", "terminal");
    expect(() => s.session.plugins!.pick("p", "go", "terminal")).toThrow("Plugin p still has 100 actions to run.");
    s.session.plugins!.toggle("p", false, "user");
  });
  test("they belong to no call", async () => {
    await using s = await openSubs({ interactive: true, plugins: true, replies: [], subs: {} });
    const seen: string[] = [];
    engines(s, e => { const { run } = e; e.run = (...a) => { seen.push(`${Caller.current()} ${Cancel.current() === undefined}`); return run.apply(e, a); }; });
    plugin(s.home, "p", DISPLAY);
    await reloadPlugins(s.session, "terminal");
    await idle(s);
    seen.length = 0;
    const cut = new AbortController();
    Cancel.by(cut.signal, () => Caller.as("sub-7", () => event(s)));
    cut.abort();
    await idle(s);
    expect(seen).toEqual(["main true"]);
    expect(s.of("plugins.ran").map(e => e["outcome"])).toEqual(["ok"]);
  });
  test("what they never have", async () => {
    const names = ["models", "agents", "code"];
    await using s = await plugged(`function onEvents() { return {display: {rows: [() => api.models(), () => api.agents(), () => api.code({op: 'symbols', path: 'a'})].map(f => {
      try { return 'BAD ' + f() } catch (e) { return e.message.slice(0, 200) } })}}; }`, JSON.stringify(names));
    event(s);
    await idle(s);
    const rows = (s.of("plugins.display").at(-1)!["rows"] as { text: string }[]).map(r => r.text);
    names.forEach((n, i) => expect(rows[i]).toMatch(new RegExp(`${n} (is not|isn't) available here`)));
    // The manifest can't name them, and the gate wouldn't let them through.
    const gate = pluginGate(allowAll, "p", new Set(["spawnAgent", "messageAgent", "stopAgent"]), () => false, { take: () => null, silenced: () => false,
      loading: () => false });
    for (const api of ["spawnAgent", "messageAgent", "stopAgent"])
      expect((await gate.decide({ api, kind: "agent", summary: api,
        detail: {} })).reason).toBe(`plugins can't use api.${api}: messages to agents go only through the user`);
  });
  test("a custom agent's own tools don't bind them (spec 128)", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    put(home, "agents/reader/agent.json", '{"description": "reads", "tools": ["readFile"]}');
    await using s = await plugged("function onEvents() { api.writeFile('p.txt', 'x'); }", '["writeFile"]',
      { tmp, home, root, agent: await Agents.resolve(home, root, false, "reader"), settings: '{"permissions": {"mode": "auto"}}' });
    event(s);
    await idle(s);
    expect(existsSync(join(s.root, "p.txt"))).toBeTrue();
  });
  test("two reloads at the same moment start a new one once", async () => {
    await using s = await openSubs({ interactive: true, plugins: true, replies: [], subs: {} });
    let made = 0;
    engines(s, () => { made++; });
    plugin(s.home, "p", DISPLAY);
    const both = await Promise.all([reloadPlugins(s.session, "terminal"), reloadPlugins(s.session, "terminal")]);
    expect(both.map(c => c.length)).toEqual([1, 0]);
    expect(made).toBe(1);
  });
  test("a reload starts none after the close", async () => {
    const s = await openSubs({ interactive: true, plugins: true, replies: [], subs: {} });
    const made: string[] = [], first = Promise.withResolvers<void>();
    engines(s, (_, agent) => { made.push(agent); first.resolve(); });
    for (const n of ["a", "b", "c"]) plugin(s.home, n, DISPLAY);
    const reload = reloadPlugins(s.session, "terminal");
    await first.promise;
    await s.close();
    expect(await reload).toEqual([]);
    expect(made).toEqual(["plugin-a"]);
  });
});

describe("engines", () => {
  /** On macOS the list names the program that makes it. */
  const engineCount = (): number => descendants(process.pid).length;
  test("an idle subagent and a plugin keep no process", async () => {
    await using s = await openSubs({ interactive: true, plugins: true, subs: { "sub-1": [js("1"), "one"], "sub-2": ["two"] }, replies: [] });
    await later(300);
    const before = engineCount();
    for (const n of ["p", "q"]) plugin(s.home, n, "function onEvents() {}");
    await reloadPlugins(s.session, "terminal");
    for (const n of ["one", "two"]) await s.agents.spawn({ task: n });
    event(s);
    await idle(s);
    await until("their processes' end", () => engineCount() <= before, 5000);
    expect(s.agents.isOpen("sub-1") && s.agents.isOpen("sub-2")).toBeTrue();
  });
  test("a turn's process starts before its first block", async () => {
    await using s = await openSubs({ subs: { "sub-1": [{ reply: "a\nb\nc", deltaMs: 300 }, { reply: "a\nb\nc", deltaMs: 300 }] }, replies: [] });
    await later(300);
    for (const turn of [() => s.agents.spawn({ task: "x" }), () => s.agents.message({ agent: "sub-1", message: "y" })]) {
      const before = engineCount(), going = turn();
      await until("a process that waits", () => engineCount() > before, 5000);
      await going;
      await until("its end", () => engineCount() <= before, 5000);
    }
  });
});
