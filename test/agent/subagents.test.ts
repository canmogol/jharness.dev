// Subagents that the main agent waits for: what they are asked, may do, run on, and how they end.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Agents from "../../src/agent/agentdefinition.ts";
import { FROM_AGENT } from "../../src/agent/subagentrunner.ts";
import type { Fields } from "../../src/events/json.ts";
import { ModelProvider, systemText, type ChatReply } from "../../src/llm/modelprovider.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put } from "./help.ts";
import { Asking, js, logged, tries } from "./opened.ts";
import { openSubs, type OpenedSubs, type WithSubs } from "./subs.ts";

afterEach(cleanUp);
const old = (p: { root: string }): void => void file(join(p.root, "a.txt"), "old");
/** One turn of a session where a.txt says old. */
async function turn(o: WithSubs): Promise<OpenedSubs> {
  const s = await openSubs({ before: old, ...o });
  await s.turn("go");
  return s;
}
const text = (s: OpenedSubs, name = "a.txt"): string => readFileSync(join(s.root, name), "utf8");
const all = (s: string, ...says: string[]): void => { for (const x of says) expect(s).toContain(x); };

describe("SubagentTest", () => {
  test("aSubagentWhoseCodeNeverRanSaysSo", async () => {
    const miss = "```\napi.readFile('a.txt')\n```";
    await using s = await turn({ replies: [js("const r = JSON.parse(api.spawnAgent({task: 'Read a.txt.'})); [r.status, r.stopReason, r.steps, r.error].join('|')"),
      miss, miss, miss, "The subagent did nothing."] });
    expect(s.asked(4)).toContain("no_action|no_action|0|the last reply's code didn't run: a code block with no js label");
    expect(s.of("subagent.completed")[0]).toMatchObject({ stopReason: "no_action" });
    expect(s.of("turn.completed").at(-1)).toMatchObject({ stopReason: "done" });
  });
  test("aSubagentRunsTheTaskAndReturnsItsReply", async () => {
    await using s = await turn({ replies: [
      js("const r = JSON.parse(api.spawnAgent({task: 'Read a.txt and tell me what it says.'})); r.agent + ' ' + r.stopReason + ' ' + r.steps + ': ' + r.reply"),
      js("api.readFile('a.txt')"), "a.txt says old.", "The subagent says a.txt says old."] });
    expect(s.asked(3)).toContain("sub-1 done 1: a.txt says old.");
    const sub = s.replay.requests[1]!;
    expect(systemText(sub.system)).toContain("# You are a subagent\n\nAnother agent gave you the task in the first message. It reads only your final reply, so end with a reply " +
      "without a code block that holds everything it needs: what you found or did, with file paths. You can't start subagents yourself.\n");
    expect(sub.messages.map(m => m.content), "a fresh conversation with the task").toEqual(["Read a.txt and tell me what it says."]);
    const named = (type: string): Fields[] => s.events.filter(e => e.type === type && e.agent === "sub-1").map(e => ({ turn: e.turn, ...e.body }));
    expect(named("subagent.started")).toEqual([{ turn: 1, task: "Read a.txt and tell me what it says.", customAgent: "default", model: "replay",
      modelId: "replay",
      maxSteps: 100, background: false, mode: "ask", by: "agent" }]);
    expect(named("subagent.completed")[0]).toMatchObject({ stopReason: "done", steps: 1 });
    expect(named("loop.code"), "its steps carry its name").toHaveLength(1);
    expect(named("model.request"), "a shared provider still names the subagent (spec 030)").toHaveLength(2);
    expect(named("sandbox.run_started")[0]!["profile"]).toBe("subagent");
    expect(s.of("permission.decided").some(e => e["api"] === "spawnAgent" && e["allowed"] === true), "spawning doesn't ask").toBeTrue();
    expect(s.ask.ops).toEqual([]);
  });

  test("subagentsCantSpawnAndBadRequestsAreRefused", async () => {
    await using s = await turn({ replies: [js("api.spawnAgent('nested')"), js("api.spawnAgent('again')"), "I can't.",
      tries("api.spawnAgent({})", "api.spawnAgent({task: 'x', color: 1})", "api.spawnAgent({task: 'x', maxSteps: 0})",
        "api.spawnAgent({task: 'x', maxSteps: 101})",
        "api.spawnAgent({task: 'x', agent: 'nope'})", "api.spawnAgent({task: 'x'.repeat(20001)})", "api.spawnAgent({task: 'x', maxSteps: 1.5})"), "done"] });
    expect(s.asked(2)).toContain("spawnAgent is not available here");
    all(s.asked(4), 'needs a "task"', 'does not take "color" (takes: agent, background, maxSteps, mode, model, task)',
      '"maxSteps" must be a whole number from 1 to 100 (this session\'s agent.maxSteps)', 'unknown agent "nope"', "the task is longer than 20000 characters");
    expect(s.asked(4)).not.toMatch(/^ok$/m);
    expect(s.of("subagent.started")).toHaveLength(1);
  });

  test("customAgentsNarrowASubagent", async () => {
    await using s = await turn({ before: p => {
      old(p);
      put(p.home, "agents/reader/agent.json", '{"description":"reads","tools":["readFile"],"maxSteps":3}');
      put(p.home, "agents/planner/agent.json", '{"description":"plans","plan":true}');
      put(p.home, "agents/planner/helpers.js", "function hello() { return 'hi from helpers'; }");
    }, replies: [js("JSON.parse(api.spawnAgent({task: 'write', agent: 'reader'})).reply"), js("api.writeFile('a.txt', 'x')"), "Could not write.",
      js("JSON.parse(api.spawnAgent({task: 'write', agent: 'planner'})).reply"), js("hello() + ' ' + api.writeFile('a.txt', 'y')"), "Plan mode.", "done"] });
    expect(s.asked(2)).toContain("agent reader can't use api.writeFile");
    expect(s.asked(5)).toContain("agent planner runs in plan mode: write a.txt (1 bytes)");
    expect(systemText(s.replay.requests[4]!.system), "the agent's helpers are in its prompt").toContain("function hello()");
    expect(text(s)).toBe("old");
    expect(s.of("subagent.started").map(e => [e["customAgent"], e["maxSteps"], e["mode"]])).toEqual([["reader", 3, "ask"], ["planner", 100, "plan"]]);
    expect([...s.agents.tools("sub-1")!].sort()).toEqual(["help", "oldResult", "readContext", "readFile"]);
    expect(s.agents.tools("sub-2")).toBeNull();
  });

  test("theMainAgentsToolsBindItsSubagents", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    put(home, "agents/lead/agent.json", '{"description":"delegates","tools":["spawnAgent","readFile","tool:maven"]}');
    put(home, "agents/wide/agent.json", '{"description":"wide","tools":["writeFile","readFile","tool"]}');
    await using s = await turn({ tmp, home, root, agent: await Agents.resolve(home, root, false, "lead"),
      replies: [js("JSON.parse(api.spawnAgent('write')).reply"), js("api.writeFile('a.txt', 'x')"), "No.",
        js("JSON.parse(api.spawnAgent({task: 'write', agent: 'wide'})).reply"), js("api.writeFile('a.txt', 'x')"), "No.", "done"] });
    expect(s.asked(2)).toContain("agent lead can't use api.writeFile");
    expect(s.asked(5)).toContain("agent lead can't use api.writeFile");
    // What it may give an agent that it saves: never more than it has itself.
    expect([...s.agents.tools("sub-1")!].sort()).toEqual(["help", "oldResult", "readContext", "readFile", "spawnAgent", "tool:maven"]);
    expect([...s.agents.tools("sub-2")!].sort()).toEqual(["help", "oldResult", "readContext", "readFile", "tool:maven"]);
  });

  test("modelsListsTheProfilesAndSpawnTakesOne", async () => {
    await using s = await turn({ settings: `{"model": "local", "models": {
      "local": {"provider": "openai-compatible", "baseUrl": "http://localhost:1/v1", "model": "qwen", "notes": "small"},
      "big": {"provider": "anthropic", "model": "claude-x", "apiKeyEnv": "SECRET_ENV"}}}`,
    replies: [js("api.models()"), tries("api.spawnAgent({task: 'x', model: 'nope'})", "api.spawnAgent({task: 'x', model: 3})",
      "api.spawnAgent({task: 'x', model: ' '})"), "done"] });
    all(s.asked(1), '"current":"local"', '{"name":"local","provider":"openai-compatible","model":"qwen","notes":"small"}', '"name":"big"');
    expect(s.asked(1), "no URLs or key variables").not.toMatch(/localhost|SECRET_ENV/);
    all(s.asked(2), 'unknown model profile "nope" (known: local, big)', '"model" must be a string', '"model" must be a profile name from api.models()');
    expect(s.of("subagent.started")).toEqual([]);
  });

  test("subagentLimitsComeFromSettings", async () => {
    await using s = await turn({ settings: '{"agent": {"subagentsPerTurn": 2, "subagentMaxSteps": 7}}', replies: [
      js("let n = 0;\ntry { for (let i = 0; i < 3; i++) { api.spawnAgent('t' + i); n++; } } catch (e) { n + ': ' + e.message }"), "ok", "ok", "done"] });
    expect(s.asked(3)).toContain("2: this turn already started 2 subagents");
    expect(s.of("subagent.started")[0]!["maxSteps"]).toBe(7);
  });

  test("modelsIsNotAvailableInASubagent", async () => {
    await using s = await turn({ replies: [js("api.spawnAgent('list')"), js("api.models()"), "no", "done"] });
    expect(s.asked(2)).toContain("models is not available here");
  });

  test("atMostTenPerTurn", async () => {
    await using s = await turn({ replies: [
      js("let n = 0;\ntry { for (let i = 0; i < 11; i++) { api.spawnAgent('t' + i); n++; } } catch (e) { n + ': ' + e.message }"),
        ...Array<string>(10).fill("ok"), "done", "again"] });
    expect(s.asked(11)).toContain("10: this turn already started 10 subagents");
    expect(s.of("subagent.completed")).toHaveLength(10);
  });

  test("undoRestoresASubagentsChanges", async () => {
    await using s = await turn({ replies: [js("api.spawnAgent('change a.txt')"), js("api.writeFile('a.txt', 'new')"), "Changed.", "done"] });
    expect(text(s)).toBe("new");
    expect(await s.loop.lastTurnDiff()).toContain("+new");
    await s.loop.undo();
    expect(text(s)).toBe("old");
  });

  test("escStopsARunningSubagent", async () => {
    await using s = await openSubs({ replies: [js("api.spawnAgent('spin')"), js("while (true) {}"), "never", "never"] });
    const going = s.turn("go");
    await until("the subagent's code", () => s.events.some(e => e.type === "sandbox.run_started" && e.agent === "sub-1"));
    await Bun.sleep(300);
    const t0 = performance.now();
    s.loop.interrupt();
    expect((await going).stopReason).toBe("interrupted");
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(s.of("subagent.completed")[0]!["stopReason"]).toBe("interrupted");
    expect(s.replay.requests).toHaveLength(2);
    // It can be talked to afterwards.
    expect(s.agents.isOpen("sub-1")).toBeTrue();
  });

  /** An Esc while the files for its prompt are read must not start it. */
  test("a stop before it began starts nothing", async () => {
    await using s = await openSubs({ replies: [js("api.spawnAgent({task: 'late', background: true})"), "never"] });
    const { prompt } = s.session, waiting = Promise.withResolvers<void>();
    s.session.prompt = async (...a) => { waiting.resolve(); await Bun.sleep(100); return prompt.apply(s.session, a); };
    const going = s.turn("go");
    await waiting.promise;
    s.loop.interrupt();
    await going;
    await Bun.sleep(150);
    expect(s.agents.list()).toEqual([]);
    expect(s.of("subagent.started")).toEqual([]);
  });

  /** The engine is told of a limit only between calls, but its process may end while the subagent runs. */
  test("one whose parent's block ended ends too", async () => {
    await using s = await openSubs({ replies: [js("api.spawnAgent('spin')"), js("while (true) {}"), "never", "never"] });
    const going = s.turn("go");
    await until("the subagent's code", () => s.events.some(e => e.type === "sandbox.run_started" && e.agent === "sub-1"));
    s.loop.engine.cancel();
    await going;
    expect(s.of("subagent.completed")[0]!["stopReason"]).toBe("interrupted");
  });
});

