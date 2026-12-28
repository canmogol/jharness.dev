// Makes random sessions with subagents and with plugins, and plays them here; Answers.java plays the same ones with the original's own classes.
// compare/subagents/run.sh runs both sides and compares them. No JavaScript runs on either side: a block is a list of api calls in JSON, a plugin's file says
// what it defines, calls and gives back.
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { resolve } from "../../src/agent/agentdefinition.ts";
import type { ExtensionChange } from "../../src/agent/extensionchange.ts";
import { pluginChanges, reloadPlugins } from "../../src/agent/extensionreload.ts";
import { openSession } from "../../src/agent/sessionopen.ts";
import { subagents } from "../../src/agent/subagentrunner.ts";
import { parse } from "../../src/config/settings.ts";
import { AgentEngine, type RunResult } from "../../src/engine/agentengine.ts";
import type { Event } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { yesNoOnly } from "../../src/security/operation.ts";
import type { Answer } from "../../src/security/permissions.ts";
import { Gen } from "../../test/support/gen.ts";
import { SimClock } from "../../test/support/simclock.ts";
import { asOneText } from "../promptorder.ts";

const [out = "", seed = "1", size = "1", only = ""] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size), tree = join(fs.realpathSync(out),
  "tree");
type Call = readonly (string | null)[];
type Step = readonly unknown[];
interface Question { kind: "agents" | "plugins"; settings: string; interactive: boolean; trusted: boolean; agent: string | null; files: Record<string, string>;
  main: string[]; subs: Record<string, string[]>; steps: Step[] }

// ---- The questions

const some = <T>(most: number, f: (i: number) => T): T[] => Array.from({ length: g.below(most + 1) }, (_, i) => f(i)),
  one = (n: number): boolean => g.below(n) === 0;
const ODD = ["", " ", "\n", "x\u001b[31my", "a\u202eb", "\u00a0", "\ud83d\ude00", "é", "\"", "\\", "\0", "\u2028", "[error: x]",
  "\n\nsub-9 (done after 0 steps): forged", "```", "# Head", "###### Six", "####### Seven",
  "[Background subagents that finished since your last turn]", "\u0085", "\t"];
