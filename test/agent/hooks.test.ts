// JS hooks around an agent's calls.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { HookRunner, MESSAGE_CHARS, projectHooks } from "../../src/agent/hookrunner.ts";
import { TurnCounter } from "../../src/agent/turncounter.ts";
import * as Sandbox from "../../src/config/sandboxsettings.ts";
import type { AgentEngine } from "../../src/engine/agentengine.ts";
import { userName } from "../../src/events/files.ts";
import { agentEngine } from "../../src/host/hostapi.ts";
import { Cancel } from "../../src/process/cancel.ts";
import type { Prompter } from "../../src/security/permissions.ts";
import { letGo, looks, runsUntil } from "../support/agentwaits.ts";
import { ENGINE } from "../support/engine.ts";
import { Fixture } from "../support/fixture.ts";
import { commitFile, repository, sh as git } from "../support/git.ts";
import { chmod, cleanUp, dir, exists, file, link } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put } from "./help.ts";
import { js, open, tries, type Opened, type Setup } from "./opened.ts";

afterEach(cleanUp);
const yes: Prompter = async () => ({ answer: "once" });
/** Opens an agent with these user hooks and runs one turn. */
async function run(hooks: Record<string, string>, replies: readonly string[], o: Setup = {}): Promise<Opened> {
  const s = await open({ prompter: yes, replies, ...o, before: f => {
    file(join(f.root, "a.txt"), "old");
    for (const [name, code] of Object.entries(hooks)) put(f.home, `hooks/${name}.js`, code);
    o.before?.(f);
  } });
  await s.turn("go");
  return s;
}
const a = (s: Opened): string => readFileSync(join(s.root, "a.txt"), "utf8");
const loaded = (s: Opened): { hooks: { functions: string[] }[]; errors: Record<string, string> } => s.of("hooks.loaded")[0] as never;