const MODELS = `{"model": "local", "models": {
  "local": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:1/v1", "model": "qwen", "retries": 0},
  "big": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:1/v1", "model": "big-model", "retries": 0}}}`;
describe("SubagentModelTest", () => {
  const rev = (p: { root: string }): void => void put(p.root, "agents/rev/agent.json", '{"description": "Reviews.", "model": "big"}');
  /** A session whose main agent plays replies, but whose profile is this one for its subagents. */
  const on = (profile: { name: string }, o: WithSubs): Promise<OpenedSubs> => openSubs({ settings: MODELS, trusted: true, before: rev, ...o }).then(s => {
    Object.defineProperty(s.session, "profile", { get: () => profile.name });
    return s;
  });

  test("eachSubagentKeepsTheModelItStartedWith", async () => {
    const profile = { name: "local" };
    await using s = await on(profile, { subs: {}, replies: [
      js("api.spawnAgent('a');\napi.spawnAgent({task: 'b', agent: 'rev'});\napi.spawnAgent({task: 'c', model: 'big'}); 'ok'"), "done"] });
    await s.turn("go");
    const models = (): string[] => s.agents.list().map(a => a.model);
    expect(models(), "main's profile, the custom agent's, the one it asked for").toEqual(["local", "big", "big"]);
    expect(s.agents.list()[0]!.modelId, "the model id its provider calls").toBe("replay");
    profile.name = "big";
    expect(models(), "a finished subagent keeps its model").toEqual(["local", "big", "big"]);
    expect(s.of("subagent.started").map(e => [e["model"], e["modelId"]])).toEqual([["local", "replay"], ["big", "replay"], ["big", "replay"]]);
    expect(await s.agents.agents()).toContain('"model":"local","modelId":"replay"');
  });

  test("theProfilesModelIdIsResolved", async () => {
    await using s = await openSubs({ settings: MODELS, replies: [js("try { api.spawnAgent({task: 'c', model: 'big'}); } catch (e) {} 'ok'"), "done"] });
    await s.turn("go");
    expect(s.agents.list()[0]).toMatchObject({ model: "big", modelId: "big-model" });
    expect(s.of("subagent.started")[0]!["modelId"]).toBe("big-model");
  });

  test("aClosedSubagentsModelClientIsShutDown", async () => {
    const closed: string[] = [], s = await on({ name: "local" },
      { replies: [js("for (let i = 0; i < 8; i++) { try { api.spawnAgent('t' + i); } catch (e) {} }\n'ok'"), "done"] });
    const { provider } = s.session;
    s.session.provider = (profile, turns) => {
      const p = provider.call(s.session, profile, turns), { close } = p;
      p.close = () => { closed.push(turns.agent); close.call(p); };
      return p;
    };
    await s.turn("go");
    expect(s.agents.list()).toHaveLength(8);
    expect(closed).toEqual([]);
    s.agents.closeByUser("sub-3", "/close");
    expect(closed).toEqual(["sub-3"]);
    await s.close();
    expect(closed.sort()).toEqual(Array.from({ length: 8 }, (_, i) => `sub-${i + 1}`));
  });
});

