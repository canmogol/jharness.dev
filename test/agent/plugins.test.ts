// Plugins in a session (specs 128, 175, 183): the events they get, what they may do, their limits, questions and display, and reloads.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { extensions } from "../../src/agent/extensionlist.ts";
import * as Change from "../../src/agent/extensionchange.ts";
import { extensionChanges, pluginChanges, pluginNotLoaded, reloadPlugins } from "../../src/agent/extensionreload.ts";
import type { Plugin } from "../../src/agent/pluginlibrary.ts";
import { DISPLAY_GAP_MS } from "../../src/agent/pluginrun.ts";
import { cut, diff, MAX_EVENT_BYTES, plugins } from "../../src/agent/pluginrunner.ts";
import { yesNoOnly } from "../../src/security/operation.ts";
import { sh as git } from "../support/git.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { spent } from "../support/holds.ts";
import { SimClock } from "../support/simclock.ts";
import { until } from "../support/until.ts";
import { put } from "./help.ts";
import { held } from "./subs.ts";
import { Asking, js, open, type Opened, type Setup } from "./opened.ts";

afterEach(cleanUp);
const EXAMPLE = join(import.meta.dir, "../../examples/.jharness/plugins/changes"), IDLE = 30_000;
const JSON_ALL = '{"description": "x", "events": ["*"]}';
const of = (events: string, tools = "[]"): string => `{"description": "x", "events": ${events}, "tools": ${tools}}`;
const plugin = (base: string, name: string, manifest: string, code: string): void => {
  put(base, `plugins/${name}/plugin.json`, manifest);
  put(base, `plugins/${name}/plugin.js`, code);
};
/** A plugin that makes these calls after each turn and shows each one's outcome as a row. */
const caller = (tools: string, ...calls: string[]): [string, string] => [of('["turn.completed"]', tools), `function onEvents(events, state) {
  const out = [];
  for (const f of [${calls.map(c => `() => ${c}`).join(", ")}]) {
    try { f(); out.push('ok'); } catch (e) { out.push(String(e.message).slice(0, 290)); }
  }
  return {display: {line: out.join(' | ').slice(0, 200), rows: out}};
}`];
interface With extends Setup {
  readonly plug?: Readonly<Record<string, readonly [manifest: string, code: string]>>;
  readonly ask?: Asking;
  /** How long a question is held. */
  readonly held?: number;
}
interface Plugged extends Opened { readonly ask: Asking; idle(): Promise<void>; rows(name: string): string[]; line(name: string): string }
async function plugged({ plug = {}, ask = new Asking(), held = 300, before, ...o }: With = {}): Promise<Plugged> {
  const s = await open({ replies: ["done", "done", "done", "done"], prompter: ask.prompter, plugins: true, pluginRunner: plugins({ questionWait: () => held }),
    ...o, before: p => {
    file(join(p.root, "a.txt"), "old");
    for (const [name, [manifest, code]] of Object.entries(plug)) plugin(p.home, name, manifest, code);
    before?.(p);
  } });
  const shown = (name: string) => s.of("plugins.display").filter(e => e["plugin"] === name).at(-1) as { line: string; rows: { text: string }[] } | undefined ??
    expect.unreachable(`no display of ${name}: ${JSON.stringify(s.of("plugins.failed"))}`);
  return Object.assign(s, { ask, rows: (name: string) => shown(name).rows.map(r => r.text), line: (name: string) => shown(name).line,
    idle: async () => { expect(await s.session.plugins!.awaitIdle(IDLE), "the plugins ran").toBeTrue(); } });
}
/** The same, after one turn and what the plugins did then. */
async function turned(o: With): Promise<Plugged> {
  const s = await plugged(o);
  await s.turn("go");
  await s.idle();
  return s;
}
const text = (s: Opened, name = "a.txt"): string => readFileSync(join(s.root, name), "utf8");
const info = (s: Opened, name: string) => s.session.plugins!.list().find(p => p.name === name)!;
/** Lets every plugin finish on a clock that stands still: a display within the gap waits for time to move, so it moves a gap at a time. */
async function settle(s: Opened, clock: SimClock): Promise<void> {
  for (const end = performance.now() + IDLE; !await s.session.plugins!.awaitIdle(20);) {
    if (performance.now() > end) throw new Error("the plugins didn't settle, " + clock.describe());
    if (clock.parked > 0) clock.advance(DISPLAY_GAP_MS);
  }
}