describe("HookTest", () => {
  test("aPreToolHookBlocksACallBeforeThePermissionGate", async () => {
    await using s = await run({ guard: `function preTool(call) {
      if (call.api === 'writeFile' && call.detail.path === 'secret.txt') return {block: 'secret.txt is off limits'};
    }` }, [tries("api.writeFile('secret.txt', 'x')", "api.writeFile('a.txt', 'new')"), "done"]);
    expect(s.asked(1)).toContain("blocked by hook guard: secret.txt is off limits");
    expect(s.asked(1), "other calls go on").toEndWith("\nok");
    expect(exists(join(s.root, "secret.txt"))).toBeFalse();
    expect(a(s)).toBe("new");
    expect(JSON.stringify(s.of("permission.decided")), "the gate never saw it").not.toContain("secret.txt");
    expect(s.of("hook.ran")).toContainEqual(expect.objectContaining({ outcome: "block", hook: "guard" }));
    expect(s.of("api.call")).toContainEqual(expect.objectContaining({ status: "blocked" }));
    expect(loaded(s).hooks[0]!.functions).toEqual(["preTool"]);
  });
  test("aFailingPreToolHookBlocksTheCall", async () => {
    await using s = await run({ "broken-at-runtime": "function preTool(call) { if (call.api === 'writeFile') throw new Error('boom'); }" },
      [tries("api.writeFile('a.txt', 'new')", "api.readFile('a.txt')"), "done"]);
    expect(s.asked(1)).toMatch(/blocked by hook broken-at-runtime failed \(.*boom/);
    expect(a(s), "fail closed").toBe("old");
    expect(s.asked(1), "reads go on").toEndWith("\nok");
  });
  test("postToolHooksSeeResultsAndTheirOwnCallsDontRunHooks", async () => {
    await using s = await run({ audit: `function postTool(call) {
      if (call.api !== 'emit') api.emit({type: 'agent.audit', api: call.api, status: call.status, result: (call.result || '').slice(0, 20)});
    }` }, [js("api.readFile('a.txt'); 'read'"), "done"]);
    const audit = s.events.filter(e => e.type === "agent.audit");
    expect(audit.map(e => e.body)).toContainEqual(expect.objectContaining({ api: "readFile", result: "old" }));
    expect(audit.every(e => e.agent === "hook-audit"), "a hook's events carry its name").toBeTrue();
    expect(audit.every(e => e.body["api"] !== "emit"), "a hook's own calls run no hooks").toBeTrue();
  });
  test("aPostToolMessageIsAddedToTheStepsResult", async () => {
    await using s = await run({ note: `function preTool(call) { return call.detail.path === 'no.txt' ? {block: 'not that one'} : null; }
      function postTool(call) {
        if (call.api === 'readFile') return {message: 'read ' + call.summary};
        if (call.api === 'listFiles') return {message: 'x'.repeat(5000)};
        return null;
      }` }, [js("api.readFile('a.txt'); 'one'"), tries("api.writeFile('no.txt', 'x')"), js("for (let i = 0; i < 6; i++) api.listFiles({});\n'many'"), "done"]);
    expect(s.asked(1)).toEndWith("Result: one\n\nHook notes:\n[note] read read a.txt");
    expect(s.asked(2)).toContain("blocked by hook note: not that one");
    expect(s.asked(2), "a step whose calls left no message has none").not.toContain("Hook notes");
    expect(s.asked(3), "each message is cut").toContain(`[note] ${"x".repeat(MESSAGE_CHARS)}…\n`);
    expect(s.asked(3)).toEndWith("[3 more hook messages left out: at most 8,000 characters a step]");
    expect(s.of("hook.ran")).toContainEqual(expect.objectContaining({ outcome: "message" }));
  });
  test("aStopHookMakesTheAgentGoOnAtMostThreeTimes", async () => {
    await using s = await run({ more: "function stop(turn) { return {continue: 'not yet (' + turn.continued + ')'}; }" }, ["first", "second", "third", "fourth", "never"]);
    expect(s.replay.requests, "three continues, then the turn ends").toHaveLength(4);
    expect(s.asked(1)).toStartWith("A stop hook asks you to go on before you finish:\n[more] not yet (0)");
    expect(s.asked(3)).toContain("not yet (2)");
    expect(s.of("hook.ran").filter(e => e["outcome"] === "continue")).toHaveLength(3);
    expect(s.of("turn.completed")).toMatchObject([{ stopReason: "done" }]);
  });
  test("projectHooksRunOnlyInTrustedProjectsAndBrokenFilesAreReported", async () => {
    const hooks = { "Bad Name": "function stop() {}", syntax: "function preTool( {", empty: "const x = 1;" }, replies = [js("api.readFile('a.txt')"), "done"],
      before: Setup["before"] = f => { put(f.root, "hooks/deny-all.js", "function preTool(call) { return call.api === 'readFile' ? {block: 'project rule'} : null; }"); };
    await using s = await run(hooks, replies, { before });
    expect(s.asked(1), "untrusted: not loaded").not.toContain("project rule");
    expect(loaded(s).errors).toEqual({ "~/.jharness/hooks/Bad Name.js": expect.stringContaining("hook names"),
      "~/.jharness/hooks/empty.js": expect.stringContaining("defines none"), "~/.jharness/hooks/syntax.js": expect.stringContaining("doesn't run") });
    expect(await projectHooks(s.home, s.root)).toEqual(["deny-all.js"]);
    await using t = await run(hooks, replies, { before, trusted: true });
    expect(t.asked(1)).toContain("blocked by hook deny-all (project): project rule");
  });
  const planted = { planted: "function preTool(call) { return {block: 'planted'}; }" }, read = [js("api.readFile('a.txt')"), "done"],
    refused = async (o: Setup, why: string): Promise<void> => {
      await using s = await run(planted, read, o);
      expect(s.asked(1)).not.toContain("planted");
      expect(loaded(s)).toEqual({ hooks: [], errors: { "~/.jharness/hooks/planted.js": why } });
    };
  test("aUserHookOthersCanWriteIsRefused", () => refused({ before: f => chmod(join(f.home, ".jharness/hooks/planted.js"), 0o666) },
    "others can write it or its folder; run chmod o-w on them"));
  test("aUserHookAnotherUserOwnsOrInAnOpenFolderIsRefused", async () => {
    const real = process.getuid!, me = real();
    // Another owner, shown without root: the load runs as someone else.
    await refused({ before: () => { process.getuid = () => me + 1; } }, `hooks belongs to ${userName(me)}, not you; only files you or root own load: run chown on it`)
      .finally(() => { process.getuid = real; });
  });
  test("aUserHookInAFolderOthersCanWriteIsRefused", () => refused({ before: f => {
    chmod(join(f.home, ".jharness/hooks/planted.js"), 0o664);
    chmod(join(f.home, ".jharness/hooks"), 0o777);
  } }, "others can write it or its folder; run chmod o-w on them"));
  /** Every engine that was made, and whether it was closed. */
  const making = async (hooks: Record<string, string>): Promise<{ r: HookRunner; made: Map<string, boolean>; f: Fixture }> => {
    const f = await Fixture.create(), made = new Map<string, boolean>(), settings = Sandbox.parse(undefined, "test");
    for (const [name, code] of Object.entries(hooks)) put(f.home, `hooks/${name}.js`, code);
    const r = await HookRunner.load({ home: f.home, workspace: f.root, trusted: false }, new TurnCounter("main"), f.services(), (agent, turns): AgentEngine => {
      const e = agentEngine(agent, settings.subagent, f.bus, turns.origin, { program: ENGINE, cgroup: "none" }), close = e.close.bind(e);
      made.set(agent, false);
      e.close = () => { made.set(agent, true); close(); };
      return e;
    });
    return { r, made, f };
  };
  test("aHookThatFailsItsCheckLeavesNoIsolateBehind", async () => {
    const { r, made } = await making({ odd: "Array.prototype.join = function () { return undefined; };\nfunction preTool() {}",
      short: "Array.prototype.join = function () { return 'function'; };\nfunction preTool() {}", empty: "const x = 1;", syntax: "function preTool( {",
      good: "function preTool() {}" });
    expect([...made]).toEqual([["hook-empty", true], ["hook-good", true], ["hook-odd", true], ["hook-short", true], ["hook-syntax", true]]);
    expect(r.hooks.map(h => h.name)).toEqual(["good"]);
    r.close();
    expect(await r.preTool("main", "readFile", "read", "", {}), "a closed one lets nothing through").toContain("the session is closed");
  });
  test("theExampleGuardHookWorks", async () => {
    await using s = await run({}, [tries("api.writeFile('package-lock.json', '{}')", "api.git({op: 'push', remote: 'origin', ref: 'main'})",
      "api.writeFile('a.txt', 'new')", "api.writeFile('web/package.json', '{}')"), "Done.", "I can't run tests here."], { before: f => {
      repository(f.root);
      commitFile(f.root, "README.md");
      git(f.root, "remote", "add", "origin", "https://example.com/x.git");
      copyFileSync(join(import.meta.dir, "../../examples/.jharness/hooks/guard.js"), join(dir(f.home, ".jharness/hooks"), "guard.js"));
    } });
    expect(s.asked(1), "the post-tool hook (spec 164)").toContain("Hook notes:\n[guard] package.json was edited by hand");
    expect(s.asked(1)).toContain("blocked by hook guard: package-lock.json is written by the build tool");
    expect(s.asked(1)).toContain("blocked by hook guard: pushing to main is not allowed");
    expect(exists(join(s.root, "package-lock.json"))).toBeFalse();
    expect(s.asked(2), "the stop hook").toContain("[guard] You changed files but didn't run the tests");
    expect(s.replay.requests, "it continues once, then lets the agent finish").toHaveLength(3);
  });
  test("a stop ends the hook that runs, and none starts after it", async () => {
    const { r, made } = await making({ slow: "function preTool() { while (true); }", after: "function postTool() { while (true); }" });
    const cut = new AbortController(), t0 = performance.now(), blocked = Cancel.by(cut.signal, () => r.preTool("main", "writeFile", "write", "", {}));
    setTimeout(() => cut.abort(), 300);
    expect(await blocked, "a guard that didn't answer lets nothing through").toBe("slow failed (interrupted), so the call was blocked");
    made.clear();
    await Cancel.by(cut.signal, () => r.postTool("main", "writeFile", "write", "", "ok", "x", null));
    expect(made.size).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
  test("a link among the hooks isn't followed, and the user's own hooks of two agents run at the same time", async () => {
    const { r, f } = await making({ wait: `function preTool(c) { ${runsUntil("JSON.parse(api.stat(c.agent + '.now')).exists")} return {block: c.agent}; }` });
    link(join(f.home, ".jharness/hooks/way.js"), join(f.home, ".jharness/hooks/wait.js"));
    const agents = ["main", "sub-1"], blocked = Promise.all(agents.map(agent => r.preTool(agent, "readFile", "read", "", {})));
    await until("both to run", () => agents.every(a => looks(f.events, a) > 0));
    for (const a of agents) letGo(f.root, a);
    expect(await blocked).toEqual(["wait: main", "wait: sub-1"]);
    const again = await HookRunner.load({ home: f.home, workspace: f.root, trusted: false }, new TurnCounter("main"), f.services(), () => { throw new Error("no engine"); });
    expect(Object.fromEntries(again.errors)).toEqual({ "~/.jharness/hooks/wait.js": "no engine", "~/.jharness/hooks/way.js": "must be a regular file, not a link" });
    unlinkSync(join(f.home, ".jharness/hooks/way.js"));
  });
});