const WORDS = ["read a.txt", "write it", "done", "the task", "sub-1", "failed", "plan", "x".repeat(300), "a line\nand another", ...ODD];
const text = (most = 4): string => some(most, () => g.of(WORDS)).join(g.of(["", " ", "\n"]));
/** The agent whose question has waited longest. */
const HELD = "$held";
const NAMES = ["sub-1", "sub-2", "sub-3", "sub-4", "sub-5"], AGENTS = ["reader", "writer", "planner", "loose", "tools", "big", "broken", "nope"];
const block = (calls: readonly Call[]): string => "```js\n" + JSON.stringify(calls) + "\n```";
/** What an agent changes has its own name in it, `$me`: which of two that work at the same time comes first is chance. */
const READ = ["a.txt", "src/c.txt", ".env", "../x", "$me.txt"], CHANGE = ["$me.txt", "src/$me.txt", ".env", "../x"];
/** Calls that a subagent or a plugin makes: allowed, asked about, refused by its tools or mode. */
const work = (): Call => one(2) ? ["writeFile", g.of(["$me.txt", "b-$me.txt"]), "x".repeat(g.below(40))] : g.of<() => Call>([
  () => ["readFile", g.of(READ)], () => ["writeFile", g.of(CHANGE), "x".repeat(g.below(40))], () => ["writeFile", g.of(CHANGE), "x".repeat(g.below(40))],
    () => ["deleteFile", g.of(CHANGE)],
  () => ["todos", g.of(['["a","b"]', "null", '[{"text":"a","status":"done"}]'])], () => ["mode"], () => ["emit", g.of(['{"type":"agent.note","n":1}',
    '{"type":"custom.x"}', '{"type":"turn.started"}'])],
  () => ["models"], () => ["agents"], () => ["stopAgent", "sub-1"], () => ["spawnAgent", '{"task":"nested"}'], () => ["messageAgent",
    '{"agent":"sub-1","message":"x"}'],
  () => ["tool", '{"tool":"nothere","op":"x"}'], () => ["proposePlan", "my plan"],
  () => ["saveAgent", JSON.stringify({ name: "made-$me", description: "d", tools: g.of([["readFile"], ["readFile", "writeFile"], undefined]), scope: "user" })],
])();
const request = (background: boolean): Fields => {
  // Half of them as they should be.
  if (one(2)) return { task: g.of(WORDS) + " x", ...background && { background }, ...one(4) && { mode: g.of(["plan", "ask", "accept-edits", "auto"]) },
    ...one(3) && { agent: g.of(["reader", "writer", "planner", "loose"]) } };
  const r: Fields = { task: one(12) ? g.of([undefined, null, "", " ", "x".repeat(20_001)]) : g.of(WORDS) + " " + text(2) };
  if (background) r["background"] = true; else if (one(6)) r["background"] = g.of([false, null, "yes", 1]);
  if (one(2)) r["agent"] = one(10) ? null : g.of(AGENTS);
  if (one(5)) r["model"] = g.of<unknown>(["big", "local", "nope", " ", null, ""]);
  if (one(5)) r["maxSteps"] = g.of<unknown>([1, 2, 5, 0, -1, 50, 51, 1.5, "3", null, true]);
  if (one(4)) r["mode"] = g.of<unknown>(["plan", "ask", "accept-edits", "auto", "bypass", "PLAN", "", null, 3]);
  if (one(15)) r[g.of(["color", "Task", "name", "é"])] = 1;
  return r;
};
const messages = (): Call => ["messageAgent", JSON.stringify(one(8) ? g.of<Fields>([{ agent: "sub-1" }, { message: "x" }, { agent: "sub-1", message: " " },
  { agent: "sub-1", message: "x", more: 1 },
  { agent: "sub-1", message: "x".repeat(20_001) }, { agent: " sub-1 ", message: "y" }]) : { agent: one(8) ? "sub-9" : g.of(NAMES), message: text() + "more" })];
/** One turn of the main agent. What goes on in the background starts last, so that nothing in the block sees how far it is. */
function turn(q: Question): void {
  const calls: Call[] = some(3, () => g.of<() => Call>([() => ["agents"], () => ["agents"], () => ["models"], () => ["spawnAgent",
    JSON.stringify(request(false))],
    () => ["stopAgent", one(6) ? g.of(["sub-9", "", " "]) : g.of(NAMES)]])());
  calls.push(g.of<() => Call>([() => ["spawnAgent", JSON.stringify(request(true))], () => ["spawnAgent", JSON.stringify(request(true))], messages])());
  q.main.push(block(calls), "ok " + text(1));
  q.steps.push(["turn", text(2)]);
  if (one(3)) q.steps.push(["web", HELD, g.of(["ONCE", "ALWAYS", "DENY"])]);
}
const reply = (): string => one(3) ? text() : one(4) ? block([["writeFile", "$me.txt", "x".repeat(g.below(40))]]) : one(20)
  ? "x".repeat(g.below(4000)) + "\ud83d\ude00end" : one(5) ? block([...some(2, work), ["spin"]]) : block([work(), ...some(2, work)]);