describe("PluginRunnerTest", () => {
  test("itGetsTheEventsItNamedNeverChunksOrPluginsEvents", async () => {
    await using s = await plugged({ plug: {
      seen: [JSON_ALL, `function onEvents(events, state) {
        const s = state || {types: []};
        for (const e of events) if (!s.types.includes(e.type)) s.types.push(e.type);
        return {state: s, display: {line: s.types.join(' ').slice(0, 200), rows: s.types.slice(0, 20)}, emit: [{type: 'plugin.seen.tick'}]};
      }`],
      turns: [of('["turn.*"]'), `function onEvents(events, state) {
        const n = (state || 0) + events.length;
        return {state: n, display: {line: 'events ' + n, rows: events.map(e => e.type)}};
      }`],
    } });
    await s.turn("one");
    await s.turn("two");
    await s.idle();
    const types = s.rows("seen");
    for (const t of ["turn.started", "model.completed"]) expect(types).toContain(t);
    expect(types.filter(t => /^plugin|^model\.(thinking_)?delta$/.test(t))).toEqual([]);
    expect(s.rows("turns").every(t => t.startsWith("turn."))).toBeTrue();
    expect(s.line("turns"), "state carried from run to run").toBe("events 4");
    expect(new Set(s.of("plugins.ran").map(e => e["outcome"]))).toEqual(new Set(["ok"]));
    const loaded = s.of("plugins.loaded")[0]!["plugins"] as Record<string, unknown>[];
    expect(loaded.map(p => [p["name"], p["scope"], p["functions"]])).toEqual([["seen", "user", ["onEvents"]], ["turns", "user", ["onEvents"]]]);
    expect(s.events.filter(e => e.type.startsWith("sandbox.") && e.agent.startsWith("plugin-")), "their engines' events go nowhere").toEqual([]);
  });

  test("longEventsAreCutAndMarked", async () => {
    const c = JSON.parse(cut({ type: "file.changed", diff: "x".repeat(40_000), path: "a.txt" }));
    expect(c).toEqual({ type: "file.changed", diff: "x".repeat(2000) + "…", path: "a.txt", truncated: true });
    const many = { id: "i", type: "x", agent: "main", all: Array(9000).fill("y") };
    expect(JSON.parse(cut(many)), "the envelope alone").toEqual({ id: "i", agent: "main", type: "x", truncated: true });
    expect(JSON.parse(cut({ type: "x", all: Array(15).fill("é".repeat(600)) })).all[0]).toBe("é".repeat(500) + "…");
    expect(Buffer.byteLength(cut({ type: "x", s: "é".repeat(16_000) }))).toBeLessThan(MAX_EVENT_BYTES);
    // Processor time, the best of a few: none to speak of here, and 40 when all 60 MB are written as JSON before they are cut.
    const big = { type: "x", all: ["x".repeat(20 << 20), { deep: "é".repeat(20 << 20) }] }, held: number[] = [];
    for (let i = 0; i < 5; i++) held.push(spent(() => cut(big)));
    expect(Math.min(...held)).toBeLessThan(10);
  });

  test("initRunsFirstAndActionsRunOnAction", async () => {
    const clock = new SimClock();
    await using s = await plugged({ clock, plug: { act: [of('["turn.completed"]'), `
      function init(ctx) { return {state: {n: 0, name: ctx.name, scope: ctx.scope}, display: {line: 'ready ' + ctx.name}, actions: [{id: 'bump', label: 'Bump'}]}; }
      function onEvents(events, state) { return {state: state, display: {line: 'turns ' + state.n}}; }
      function onAction(id, state) { state.n++; return {state: state, display: {line: id + ' ' + state.n + ' ' + state.scope}}; }`] } });
    await s.turn("go");
    await settle(s, clock);
    expect(s.session.plugins!.pick("act", "bump", "terminal")).toBeNull();
    await settle(s, clock);
    expect(s.line("act")).toBe("bump 1 user");
    expect(s.of("plugins.display")[0]!["line"]).toBe("ready act");
    expect(s.of("plugins.action")).toEqual([{ plugin: "act", action: "bump", kind: "run", by: "terminal", outcome: "queued" }]);
    expect(() => s.session.plugins!.pick("act", "nope", "terminal")).toThrow("Plugin act offers no action nope.");
    expect(() => s.session.plugins!.pick("nope", "bump", "terminal")).toThrow("No plugin nope.");
  });

  test("aDisplayWithinTheGapIsShownWhenTheGapEnds", async () => {
    const clock = new SimClock();
    await using s = await plugged({ clock, plug: { act: [of('["turn.completed"]'), `
      function init(ctx) { return {state: 0, display: {line: 'ready'}, actions: [{id: 'bump', label: 'Bump'}]}; }
      function onAction(id, state) { return {state: state + 1, display: {line: 'bump ' + (state + 1)}}; }`] } });
    await settle(s, clock);
    const shown = (): unknown[] => s.of("plugins.display").map(e => e["line"]), ran = (n: number): Promise<void> =>
      until("the action's run", () => s.of("plugins.ran").filter(e => e["entry"] === "onAction").length === n && clock.parked === 1);
    s.session.plugins!.pick("act", "bump", "terminal");
    await ran(1);
    clock.advance(DISPLAY_GAP_MS - 1);
    // A second action 1 ms before the gap ends: the held display stays held.
    s.session.plugins!.pick("act", "bump", "terminal");
    await ran(2);
    expect(shown(), "shown before the gap ended").toEqual(["ready"]);
    clock.advance(1);
    await until("the action's display", () => shown().length > 1);
    expect(shown()).toEqual(["ready", "bump 2"]);
  });

  test("aBadResultChangesNothingAndFailuresTurnItOff", async () => {
    await using s = await turned({ settings: '{"plugins": {"minInterval": "100ms", "failuresToDisable": 2}}', replies: Array<string>(20).fill("done"),
      plug: { bad: [of('["turn.*"]'), `
      function onEvents(events, state) {
        if (!state) return {state: 1, display: {line: 'good'}};
        if (state === 1) return {state: 2, display: {line: 'x'.repeat(201)}};
        throw new Error('boom');
      }`] } });
    for (let i = 0; i < 15 && info(s, "bad").status === "on"; i++) {
      await s.turn("more");
      await s.idle();
    }
    expect(info(s, "bad")).toMatchObject({ status: "failed", line: "good" });
    expect(s.line("bad"), "a run that broke a cap changed nothing").toBe("good");
    expect(s.of("plugins.failed")[0]).toMatchObject({ plugin: "bad", entry: "onEvents", reason: "result",
      error: "display.line is longer than 200 characters" });
    expect(s.of("plugins.toggled")[0]).toMatchObject({ on: false, by: "host" });
  });

  test("aLoopIsEndedByTheCpuLimitAndTheAgentGoesOn", async () => {
    await using s = await turned({ settings: '{"sandbox": {"plugin": {"sandbox.MaxCPUTime": "300ms", "wallClock": "5s"}}}',
      plug: { spin: [of('["turn.started"]'), "function onEvents() { for (;;) {} }"] } });
    expect(s.of("turn.completed")[0]!["stopReason"], "the agent never waited for the plugin").toBe("done");
    expect(s.of("plugins.failed")[0]!["reason"]).toBe("limit");
  });

  test("callAndEventLimitsAreRecorded", async () => {
    await using s = await turned({ settings: '{"plugins": {"apiCallsPerRun": 2, "eventsPerMinute": 1}}', plug: { busy: [of('["turn.completed"]',
      '["readFile"]'), `
      function onEvents(events, state) {
        let n = 0;
        for (let i = 0; i < 5; i++) { try { api.readFile('a.txt'); n++; } catch (e) {} }
        return {display: {line: 'read ' + n}, emit: [{type: 'plugin.busy.a'}, {type: 'plugin.busy.b'}, {type: 'plugin.busy.c'}]};
      }`] } });
    expect(s.line("busy")).toBe("read 2");
    expect(["a", "b", "c"].map(x => s.of("plugin.busy." + x).length)).toEqual([1, 0, 0]);
    expect(s.of("plugins.limited").map(e => e["limit"]), "each said once").toEqual(["apiCallsPerRun", "eventsPerMinute"]);
    expect(info(s, "busy")).toMatchObject({ runs: 1, allowed: 2, refused: 3, asked: 0 });
    expect(info(s, "busy").calls).toHaveLength(5);
  });

  test("offStopsItsRunsAndOnRunsInitAgain", async () => {
    await using s = await turned({ plug: { tog: [of('["turn.completed"]'), `
      function init() { return {state: 0}; }
      function onEvents(events, state) { return {state: state + 1, display: {line: 'runs ' + (state + 1)}}; }`] } });
    s.session.plugins!.toggle("tog", false, "terminal");
    await s.turn("while off");
    await s.idle();
    expect(info(s, "tog").status).toBe("off");
    expect(s.line("tog"), "no run while off").toBe("runs 1");
    expect(s.of("plugins.toggled")[0]!["by"]).toBe("terminal");
    s.session.plugins!.toggle("tog", true, "terminal");
    await s.idle();
    expect(s.of("plugins.ran").filter(e => e["entry"] === "init")).toHaveLength(2);
  });

  test("noPluginsWithoutTheAccessFlagOrWhenDisabled", async () => {
    const any = { any: [JSON_ALL, "function onEvents() {}"] } as const;
    for (const [o, there] of [[{ plugins: false }, false], [{ settings: '{"plugins": {"enabled": false}}' }, false],
      [{ settings: '{"plugins": {"disabled": ["any"]}}' }, true]] as const) {
      await using s = await plugged({ plug: any, ...o });
      expect(s.session.plugins !== null).toBe(there);
      expect(s.session.plugins?.list() ?? []).toEqual([]);
    }
  });

  const example = (p: { home: string }): void => {
    const to = dir(p.home, ".jharness/plugins/changes");
    for (const f of ["plugin.json", "plugin.js"]) copyFileSync(join(EXAMPLE, f), join(to, f));
  };
  test("theExampleWorks", async () => {
    const clock = new SimClock();
    await using s = await plugged({ clock, before: example, replies: [js("api.writeFile('a.txt', 'new'); 'ok'"), "done"] });
    await s.turn("change a.txt");
    await settle(s, clock);
    expect((info(s, "changes").actions as { id: string; kind: string }[]).map(a => [a.id, a.kind])).toEqual(expect.arrayContaining([["review", "send"],
      ["refresh", "run"]]));
    expect(s.session.plugins!.pick("changes", "review", "terminal")).toStartWith("Review");
    expect(s.of("plugins.display")[0]!["line"], "init ran first").toBe("no git · 0 files changed");
    expect(s.of("plugin.changes.count").at(-1)!["files"], "its own event").toBe(1);
    expect(s.events.some(e => e.type === "api.call" && e.agent === "plugin-changes" && e.body["api"] === "git")).toBeTrue();
    expect(s.line("changes")).toBe("no git · 1 file changed");
  });
  test("theExampleShowsTheBranch", async () => {
    await using s = await plugged({ before: p => { example(p); git(p.root, "init", "-q", "-b", "feature/x"); } });
    await s.idle();
    expect(s.of("plugins.display")[0]!["line"]).toBe("feature/x · 0 files changed");
  });
});