/** A model that breaks, or never answers until it is cancelled. */
class Broken extends ModelProvider {
  readonly provider = "broken";
  readonly model = "broken";
  readonly entered = Promise.withResolvers<void>();
  readonly cancelled = Promise.withResolvers<never>();
  constructor(readonly hangs: boolean) { super(); this.cancelled.promise.catch(() => {}); }
  override stream(): Promise<ChatReply> {
    this.entered.resolve();
    if (!this.hangs) throw new TypeError("provider bug: index 3 out of bounds");
    return this.cancelled.promise;
  }
  override cancel(): void { this.cancelled.reject(new Error("interrupted")); }
}
describe("SubagentChaosTest", () => {
  test("aCrashedAndAHungSubagentNeverHoldTheMainAgent", async () => {
    const hang = new Broken(true), s = await openSubs({ subs: { "sub-3": ["fine here"] }, replies: [
      js("['crash', 'hang', 'fine'].map(t => JSON.parse(api.spawnAgent({task: t, background: true})).agent).join(' ')"), "Started three.", "Still here."],
      models: usual => t => t.agent === "sub-1" ? new Broken(false) : t.agent === "sub-2" ? hang : usual(t) });
    expect((await s.turn("go")).reply).toBe("Started three.");
    await hang.entered.promise;
    await until("sub-1 and sub-3 to end", () => s.agents.running().join() === "sub-2");
    expect((await s.turn("are you there")).reply).toBe("Still here.");
    const told = s.asked(2);
    expect(told).toStartWith("[Background subagents that finished since your last turn]");
    all(told, "sub-1 (error after 0 steps): [error: TypeError: provider bug: index 3 out of bounds]", "sub-3 (done after 0 steps): fine here");
    expect(told, "it is still running").not.toContain("sub-2");
    const t0 = performance.now();
    await s.close();
    expect(performance.now() - t0, "closing waited on the hung subagent").toBeLessThan(5000);
    const open = new Map<unknown, number>(), events = logged(s);
    for (const e of events) {
      const by = e["type"] === "turn.started" ? 1 : e["type"] === "turn.completed" ? -1 : 0;
      open.set(e["agent"], (open.get(e["agent"]) ?? 0) + by);
    }
    expect([...open.values()].every(n => n === 0), "every turn that started has its end").toBeTrue();
    const done = events.filter(e => e["type"] === "subagent.completed");
    expect(done.find(e => e["agent"] === "sub-1")).toMatchObject({ stopReason: "error", error: "TypeError: provider bug: index 3 out of bounds" });
    expect(done.find(e => e["agent"] === "sub-2"), "the hung one ended with the session").toMatchObject({ stopReason: "stopped" });
  });
});