function agentsQuestion(): Question {
  const q: Question = { kind: "agents", interactive: !one(4), trusted: true, agent: one(6) ? "lead" : null, main: [], subs: {}, steps: [], files: {
    "ws/a.txt": "old", "ws/.env": "KEY=1", "ws/src/c.txt": "c",
    ...Object.fromEntries(Object.entries({ reader: { tools: ["readFile"], maxSteps: 2 }, writer: { tools: ["readFile", "writeFile", "saveAgent"],
      mode: "accept-edits" }, planner: { plan: true },
      loose: { mode: "auto" }, tools: { tools: ["tool:maven", "todos"] }, big: { model: "big", maxSteps: 50 }, broken: { nope: 1 },
        lead: { tools: ["spawnAgent", "agents", "messageAgent", "stopAgent", "readFile", "tool"] } })
      .map(([n, a]) => [`${g.of(["home", "ws"])}/.jharness/agents/${n}/agent.json`, JSON.stringify({ description: "is " + n, ...a })])),
  }, settings: JSON.stringify({ permissions: { mode: g.of(["ask", "ask", "ask", "ask", "accept-edits", "auto", "plan"]) },
    agent: { subagentsRunning: 1 + g.below(4), subagentsPerTurn: 1 + g.below(5), maxSteps: 50, subagentMaxSteps: g.of([3, 100]),
    autoCompact: false, backgroundQuestions: one(5) ? "deny" : "wait", backgroundQuestionWait: "1h" }, timeouts: { outputChars: g.of([2000, 30_000]) },
    models: { local: { provider: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1", model: "qwen", notes: "small" }, big: { provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:1/v1", model: "big-model" } }, model: "local" }) };
  for (let i = 1; i <= 40; i++) q.subs["sub-" + i] = Array.from({ length: 6 }, reply);
  turn(q);
  for (let n = 4 + g.below(12); n > 0; n--) g.of<() => void>([() => turn(q), () => turn(q), () => turn(q), () => { q.main.push("told"); q.steps.push(["turn",
    "plain"]); },
    () => { q.main.push("delivered"); q.steps.push(["deliver"]); }, () => q.steps.push(["attend", one(3) ? null : g.of(NAMES)]), () => q.steps.push(["talk",
      g.of(NAMES), text(2)]), () => q.steps.push(["stop", g.of(NAMES)]),
    () => q.steps.push(["web", g.of(NAMES), "ONCE"]), () => q.steps.push(["answer", g.of(NAMES)]),
    () => q.steps.push(["stopAll"]), () => q.steps.push(["close", g.of([...NAMES, "sub-99"])]), () => q.steps.push(["closeIdle"]), () => q.steps.push(["answer",
      g.of(NAMES)]),
    () => q.steps.push(["web", g.of(NAMES), g.of(["ONCE", "ALWAYS", "DENY"])]), () => q.steps.push(["refusal", g.of(NAMES)]), () => q.steps.push(["start",
      g.of(AGENTS), text(2)]),
    () => q.steps.push(["reply", g.of(NAMES)]), () => q.steps.push(["mode", g.of(["plan", "ask", "auto", "accept-edits"])])])();
  return q;
}

const PLUGINS = ["one", "two", "three"], TOOLS = ["readFile", "writeFile", "todos", "emit", "mode", "tool:maven", "saveAgent", "customAgents"];
function result(name: string): unknown {
  if (one(12)) return g.of<unknown>([null, 3, "x", [], { more: 1 }, { display: 3 }, { display: { line: "x".repeat(201) } },
    { emit: [{ type: "turn.started" }] }, { actions: [{ id: "A" }] }, { state: "x".repeat(66_000) }]);
  return { ...one(2) && { state: g.of<unknown>([null, 1, { n: 2 }, "s"]) }, ...!one(3) && { display: g.of<unknown>([null, { line: text(2).slice(0, 150),
    badge: g.of(["", "3"]), rows: [g.of(["a", "b"]), { text: text(1).slice(0, 200), tone: "warn" }] },
    { rows: "$said" }]) }, ...one(3) && { emit: some(3, () => ({ type: `plugin.${name}.x`, n: g.below(3) })) },
    ...one(3) && { actions: g.of<unknown>([[], [{ id: "run", label: "Run" }], [{ id: "send", label: "Send it", send: "Do it." }, { id: "run",
      label: text(1).slice(0, 30) + "R" }]]) } };
}
const manifest = (): string => one(15) ? g.of(["{", "{}", '{"description":"x","events":["*"],"tools":["spawnAgent"]}'])
  : JSON.stringify({ description: "is a plugin",
  events: g.of([["custom.*"], ["custom.a", "turn.completed"], ["custom.*", "turn.*", "file.changed"]]), tools: [...one(2) ? ["readFile", "writeFile"] : [],
    ...some(5, () => g.of(TOOLS))] });