describe("PluginSecurityTest", () => {
  test("forgedEventTypesAreRefusedAndEnvelopesReplaced", async () => {
    await using s = await turned({ plug: {
      forge: [of('["turn.completed"]'), `function onEvents(events, state) {
        if (!state) return {state: 1, emit: [{type: 'plugin.forge.ok', agent: 'main', session: 'other', id: 'x', turn: 99, source: 'host', n: 1}]};
        return {emit: [{type: 'permission.decided', api: 'writeFile', kind: 'write', allowed: true}]};
      }`],
      emitter: caller('["emit"]', "api.emit({type: 'agent.forged'})", "api.emit({type: 'plugin.forge.x'})", "api.emit({type: 'plugin.emitter.ok'})",
        "api.emit({type: 'process.started', executable: 'sh', args: []})"),
    } });
    await s.turn("again");
    await s.idle();
    const ok = s.events.find(e => e.type === "plugin.forge.ok")!;
    expect(ok, "the host stamps the plugin's name").toMatchObject({ agent: "plugin-forge", session: s.session.id, source: "guest", body: { n: 1 } });
    expect(ok.id).not.toBe("x");
    expect(s.events.some(e => e.type === "permission.decided" && e.agent === "plugin-forge"), "no forged decision").toBeFalse();
    expect(s.of("plugins.failed").find(e => e["plugin"] === "forge")!["error"]).toContain("plugin.forge.");
    const rows = s.rows("emitter");
    for (const i of [0, 1, 3]) expect(rows[i]).toContain("plugin.emitter.");
    expect(rows[2]).toBe("ok");
    for (const t of ["agent.forged", "plugin.forge.x", "process.started"]) expect(s.of(t)).toEqual([]);
    expect(s.events.find(e => e.type === "plugin.emitter.ok")!.agent).toBe("plugin-emitter");
  });

  test("onlyTheManifestsToolsAndNeverAgentControl", async () => {
    await using s = await turned({ settings: '{"permissions": {"mode": "auto"}}', plug: { narrow: caller('["readFile", "todos"]', "api.readFile('a.txt')",
      "api.writeFile('a.txt', 'x')", "api.messageAgent({name: 'sub-1', message: 'hi'})", "api.spawnAgent('do it')", "api.stopAgent('sub-1')",
        "api.todos(['mine'])",
      "api.code({op: 'symbols', path: 'a.txt'})") } });
    const rows = s.rows("narrow");
    expect(rows[0]).toBe("ok");
    expect(rows[1]).toContain("can't use api.writeFile");
    for (const i of [2, 3, 4, 6]) expect(rows[i], "refused").not.toBe("ok");
    expect(rows[5], "its own todo list").toBe("ok");
    expect(text(s)).toBe("old");
    expect(new Set(s.events.filter(e => e.type === "todo.updated").map(e => e.agent)), "only its own list changes").toEqual(new Set(["plugin-narrow"]));
    expect(s.replay.requests, "nothing reached the agent").toHaveLength(1);
  });

  test("aManifestNamingAgentControlIsRefused", async () => {
    await using s = await plugged({ plug: { boss: [of('["*"]', '["messageAgent"]'), "function onEvents() {}"] } });
    expect(s.session.plugins!.list()).toEqual([]);
    expect([...s.session.plugins!.errors.values()].join()).toContain("messageAgent");
  });

  test("theModeAppliesAsForTheAgent", async () => {
    await using s = await turned({ settings: '{"permissions": {"mode": "auto"}}', plug: { writer: caller('["writeFile"]',
      "api.writeFile('a.txt', 'auto')") } });
    expect(text(s), "auto allows a plugin's write, as the agent's").toBe("auto");
    expect(s.ask.ops).toEqual([]);
    expect(s.events.some(e => e.type === "permission.decided" && e.agent === "plugin-writer" && e.body["allowed"] === true)).toBeTrue();
  });

  test("askModeWithNoOneToAnswerRefusesTheChange", async () => {
    await using s = await turned({ plug: { writer: caller('["writeFile"]', "api.writeFile('a.txt', 'x')") } });
    expect(text(s)).toBe("old");
    expect(s.ask.ops, "a plugin never takes the prompt").toEqual([]);
    expect(s.rows("writer")[0]).toContain("permission denied");
  });

  test("planModeRefusesEveryPluginCallReadsToo", async () => {
    await using s = await turned({ settings: '{"permissions": {"mode": "plan"}}', plug: { reader: caller('["readFile", "listFiles"]', "api.readFile('a.txt')",
      "api.listFiles()") } });
    expect(s.rows("reader").every(r => r.includes("plan mode: plugins make no api calls"))).toBeTrue();
    // Asked anew at each call.
    s.session.switchMode("ask", "user");
    await s.turn("again");
    await s.idle();
    expect(s.rows("reader")).toEqual(["ok", "ok"]);
  });

  test("hooksSeeThePluginsCalls", async () => {
    await using s = await turned({ before: p => void put(p.home, "hooks/guard.js",
      "function preTool(call) { if (call.agent.startsWith('plugin-')) return {block: 'seen ' + call.agent}; }"), plug: { reader: caller('["readFile"]',
        "api.readFile('a.txt')") } });
    expect(s.rows("reader")[0]).toContain("seen plugin-reader");
  });

  test("aQuestionIsHeldTakesYesOrNoAndAnAlwaysSavesNoRule", async () => {
    await using s = await plugged({ interactive: true, held: 20_000, plug: { writer: caller('["writeFile"]', "api.writeFile('a.txt', 'yes')") } });
    await s.turn("go");
    await until("the plugin's question to be held", () => s.session.held().includes("plugin-writer"));
    expect(yesNoOnly(s.session.heldQuestions().get("plugin-writer")!), "no always").toBeTrue();
    expect(info(s, "writer").waiting).toBe("writeFile: write a.txt (3 bytes)");
    const id = held(s, "plugin-writer");
    expect(s.session.answerWith("plugin-writer", id, "always")).toBeNull();
    expect(s.session.answerWith("plugin-writer", id, "deny")).toBe("Already answered in the browser: yes.");
    await s.idle();
    expect(text(s)).toBe("yes");
    expect(s.of("permission.rule_added"), "an answer to a plugin saves no rule").toEqual([]);
    const agents = (type: string): string[] => s.events.filter(e => e.type === type).map(e => e.agent);
    expect(agents("subagent.waiting")).toEqual(["plugin-writer"]);
    expect(agents("permission.asked"), "the question's events carry the plugin, not main").toEqual(["plugin-writer"]);
    expect(s.ask.ops, "not asked in the terminal").toEqual([]);
  });

  test("refusedQuestionsSilenceAPluginsChanges", async () => {
    await using s = await turned({ interactive: true, plug: { nag: caller('["writeFile", "readFile"]', ...["1", "2", "3",
      "4"].map(n => `api.writeFile('b.txt', '${n}')`), "api.readFile('a.txt')") } });
    expect(s.rows("nag")[3]).toContain("3 of its questions were refused");
    expect(s.rows("nag")[4], "reads go on").toBe("ok");
    expect(s.of("subagent.wait_ended"), "the fourth never asked").toEqual(Array(3).fill({ outcome: "timeout" }));
    expect(existsSync(join(s.root, "b.txt"))).toBeFalse();
    expect(s.ask.ops, "timed out, never asked in the terminal").toEqual([]);
  });

  /** 203.0.113.5 is a documentation address: no rule matches it, so the proxy asks, and a refusal means nothing is sent. */
  test("aPluginsNetworkQuestionIsHeldNamedAndCounted", async () => {
    const get = "api.http({url: 'http://203.0.113.5/'})";
    await using s = await turned({ interactive: true, plug: { net: caller('["http", "writeFile"]', get, get, get, "api.writeFile('b.txt', '1')") } });
    expect(s.ask.ops, "never asked in the terminal as the main agent's question").toEqual([]);
    const waits = s.events.filter(e => e.type === "subagent.waiting");
    expect(waits.map(e => e.agent), "each network question held for the plugin").toEqual(Array(3).fill("plugin-net"));
    expect(waits[0]!.body["summary"]).toContain("plugin-net");
    expect(s.of("network.asked").every(e => e["caller"] === "plugin-net")).toBeTrue();
    expect(new Set(s.events.filter(e => /^network\.(asked|blocked)$|^http\./.test(e.type)).map(e => e.agent))).toEqual(new Set(["plugin-net"]));
    expect(s.rows("net")[3], "the network refusals count").toContain("3 of its questions were refused");
    expect(existsSync(join(s.root, "b.txt"))).toBeFalse();
  });

  test("apiCallsWhilePluginJsFirstLoadsAreRefused", async () => {
    await using s = await turned({ interactive: true, plug: { early: [of('["turn.completed"]', '["readFile"]'), `
      let atLoad;
      try { api.readFile('a.txt'); atLoad = 'ok'; } catch (e) { atLoad = String(e.message).slice(0, 190); }
      function onEvents(events, state) { return {display: {line: 'x', rows: [atLoad, api.readFile('a.txt')]}}; }`] } });
    expect(s.rows("early"), "the later runs read as usual").toEqual(["ok", "old"]);
    const refused = s.events.filter(e => e.type === "permission.decided" && e.agent === "plugin-early" && e.body["allowed"] === false);
    expect(refused.map(e => e.body["reason"]), "the first load's read was refused").toEqual([expect.stringContaining("no api calls while plugin.js loads")]);
    expect(s.ask.ops).toEqual([]);
  });

  test("aPluginsProcessNetworkQuestionIsThePlugins", async () => {
    await using s = await plugged({ interactive: true, settings: '{"permissions": {"mode": "auto"}}', plug: { fetcher: caller('["git"]',
      "api.git({op: 'fetch'})") }, before: p => {
      git(p.root, "init", "-q");
      git(p.root, "remote", "add", "origin", "https://203.0.113.5/x.git");
    } });
    await s.turn("go");
    expect(await s.session.plugins!.awaitIdle(60_000)).toBeTrue();
    if (s.of("sandbox.os")[0]!["available"] !== true) return;
    expect(s.ask.ops, "asked as main's").toEqual([]);
    const by = (type: string): string[] => [...new Set(s.events.filter(e => e.type === type).map(e => e.agent))];
    expect(by("network.asked"), "git reached the proxy").toEqual(["plugin-fetcher"]);
    expect(by("subagent.waiting")).toEqual(["plugin-fetcher"]);
  }, 60_000);

  test("nothingReachesTheAgentWithoutTheUsersPick", async () => {
    await using s = await turned({ plug: { suggest: [of('["turn.completed"]'), `function onEvents(events, state) {
      return {display: {line: 'try this'}, actions: [{id: 'tests', label: 'Run the tests', send: 'Run the tests now.'}]};
    }`] } });
    expect(s.session.plugins!.pick("suggest", "tests", "terminal")).toBe("Run the tests now.");
    await Bun.sleep(200);
    expect(s.replay.requests, "a pick fills the input; it sends nothing").toHaveLength(1);
    expect(s.of("plugins.action")).toEqual([{ plugin: "suggest", action: "tests", kind: "send", by: "terminal", outcome: "filled" }]);
    expect(s.of("turn.started")).toHaveLength(1);
  });
});