describe("AgentsTest", () => {
  const AUTO = '{"permissions":{"mode":"auto"}}';
  const configs = (a: Asking): Fields[] => a.ops.filter(o => o.kind === "config").map(o => ({ summary: o.summary, ...o.detail }));
  test("theModelWritesAgents", async () => {
    await using s = await turn({ settings: AUTO, trusted: true, subs: { "sub-1": ["Looked."] }, replies: [
      js("api.saveAgent({name: 'reviewer', description: 'Reviews changes.', prompt: 'Be strict.', tools: ['readFile', 'grep'], maxSteps: 5})"),
      js("const l = JSON.parse(api.customAgents());\nl.agents.map(a => [a.name, a.scope, a.tools.join('+'), a.maxSteps, a.prompt].join(' ')).join('\\n')"),
      js("JSON.parse(api.spawnAgent({task: 'look', agent: 'reviewer'})).reply"),
        js("api.saveAgent({name: 'reviewer', description: 'Reviews changes, gently.'})"),
      js("api.deleteAgent('reviewer')"), "done"] });
    all(s.asked(1), '"change":"saved"', ".jharness/agents/reviewer/");
    const [saved, replaced] = configs(s.ask);
    expect(saved!["summary"], "auto mode still asks").toBe("save the agent reviewer (.jharness/agents/reviewer/), +6 and -0 lines, with up to 5 steps, which may call readFile, grep");
    all(String(saved!["text"]), "agent.json:", '"maxSteps" : 5', "prompt.md:\nBe strict.");
    expect(s.asked(2)).toContain("reviewer project grep+help+oldResult+readContext+readFile 5 true");
    expect(s.asked(3)).toContain("Looked.");
    all(systemText(s.subs.get("sub-1")!.requests[0]!.system), "Be strict.", "Reviews changes.");
    expect(s.asked(4)).toContain('"change":"replaced"');
    expect(String(replaced!["text"])).toContain("gently");
    expect(String(replaced!["text"]), "the request is the whole agent").not.toContain("prompt.md");
    expect(s.asked(5)).toContain('"change":"deleted"');
    expect(existsSync(join(s.root, ".jharness/agents/reviewer")), "the empty folder is gone").toBeFalse();
    expect(configs(s.ask)).toHaveLength(3);
    expect(s.of("agent.changed").map(e => e["change"])).toEqual(["saved", "replaced", "deleted"]);
  });

  test("refusedChanges", async () => {
    const bad = ["{name: 'Bad', description: 'd'}", "{name: 'a', description: 'd', color: 'red'}", "{name: 'a'}",
      "{name: 'a', description: 'd', tools: ['shell']}",
      "{name: 'a', description: 'd', model: 'nope'}", "{name: 'a', description: 'd', maxSteps: 0}", "{name: 'a', description: 'd', scope: 'team'}"];
    {
      await using s = await turn({ settings: AUTO, trusted: true, replies: [tries(...bad.map(q => `api.saveAgent(${q})`), "api.deleteAgent('nothing')"),
        "done"] });
      all(s.asked(1), "lower-case letters", 'unknown field "color"', '"description" says', "is not an api method", "isn't a model profile",
        '"maxSteps" must be', "project or user",
        "there is no agent nothing");
      expect(s.asked(1)).not.toMatch(/^ok$/m);
      expect(s.ask.ops, "nothing asked for bad requests").toEqual([]);
    }
    {
      await using s = await turn({ ask: new Asking("deny"), replies: [
        tries("api.saveAgent({name: 'a', description: 'd'})", "api.saveAgent({name: 'a', description: 'd', scope: 'user'})"), "done"] });
      all(s.asked(1), "isn't trusted", "denied by the user");
      expect(existsSync(join(s.home, ".jharness/agents/a"))).toBeFalse();
    }
    await using s = await openSubs({ trusted: true, replies: [tries("api.saveAgent({name: 'b', description: 'd'})"), "done"] });
    s.session.plans.toggle();
    await s.turn("plan");
    expect(s.asked(1)).toContain("plan mode");
    expect(s.ask.ops).toEqual([]);
  });

  test("agentsOnlyNarrow", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    put(home, "agents/writer/agent.json", '{"description":"writes agents","tools":["readFile","saveAgent","customAgents","spawnAgent"]}');
    const saves = tries("api.saveAgent({name: 'a', description: 'd'})", "api.saveAgent({name: 'a', description: 'd', tools: ['readFile', 'writeFile']})",
      "api.saveAgent({name: 'a', description: 'd', tools: ['readFile'], scope: 'user'})");
    await using s = await turn({ tmp, home, root, trusted: true, agent: await Agents.resolve(home, root, true, "writer"), replies: [saves,
      js("api.spawnAgent('save')"), saves, "sub done", "done"] });
    // Its subagent is held to the same list.
    for (const i of [1, 3]) all(s.asked(i), 'must list its "tools", within yours', "an agent can't use api methods you can't: writeFile", "\nok");
    expect(s.ask.ops).toHaveLength(2);
  });

  test("aFollowUpKeepsTheConversation", async () => {
    await using s = await turn({ trusted: true, subs: { "sub-1": [js("api.readFile('a.txt')"), "It says old.", "Three letters."] }, replies: [
      js("JSON.parse(api.spawnAgent({task: 'read a.txt'})).reply"),
      js("const a = JSON.parse(api.agents())[0];\n[a.agent, a.status, a.open, a.idle, a.by, a.contextTokens > 0].join(' ')"),
      js("const r = JSON.parse(api.messageAgent({agent: 'sub-1', message: 'now count its letters'}));\n[r.agent, r.status, r.steps, r.reply].join(' ')"),
      js("JSON.parse(api.agents())[0].steps"), "done"] });
    expect(s.asked(1)).toContain("It says old.");
    expect(s.asked(2)).toContain("sub-1 done true true agent true");
    expect(s.asked(3)).toContain("sub-1 done 0 Three letters.");
    const follow = s.subs.get("sub-1")!.requests.at(-1)!.messages.map(m => m.content);
    expect(follow[0], "the old conversation is kept").toBe("read a.txt");
    expect(follow.at(-1)).toBe(FROM_AGENT + "now count its letters");
    expect(s.asked(4), "steps add up").toContain("Result: 1");
    expect(s.of("subagent.continued")).toEqual([{ message: "now count its letters", background: false }]);
    expect(s.of("subagent.completed")).toHaveLength(2);
  });

  test("aBackgroundFollowUp", async () => {
    await using s = await turn({ trusted: true, subs: { "sub-1": ["First scan.", "Second scan."] }, replies: [
      js("JSON.parse(api.spawnAgent({task: 'scan', background: true})).status"), "Started.",
      js("JSON.parse(api.messageAgent({agent: 'sub-1', message: 'scan again'})).status"), "Asked again.", "Got it."] });
    expect(await s.agents.awaitFinished()).toBeTrue();
    await s.session.deliveryTurn();
    expect(s.asked(2)).toContain("sub-1 (done after 0 steps): First scan.");
    expect(s.asked(3)).toContain("running");
    expect(await s.agents.awaitFinished()).toBeTrue();
    expect(s.agents.deliveryPending, "the follow-up's reply waits for the main agent").toBeTrue();
    await s.session.deliveryTurn();
    expect(s.asked(4)).toContain("Second scan.");
  });

  test("aBackgroundSubagentsNetworkQuestionIsNotAskedAsMains", async () => {
    await using s = await turn({ trusted: true, subs: { "sub-1": [js("try { api.http({url: 'http://203.0.113.5/'}); 'sent' } catch (e) { 'err:' + e.message }"),
      "Done."] },
      replies: [js("JSON.parse(api.spawnAgent({task: 'get', background: true})).status"), "Started.", "Got it."] });
    expect(await s.agents.awaitFinished()).toBeTrue();
    expect(s.ask.apis).toEqual([]);
    expect(s.told("sub-1", 1)).toContain("err:");
    // Its own events, not main's.
    expect(new Set(s.events.filter(e => /^(network\.|http\.)/.test(e.type)).map(e => e.agent))).toEqual(new Set(["sub-1"]));
  });

  test("refusedFollowUps", async () => {
    await using s = await turn({ settings: '{"agent":{"subagentsPerTurn":1}}', trusted: true, subs: { "sub-1": ["One."], "sub-2": ["Mine."] }, replies: [
      js("JSON.parse(api.spawnAgent({task: 'one'})).reply"),
      tries("api.messageAgent({agent: 'sub-9', message: 'x'})", "api.messageAgent({agent: 'sub-1'})",
        "api.messageAgent({agent: 'sub-1', message: 'x', extra: 1})",
        "api.messageAgent({agent: 'sub-1', message: 'x'})"), "done", tries("api.messageAgent({agent: 'sub-2', message: 'x'})"), "done"] });
    all(s.asked(2), "no subagent sub-9 in this session (known: sub-1)", 'needs a "message"', 'does not take "extra" (takes: agent, message)',
      "already started or continued 1 subagents");
    await s.agents.startForUser(null as never, "do it");
    await until("the user's subagent to finish", () => s.agents.running().length === 0);
    await s.turn("again");
    expect(s.asked(4)).toContain("sub-2 was started by the user (/a-NAME); its replies are theirs");
  });
});

describe("StartAgentTest", () => {
  test("aUserStartedAgentsReplyStaysWithTheUser", async () => {
    await using s = await openSubs({ trusted: true, subs: { "sub-1": ["Jack checked everything."] }, before: p => {
      put(p.root, "agents/jack/agent.json", '{"description": "checks things", "plan": true}');
      put(p.root, "agents/bad/agent.json", '{"nope": 1}');
    } });
    expect([...await s.session.customAgents()], "only valid agents").toEqual([["jack", "checks things"]]);
    expect(await s.agents.startForUser("jack", "check the build")).toBe("sub-1");
    await until("the subagent's reply", () => s.agents.reply("sub-1") !== null);
    expect(s.agents.reply("sub-1")).toBe("Jack checked everything.");
    expect(s.agents.list()[0]!.mode, "its own mode applies").toBe("plan");
    expect(s.agents.deliveryPending).toBeFalse();
    expect(s.agents.drainFinished(), "never delivered").toBe("");
    await expect(s.agents.startForUser("nobody", "x")).rejects.toThrow("nobody");
    expect(s.of("subagent.started")[0]).toMatchObject({ by: "user", customAgent: "jack" });
    expect(s.of("subagent.delivered")).toEqual([]);
  });
});