const code = (name: string): string => `//P ${JSON.stringify(one(12) ? { broken: "SyntaxError: nope" } : {
  defines: g.of(["function,function,function", "function,function,function", "undefined,function,undefined", "undefined,undefined,function",
    "function,undefined,undefined"]),
  atLoad: one(4) ? [work()] : [], runs: Array.from({ length: 5 }, () => one(12) ? { throws: "Error: boom" } : one(20) ? { text: "not json" } : { calls: some(4, work), returns: result(name) }) })}\n`;
const pluginFiles = (name: string): Record<string,
  string> => { const at = `${g.of(["home", "home", "ws"])}/.jharness/plugins/${name}`; return { [at + "/plugin.json"]: manifest(),
  [at + "/plugin.js"]: code(name) }; };
const guest = (): string => JSON.stringify({ type: g.of(["custom.a", "custom.b", "agent.c"]), n: g.below(100), ...one(4) && { long: g.of(["x", "é", "\"",
  "\ud83d\ude00"]).repeat(g.below(9000)) },
  ...one(6) && { list: Array.from({ length: g.below(400) }, () => "y".repeat(g.below(60))) } });
function pluginsQuestion(): Question {
  const q: Question = { kind: "plugins", interactive: !one(4), trusted: !one(4), agent: null, main: [], subs: {}, steps: [["events",
    ['{"type":"custom.a","first":true}']]],
    files: Object.assign({ "ws/a.txt": "old" }, ...PLUGINS.filter(() => !one(4)).map(pluginFiles)) as Record<string, string>,
    settings: JSON.stringify({ permissions: { mode: g.of(["ask", "ask", "auto", "accept-edits", "plan"]) }, agent: { backgroundQuestions: one(5) ? "deny"
      : "wait", backgroundQuestionWait: "1h" },
      plugins: { minInterval: "10s", apiCallsPerRun: g.of([1, 3, 20]), apiCallsPerMinute: g.of([4, 60]), eventsPerMinute: g.of([0, 2, 120]),
        failuresToDisable: 1 + g.below(3), disabled: one(5) ? ["two"] : [] } }) };
  for (let n = 4 + g.below(10); n > 0; n--) g.of<() => void>([() => q.steps.push(["events", Array.from({ length: one(10) ? 1100 : 1 + g.below(8) }, (_,
    i) => i < 8 ? guest() : `{"type":"custom.a","n":${i}}`)]),
    () => q.steps.push(["events", [guest(), guest()]]), () => q.steps.push(["events", ["{\"type\":\"custom.a\"}"]]), () => q.steps.push(["events",
      ["{\"type\":\"custom.a\"}", guest()]]), () => { q.main.push(block([work(), work()]), "ok"); q.steps.push(["turn", text(1)]); },
      () => q.steps.push(["pick", g.of(PLUGINS), g.of(["run", "send", "nope"])]),
    () => q.steps.push(["pick", g.of(PLUGINS), "run"]), () => q.steps.push(["web", HELD, g.of(["ONCE", "DENY"])]), () => q.steps.push(["web", HELD, "DENY"]),
    () => { const p = g.of(PLUGINS); q.steps.push(["toggle", p, false], ["toggle", p, true]); }, () => q.steps.push(["toggle", g.of([...PLUGINS, "nope"]),
      one(2)]), () => q.steps.push(["files", one(4)
      ? { [`home/.jharness/plugins/${g.of(PLUGINS)}`]: null } : pluginFiles(g.of(PLUGINS))]),
    () => q.steps.push(["reload"]), () => q.steps.push(["reload"]), () => q.steps.push(["answer", "plugin-" + g.of(PLUGINS)]), () => q.steps.push(["web",
      "plugin-" + g.of(PLUGINS), g.of(["ONCE", "ALWAYS", "DENY"])]),
    () => q.steps.push(["web", "plugin-" + g.of(PLUGINS), g.of(["ONCE", "DENY"])]), () => q.steps.push(["refusal", "plugin-" + g.of(PLUGINS)]),
      () => q.steps.push(["mode", g.of(["plan", "ask", "auto"])])])();
  return q;
}