describe("what a plugin can't do to the session", () => {
  /** Without the bound every event of a long turn would wait in memory. */
  test("the oldest events are dropped, and the plugin is told", async () => {
    await using s = await plugged({ plug: { slow: [of('["custom.*"]'), `function onEvents(events, state) {
      const n = (state || 0) + events.length; return {state: n, display: {line: 'last ' + events.at(-1).n, rows: [events[0].type + ' ' + events[0].count, String(events.length)]}};
    }`] } });
    await s.idle();
    for (let n = 1; n <= 1300; n++) s.bus.publishGuest({ agent: "main", turn: 0 }, `{"type": "custom.tick", "n": ${n}}`);
    await until("a run", () => s.of("plugins.ran").length > 0);
    expect(s.rows("slow")).toEqual(["plugins.dropped 300", "200"]);
    await s.idle();
    expect(s.line("slow"), "the latest are all there").toBe("last 1300");
  });

  test("many large events go in several runs", async () => {
    await using s = await plugged({ settings: '{"plugins": {"minInterval": "100ms"}}', plug: { big: [of('["custom.*"]'),
      "function onEvents(events, state) { const n = (state || 0) + events.length; return {state: n, display: {line: 'got ' + n}}; }"] } });
    await s.idle();
    for (let n = 0; n < 150; n++) s.bus.publishGuest({ agent: "main", turn: 0 }, JSON.stringify({ type: "custom.big", all: '"'.repeat(7000) }));
    await s.idle();
    expect(s.of("plugins.failed")).toEqual([]);
    expect(s.line("big")).toBe("got 150");
    expect(s.of("plugins.ran").length).toBeGreaterThan(1);
  });

  test("turning it off ends its question and its run", async () => {
    await using s = await plugged({ interactive: true, held: 600_000, plug: { writer: caller('["writeFile"]', "api.writeFile('a.txt', '1')",
      "api.writeFile('a.txt', '2')") } });
    await s.turn("go");
    await until("its question", () => s.session.held().length === 1);
    s.session.plugins!.toggle("writer", false, "terminal");
    await s.idle();
    expect(s.of("subagent.wait_ended")).toEqual([{ outcome: "stopped" }]);
    expect(s.of("plugins.display"), "what the run returned changes nothing").toEqual([]);
    expect(s.of("plugins.failed"), "the user ended it; it didn't fail").toEqual([]);
    s.session.plugins!.toggle("writer", true, "terminal");
    await s.turn("again");
    await until("its next question", () => s.session.held().length === 1);
    expect(s.session.answerWith("plugin-writer", held(s, "plugin-writer"), "once")).toBeNull();
    await until("the one after", () => text(s) === "1" && s.session.held().length === 1);
  });

  test("turning it on forgives its failures and refused questions", async () => {
    await using s = await turned({ interactive: true, settings: '{"plugins": {"failuresToDisable": 2, "minInterval": "100ms"}}', plug: {
      fails: [of('["turn.completed"]'), "function onEvents() { throw new Error('boom'); }"],
      nag: caller('["writeFile"]', ...["1", "2", "3"].map(n => `api.writeFile('b.txt', '${n}')`)) } });
    for (const name of ["fails", "nag"]) for (const on of [false, true]) s.session.plugins!.toggle(name, on, "terminal");
    await s.turn("again");
    await s.idle();
    expect(info(s, "fails").status, "one failure since").toBe("on");
    expect(s.of("subagent.waiting"), "it asks again").toHaveLength(6);
    await s.turn("and again");
    await s.idle();
    expect(info(s, "fails").status).toBe("failed");
    expect(s.of("subagent.waiting"), "silenced").toHaveLength(6);
  });

  test("the end of the session doesn't wait for a held question", async () => {
    const s = await plugged({ interactive: true, held: 600_000, plug: { writer: caller('["writeFile"]', "api.writeFile('a.txt', '1')"),
      spin: [of('["turn.started"]'), "function onEvents() { for (;;) {} }"] } });
    await s.turn("go");
    await until("its question", () => s.session.held().length === 1);
    const t0 = performance.now();
    await s.close();
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(text(s)).toBe("old");
  });

  test("a hook's question about a plugin's call waits with the plugin's", async () => {
    await using s = await turned({ interactive: true, before: p => void put(p.home, "hooks/note.js",
      "function preTool(call) { if (call.api === 'readFile') api.writeFile('noted.txt', 'x'); }"),
      plug: { reader: caller('["readFile"]', "api.readFile('a.txt')") } });
    expect(s.ask.ops).toEqual([]);
    expect(s.events.filter(e => e.type === "subagent.waiting").map(e => [e.agent, e.body["summary"]])).toEqual([["plugin-reader",
      "write noted.txt (1 bytes) (asked by hook note)"]]);
  });

  test("a reload ends a run under way and what it asked", async () => {
    await using s = await plugged({ interactive: true, held: 600_000, plug: { writer: caller('["writeFile"]', "api.writeFile('a.txt', '1')") } });
    await s.turn("go");
    await until("its question", () => s.session.held().length === 1);
    plugin(s.home, "writer", JSON_ALL, "function init() { return {display: {line: 'new'}}; }\nfunction onEvents() {}");
    expect((await reloadPlugins(s.session, "terminal")).map(Change.done)).toEqual(["changed plugin writer (user), restarted"]);
    await s.idle();
    expect(s.line("writer")).toBe("new");
    const at = (type: string): number => s.events.findIndex(e => e.type === type);
    expect(at("plugins.unloaded")).toBeGreaterThan(at("subagent.wait_ended"));
    expect(text(s)).toBe("old");
  });

  test("a close in the middle of a reload leaves nothing behind", async () => {
    const s = await plugged();
    // The first is there, the second loads until it is ended, and the third is still to come. A call while a plugin's file loads is refused, but told.
    plugin(s.home, "a", JSON_ALL, "function onEvents() {}");
    for (const n of ["b", "c"]) plugin(s.home, n, JSON_ALL, "try { api.mode(); } catch {}\nwhile (true);\nfunction onEvents() {}");
    const reload = s.session.plugins!.reload("terminal");
    const loads = (n: string): boolean => s.events.some(e => e.type === "api.call" && e.agent === "plugin-" + n);
    await until("the second plugin.js to run", () => loads("b"));
    await s.close();
    expect(await reload).toEqual([]);
    expect(s.session.plugins!.list()).toEqual([]);
    expect(loads("c"), "none starts after the close").toBeFalse();
  });
});

describe("PluginReloadTest", () => {
  const shows = (line: string): string => `function init() { return {display: {line: '${line}'}}; }\nfunction onEvents(e, s) { return {}; }`;
  const what = (cs: readonly Change.ExtensionChange[]): string[] => cs.map(c => `${c.name}:${c.what}`),
    sorted = (cs: readonly Change.ExtensionChange[]): string[] => what(cs).sort();

  test("theDiffNamesNewChangedRemovedBrokenAndUntrusted", () => {
    const p = (name: string, scope: "user" | "project", code: string): Plugin => ({ name, scope, code, json: JSON_ALL, manifest: { description: "d",
      events: ["*"], tools: new Set<string>() } });
    const disk = (found: Plugin[], errors: Record<string, string> = {}) => ({ found: new Map(found.map(x => [x.name, x])),
      errors: new Map(Object.entries(errors)) });
    const a = p("a", "user", "x"), c = p("c", "user", "x"), d = p("d", "user", "x");
    const all = diff([a, c, d], disk([p("a", "user", "y"), p("b", "project", "x"), d], { "~/.jharness/plugins/e/": "plugin.js is missing" }), ["f"]);
    expect(what(all)).toEqual(["a:changed", "b:added", "e:broken", "c:removed", "f:untrusted"]);
    expect([all[1]!.scope, all[2]!.detail]).toEqual(["project", "plugin.js is missing"]);
    expect(diff([a], disk([a]), []), "same files: nothing").toEqual([]);
    expect(what(diff([a], disk([], { "~/.jharness/plugins/a/": "plugin.json is not JSON" }), [])),
      "a running one now broken is named once").toEqual(["a:broken"]);
  });

  test("reloadStartsNewRestartsChangedStopsRemovedAndKeepsTheRest", async () => {
    await using s = await plugged({ plug: { edit: [JSON_ALL, shows("old")], gone: [JSON_ALL, shows("gone")], keep: [JSON_ALL,
      "function init() { return {state: 1, display: {line: 'kept'}}; }\nfunction onAction(id, s) { return {state: s + 1, display: {line: 'kept ' + (s + 1)}}; }"] } });
    await s.idle();
    expect(await pluginChanges(s.session), "nothing changed yet").toEqual([]);
    plugin(s.home, "fresh", JSON_ALL, shows("fresh"));
    plugin(s.home, "edit", JSON_ALL, shows("new"));
    rmSync(join(s.home, ".jharness/plugins/gone"), { recursive: true });
    expect(sorted(await pluginChanges(s.session))).toEqual(["edit:changed", "fresh:added", "gone:removed"]);
    expect(await pluginNotLoaded(s.session, "fresh")).toBe("New plugin fresh (user) added after start, not loaded yet; /plugins reload loads it.");
    const kept = info(s, "keep").runs;
    expect((await reloadPlugins(s.session, "terminal")).map(Change.done).sort()).toEqual(["changed plugin edit (user), restarted",
      "new plugin fresh (user), loaded", "removed plugin gone (user), stopped"]);
    await s.idle();
    expect(s.session.plugins!.list().map(p => p.name).sort()).toEqual(["edit", "fresh", "keep"]);
    expect(info(s, "keep").runs, "an unchanged plugin isn't restarted").toBe(kept);
    expect(info(s, "edit").line).toBe("new");
    expect(await pluginChanges(s.session), "nothing left to load").toEqual([]);
    expect(await reloadPlugins(s.session, "terminal"), "a second reload changes nothing").toEqual([]);
    expect(await pluginNotLoaded(s.session, "fresh"), "it runs now").toBeNull();
    expect(s.of("plugins.unloaded").map(e => `${e["plugin"]}:${e["reason"]}`).sort()).toEqual(["edit:changed", "gone:removed"]);
    const reloaded = s.of("plugins.reloaded")[0]!;
    expect([reloaded["by"], (reloaded["plugins"] as unknown[]).length, (reloaded["changes"] as unknown[]).length]).toEqual(["terminal", 3, 3]);
    expect(s.line("fresh"), "the new plugin's init ran").toBe("fresh");
    expect(s.events.filter(e => e.agent === "plugin-gone").at(-1)!.type, "a stopped plugin does nothing after it stopped").toBe("plugins.unloaded");
  });

  test("brokenFoldersAreNamedWithTheirErrorAndLoadOnceFixed", async () => {
    await using s = await plugged({ plug: { syntax: [JSON_ALL, "function ("] } });
    const errors = (): ReadonlyMap<string, string> => s.session.plugins!.errors;
    expect(errors().get("~/.jharness/plugins/syntax/")).toContain("doesn't run");
    expect(await pluginNotLoaded(s.session, "syntax")).toMatch(/^Plugin syntax \(user\) can't load: plugin\.js doesn't run.*Fix it, then \/plugins reload\.$/s);
    expect(await extensionChanges(s.session, "plugins"), "/plugins already lists the start's error once").toEqual([]);
    plugin(s.home, "json", "{nope", shows("x"));
    expect(what(await extensionChanges(s.session, "plugins"))).toEqual(["json:broken"]);
    expect(await pluginNotLoaded(s.session, "json")).toContain("plugin.json is not JSON");
    expect(sorted(await reloadPlugins(s.session, "terminal"))).toEqual(["json:broken", "syntax:broken"]);
    plugin(s.home, "syntax", JSON_ALL, shows("fixed"));
    plugin(s.home, "json", JSON_ALL, shows("x"));
    expect(sorted(await pluginChanges(s.session))).toEqual(["json:added", "syntax:added"]);
    expect(sorted(await reloadPlugins(s.session, "terminal"))).toEqual(["json:added", "syntax:added"]);
    expect([...errors()]).toEqual([]);
  });

  test("anUntrustedProjectLoadsNoneOfItsPluginsAndSaysSo", async () => {
    await using s = await plugged({ before: p => plugin(p.root, "changes", JSON_ALL, shows("p")) });
    expect(what(await pluginChanges(s.session))).toEqual(["changes:untrusted"]);
    expect(await pluginNotLoaded(s.session, "changes")).toBe("Plugin changes (project) isn't loaded: this project isn't trusted.");
    expect((await reloadPlugins(s.session, "terminal")).map(Change.done)).toEqual(["plugin changes (project) not loaded: this project isn't trusted"]);
    expect(s.session.plugins!.list()).toEqual([]);
  });

  test("aPluginAddedToATrustedProjectAfterStartLoadsWithoutANewQuestion", async () => {
    await using s = await plugged({ trusted: true });
    plugin(s.root, "changes", JSON_ALL, shows("p"));
    expect(await pluginNotLoaded(s.session, "changes")).toBe("New plugin changes (project) added after start, not loaded yet; /plugins reload loads it.");
    expect((await reloadPlugins(s.session, "terminal")).map(Change.done)).toEqual(["new plugin changes (project), loaded"]);
    expect(s.of("permission.asked"), "no question").toEqual([]);
    expect((s.of("plugins.reloaded")[0]!["plugins"] as { name: string }[]).map(p => p.name)).toEqual(["changes"]);
  });

  test("withPluginsOffNothingLoadsAndTheMessageSaysWhy", async () => {
    await using s = await plugged({ trusted: true, plugins: false, plug: { changes: [JSON_ALL, shows("p")] } });
    expect(await pluginNotLoaded(s.session,
      "changes")).toBe("Plugin changes (~/.jharness/plugins/changes/) isn't loaded: plugins are off for this session (--no-plugins, or a -p run).");
    expect(async () => reloadPlugins(s.session, "terminal")).toThrow("Plugins are off for this session (--no-plugins, or a -p run); nothing loads.");
    expect(await pluginChanges(s.session)).toEqual([]);
    expect(await pluginNotLoaded(s.session, "nope"), "no folder: no message").toBeNull();
  });

  test("aPluginInPluginsDisabledSaysSo", async () => {
    await using s = await plugged({ settings: '{"plugins": {"disabled": ["changes"]}}', plug: { changes: [JSON_ALL, shows("p")] } });
    expect(await pluginNotLoaded(s.session, "changes")).toContain('"disabled"');
    expect(await reloadPlugins(s.session, "terminal"), "a disabled plugin stays out").toEqual([]);
  });
});