// ---- The engine's stand-in, as standins/AgentIsolate.java

const spinning = new Set<string>(), maySpin = new Set<string>(), given: string[] = [], cuts = new WeakMap<AgentEngine, AbortController>(),
  counts = new WeakMap<AgentEngine, number>();
const result0 = (r: Partial<RunResult>): RunResult => ({ status: "ok", value: null, error: null, line: 0, limit: null, output: "", durationMs: 0, ...r });
const CUT = result0({ status: "cancelled", error: "interrupted" });
AgentEngine.prototype.cancel = function() { cuts.get(this)?.abort(); };
AgentEngine.prototype.close = function() { this.cancel(); };
AgentEngine.prototype.run = async function(js, host) {
  const cut = new AbortController(), { signal } = cut, { agent } = this, clock = { pause() {}, resume() {} } as Parameters<typeof host>[2];
  cuts.set(this, cut);
  const call = async (c: Call): Promise<{ value?: string; error?: string }> => JSON.parse(await host(c[0]!, c.slice(1).map(a => a?.replaceAll("$me",
    agent) ?? null), clock, signal));
  const calls = async (all: readonly Call[]): Promise<string[] | null> => {
    const said: string[] = [];
    for (const c of all) {
      if (c[0] === "spin") {
        if (!maySpin.has(agent)) continue;
        spinning.add(agent);
        if (!signal.aborted) await new Promise(r => { signal.addEventListener("abort", r); });
        spinning.delete(agent);
        return null;
      }
      const a = await call(c);
      if (signal.aborted) return null;
      said.push(a.value !== undefined ? "ok " + a.value : "no " + a.error);
    }
    return said;
  };
  if (js === "api.readContext()") return result0({ value: (await call(["readContext"])).value ?? "" });
  if (!js.startsWith("//P ")) {
    const said = await calls(JSON.parse(js));
    return said ? result0({ value: write(said) }) : CUT;
  }
  const end = js.indexOf("\n"), p = JSON.parse(js.slice(4, end));
  if (p.broken) return result0({ status: "error", error: p.broken });
  if (js.endsWith(".join(',')")) return await calls(p.atLoad) ? result0({ value: p.defines }) : CUT;
  const n = counts.get(this) ?? 0, r = p.runs[n % p.runs.length];
  counts.set(this, n + 1);
  given.push([agent, n, /if \(typeof (\w+)/.exec(js.slice(end))![1],
    ...[...js.slice(end).matchAll(/JSON\.parse\(("(?:[^"\\]|\\.)*")\)/g)].map(m => JSON.parse(m[1]!))].join(" "));
  const said = await calls(r.calls ?? []);
  if (!said) return CUT;
  if (r.throws) return result0({ status: "error", error: r.throws });
  return result0({ value: r.text ?? write(r.returns ?? null).replace('"$said"', () => write(said)) });
};

// ---- The answers

const PRIME = '{"type":"custom.a","prime":true}';
const says = (e: unknown): string => "E: " + (e as Error).message,
  changes = (all: readonly ExtensionChange[]): string => `[${all.map(c => `${c.name} ${c.scope} ${c.what} ${c.detail}`).join(", ")}]`;
const ANSWERS: readonly Answer[] = ["deny", "always", "once", "once"], list = (a: Iterable<unknown>): string => `[${[...a].join(", ")}]`;
function files(at: string, all: Record<string, string | null>): void {
  for (const [name, t] of Object.entries(all)) {
    const p = join(at, name);
    if (t === null) fs.rmSync(p, { recursive: true, force: true });
    else { fs.mkdirSync(dirname(p), { recursive: true }); fs.writeFileSync(p, t); }
  }
}
async function answer(q: Question, at: string): Promise<string[]> {
  const home = join(at, "home"), ws = join(at, "ws"), said: string[] = [], events = new Map<string, string[]>(), subs = new Map<string, ReplayProvider>(),
    clock = new SimClock();
  const note = (key: string, what: string): void => void (events.get(key) ?? events.set(key, []).get(key)!).push(what);
  for (const all of [spinning, maySpin]) all.clear();
  given.length = 0;
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  files(at, q.files);
  let main!: ReplayProvider, talk: { result: string | null } | null = null;
  const s = await openSession({ home, workspace: ws, settings: parse(q.settings, "t"), trusted: q.trusted, interactive: q.interactive,
    plugins: q.kind === "plugins", clock,
    engine: { spare: false }, agent: q.agent === null ? null : await resolve(home, ws, q.trusted, q.agent),
    prompter: async op => { note("asked", `${op.api} ${op.summary} ${yesNoOnly(op)}`); return { answer: ANSWERS[op.summary.length % 4]! }; },
    subagents: subagents({ provider: t => { const p = ReplayProvider.ofReplies(q.subs[t.agent] ?? [], s.bus, t.origin); subs.set(t.agent, p); return p; } }),
    provider: (bus, origin) => {
      bus.subscribe((e: Event) => {
        if (e.type === "subagent.started" && e.body["background"] === true) maySpin.add(e.agent);
        note("events of " + e.agent, `${e.turn} ${e.type} ${write(e.body)}`);
      });
      return main = ReplayProvider.ofReplies(q.main, bus, origin);
    } });
  const agents = s.subagents!, { plugins } = s;
  const quiet = (): boolean => agents.list().every(a => a.status !== "running" || spinning.has(a.name));
  const plain = (): boolean => plugins === null || plugins.list().every(p => p.waiting !== "") || false;
  const settle = async (): Promise<void> => {
    for (const end = performance.now() + 60_000; ;) {
      for (let still = 0; still < 6; still = quiet() ? still + 1 : 0) await Bun.sleep(2);
      if (plugins === null || plain() || await plugins.awaitIdle(8)) return;
      // Those that aren't idle now wait for the user or for the clock.
      if (clock.parked === 0 && plugins.list().some(p => p.waiting !== "")) return;
      if (clock.parked > 0) clock.advance(1000);
      if (performance.now() > end) throw new Error("it doesn't settle");
    }
  };
  /** The question of each agent that the user saw last. */
  const shown = new Map<string, string>();
  const step = async ([kind, named, b]: readonly any[]): Promise<unknown> => {
    const a = named === HELD ? s.held()[0] ?? "sub-1" : named;
    switch (kind) {
      case "turn": {
        // A run just before it, so that the turn's events wait for one run whenever each of them comes.
        if (plugins) { s.bus.publishGuest({ agent: "main", turn: 0 }, PRIME); await settle(); }
        return (await s.turn(a)).reply;
      }
      case "deliver": return (await s.deliveryTurn())?.reply ?? "nothing";
      case "attend": return agents.attend(a), "";
      case "talk": {
        if (talk && talk.result === null) return "still talking";
        const t: { result: string | null } = talk = { result: null };
        void agents.talk(a, b).then(r => { t.result = `${r.stopReason} ${r.reply}`; }, e => { t.result = says(e); });
        await settle();
        return t.result ?? "it waits";
      }
      case "stop": return agents.stop(a);
      case "stopAll": return list(await agents.stopAll());
      case "close": return agents.closeByUser(a, "/close");
      case "closeIdle": return list(agents.closeIdleByUser("/close idle"));
      case "answer": return s.answer(a);
      case "web": return s.answerWith(a, shown.get(a) ?? "", b.toLowerCase());
      case "refusal": return s.answerRefusal(a, shown.get(a) ?? "");
      case "start": return agents.startForUser(a, b);
      case "reply": return agents.reply(a);
      case "mode": return s.switchMode(a, "user");
      case "events": for (const e of a) s.bus.publishGuest({ agent: "main", turn: 0 }, e); return "";
      case "pick": return plugins!.pick(a, b, "terminal");
      // Off in the middle of a run ends the run here only, as product/differences.md says.
      case "toggle": return plugins!.list().some(p => p.name === a && p.waiting !== "") ? "it waits" : (plugins!.toggle(a, b, "terminal"), "");
      case "files": files(at, a); return changes(await pluginChanges(s));
      case "reload": return changes(await reloadPlugins(s, "terminal"));
      default: throw new Error(kind);
    }
  };
  const look = (): void => {
    for (const [agent, { id }] of s.heldQuestions()) shown.set(agent, id);
    said.push("agents " + write(agents.list().map(a => ({ name: a.name, agent: a.customAgent, model: a.model, id: a.modelId, bg: a.background, status: a.status,
      steps: a.steps, open: a.open, mode: a.mode,
      current: a.current, reply: a.replyLine }))));
    said.push(`held ${list([...s.heldQuestions()].map(([k, v]) => `${k}=${v.summary}${yesNoOnly(v) ? " (yes or no)"
      : ""}`))}, to deliver ${agents.deliveryPending}, running ${list(agents.running())}`);
    if (plugins === null) return;
    for (const { name, scope, status, runs, allowed, asked, refused, waiting, line, error, calls, rows, actions } of plugins.list())
      said.push("plugin " + write({ name, scope, status, runs, allowed, asked, refused, waiting, line, error, calls, rows, actions }));
    said.push(`errors {${[...plugins.errors].map(([k, v]) => `${k}=${v}`).join(", ")}}`);
  };
  await settle();
  for (const x of q.steps) {
    let r: unknown;
    try { r = await step(x); } catch (e) { r = says(e); }
    await settle();
    said.push("= " + r);
    look();
  }
  await s.close();
  for (const [key, all] of [...events].sort(([a], [b]) => a < b ? -1 : 1)) for (const e of all) said.push(`${key}: ${e}`);
  const of = (x: string): string => x.slice(0, x.indexOf(" "));
  for (const x of given.map((x, i) => [x, i] as const).sort(([a, i], [b, j]) => of(a) < of(b) ? -1 : of(a) > of(b) ? 1 : i - j)) said.push("given: " + x[0]);
  for (const r of main.requests) said.push("main read: " + r.messages.at(-1)!.content);
  for (const [n, p] of [...subs].sort(([a], [b]) => a < b ? -1 : 1)) {
    if (p.requests.length > 0) said.push(`${n} is: ${asOneText(p.requests[0]!.system as readonly string[])}`);
    for (const r of p.requests) said.push(`${n} read: ${r.messages.at(-1)!.content}`);
  }
  return said;
}

const questions: Question[] = [];
for (const [kind, n, make] of [["agents", 100, agentsQuestion], ["plugins", 60, pluginsQuestion]] as const)
  for (let i = 0; i < Math.ceil(n * k); i++) { const q = make(); if (only === "" || only === kind) questions.push(q); }
fs.writeFileSync(join(out, "questions"), questions.map(q => JSON.stringify(q) + "\n").join(""));
const answers: string[] = [];
for (const [i, q] of questions.entries()) answers.push(JSON.stringify(await answer(q, join(tree, String(i)))));
fs.writeFileSync(join(out, "bun"), answers.join("\n") + "\n");
process.exit(0);