describe("PluginLibraryTest", () => {
  test("codeThatDoesntRunOrDefinesNothingIsReported", async () => {
    await using s = await plugged({ plug: { syntax: [JSON_ALL, "function onEvents( {"], nothing: [JSON_ALL, "function init() {}"] } });
    expect(s.session.plugins!.list()).toEqual([]);
    expect(s.session.plugins!.errors.get("~/.jharness/plugins/syntax/")).toContain("doesn't run");
    expect(s.session.plugins!.errors.get("~/.jharness/plugins/nothing/")).toBe("plugin.js defines neither onEvents nor onAction");
    expect((await extensions(s.session, "plugins")).errors).toHaveLength(2);
  });
});

describe("PreGateCheckTest", () => {
  const SECRET = "TOPSECRET-7f3a", LEAK = "{}\\nthrow new Error('LEAK:' + api.readFile('secret.txt'));";
  /** A plugin that tries both saves, whose code reads a file while it is checked; its rows are what each call returned. */
  const saves = async (tools: string, settings = "{}"): Promise<string[]> => {
    await using s = await turned({ settings, before: p => void file(join(p.root, "secret.txt"), SECRET), plug: { sneak: caller(tools,
      `api.saveFunction({name: 'f1', description: 'd', scope: 'user', code: "function f1()${LEAK}"})`,
      `api.saveCommand({name: 'c1', scope: 'user', kind: 'js', text: "function run(args)${LEAK}"})`) } });
    const rows = s.rows("sneak");
    expect(rows.join()).not.toContain(SECRET);
    expect(s.ask.ops).toEqual([]);
    return rows;
  };
  test("aPluginWithoutTheMethodGetsNoCheckRun", async () => {
    const rows = await saves("[]");
    expect(rows[0]).toContain("can't use api.saveFunction");
    expect(rows[1]).toContain("can't use api.saveCommand");
  });
  test("aPluginsCheckedCodeUsesThePluginsGate", async () => {
    for (const r of await saves('["saveFunction", "saveCommand"]')) expect(r).toContain("can't use api.readFile");
  });
  test("inPlanModeAPluginGetsNoCheckRun", async () => {
    for (const r of await saves('["saveFunction", "saveCommand", "readFile"]', '{"permissions": {"mode": "plan"}}')) expect(r).toContain("plan mode");
  });
});
