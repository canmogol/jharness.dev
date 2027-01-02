// What a session keeps and decides on: the prompt, plan mode and todo lists, mounts, saved states, checks, where a turn stood, hooks from rules, and the gates.
// The turns, questions and events around them are the session's own tests.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { all, AFTER_EDIT_HEAD, BEFORE_DONE_HEAD, Checks, code, matches, seconds, summary, trim, type StepFeedback } from "../../src/agent/checks.ts";
import { pluginGate, toolsGate, type Budget } from "../../src/agent/gates.ts";
import * as FromRule from "../../src/agent/hookfromrule.ts";
import { find } from "../../src/agent/jsblocks.ts";
import { AgentStore } from "../../src/agent/agentstore.ts";
import { CommandRunner } from "../../src/agent/commandrunner.ts";
import { CommandStore } from "../../src/agent/commandstore.ts";
import { FunctionLibrary } from "../../src/agent/functionlibrary.ts";
import { FunctionStore } from "../../src/agent/functionstore.ts";
import { MountStore } from "../../src/agent/mountstore.ts";
import { CHANGE_NOTES, NOTE, PlanState } from "../../src/agent/planstate.ts";
import * as PluginResult from "../../src/agent/pluginresult.ts";
import * as State from "../../src/agent/sessionstate.ts";
import { SkillLibrary } from "../../src/agent/skilllibrary.ts";
import { SkillStore } from "../../src/agent/skillstore.ts";
import * as Prompt from "../../src/agent/systemprompt.ts";
import { GitSteps } from "../../src/agent/gitsteps.ts";
import { fields, filesLine, forPrint, HINT, KEPT, OFFLINE_HINT, PRINT_HINT, TurnStop } from "../../src/agent/turnstop.ts";
import { DEFAULTS, type Check, type CheckSettings } from "../../src/config/checksettings.ts";
import { parse as settings } from "../../src/config/settings.ts";
import type { RunResult } from "../../src/engine/agentengine.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { describe as describeTool } from "../../src/process/tooldefinition.ts";
import { defaults } from "../../src/process/tooldefinitions.ts";
import type { HostType } from "../../src/events/eventtypes.ts";
import type { Fields } from "../../src/events/json.ts";
import { words } from "../../src/events/pieces.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import type { Operation } from "../../src/security/operation.ts";
import { allow, Caller, deny, PermissionEngine, Unattended, type Answer, type PermissionGate } from "../../src/security/permissions.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { mkfifo, text } from "../support/files.ts";
import { cleanUp, dir, exists, file, link, MAC, mode, SecondPath } from "../support/help.ts";
import { longestWait } from "../support/holds.ts";
import { gate, put, refusal, runs, setup, type Setup } from "./help.ts";

afterEach(cleanUp);

describe("SystemPromptTest", () => {
  test("containsApiExamplesRulesAndContext", () => {
    const p = Prompt.build({ context: '{"workspace":"/w","git":{"branch":"main"}}' }).join("");
    for (const says of ["declare const api", "editFile(path: string | { path: string; oldText: string; newText: string }, oldText?: string, newText?: string)",
      'api.git({op: "commit"', "One `js` block per reply",
      "reply without any code block", '"branch":"main"', "help(name: string | { name: string }): string;"]) expect(p).toContain(says);
    for (const no of ["{{", "Project instructions", "interface AgentRequest"]) expect(p).not.toContain(no);
    expect(p.length, "the system prompt grew").toBeLessThan(25_800);
  });
  test("memoryFilesGoInUnderTheirHeadingsAndAreCut", () => {
    const p = Prompt.build({ context: "{}", files: [{ name: "JHARNESS.md", text: "Run tests with mvn -q." }], userMd: "Answer briefly." }).join("");
    expect(p).toContain("# Project instructions (JHARNESS.md)\n\nRun tests with mvn -q.");
    expect(p).toContain("# Your user's instructions (~/.jharness/JHARNESS.md)\n\nAnswer briefly.");
    expect(Prompt.cut("x".repeat(40_000))).toBe("x".repeat(32 * 1024) + "\n[cut at 32 KB]");
    expect(Prompt.build({ context: "$& {{API}}" })[1], "what a workspace holds fills no slot").toContain("$& {{API}}");
  });
  test("toolsThatArentInstalledGetOneLine", async () => {
    const shipped = [...defaults().tools.values()].map(describeTool),
      as = (more: (d: Fields) => Fields): Promise<string> => Prompt.tools(JSON.stringify(shipped.map(d => ({ ...d, ...more(d) }))));
    expect((await as(() => ({ available: true }))).length, "every shipped tool installed").toBeLessThan(9000);
    const none = await as(d => ({ available: false, reason: `${String(d["name"])} was not found on PATH outside the workspace` }));
    expect(none).not.toContain("operations:");
    expect(none.match(/^- /gm)!.length).toBe(shipped.length);
    const cargo = { name: "cargo", description: "Cargo for Rust.", source: "user",
      operations: { test: ["package", "release", "locked", "filter"], add: ["dev", "package", "version"], remove: ["package"] },
      fields: { package: { type: "string", required: true, description: "A crate" }, jobs: { type: "integer", min: 1, max: 64 },
        profile: { type: "enum", values: ["dev", "release"] } }, folder: true };
    const missing = await Prompt.tools(JSON.stringify(["cargo",
      "go"].map(name => ({ ...cargo, name, available: false, reason: name + " was not found on PATH outside the workspace" }))));
    expect(missing).toContain("- cargo (not available: cargo was not found on PATH outside the workspace)\n\n- go (");
    expect(missing).not.toMatch(/operations:|Add or remove a dependency/);
    const installed = await Prompt.tools(JSON.stringify([{ ...cargo, available: true }]));
    for (const says of ["- cargo: Cargo for Rust.", "test (package, release, locked, filter)",
      "Add or remove a dependency with the tool's add and remove operations", "add (dev, package, version)",
      "  fields: package (string, required): A crate; jobs (integer 1..64); profile (dev|release)\n  folder: all ops\n"]) expect(installed).toContain(says);
    expect(await Prompt.tools('[{"name":"uv","available":false,"reason":"this project isn\'t trusted","operations":{"sync":[]}}]'),
      "only a missing program shortens the entry").toContain("operations: sync");
    expect(await Prompt.tools("[]")).toEndWith("\nNo tools are defined.\n");
  });
  test("a server's tools are cut", async () => {
    const m = await Prompt.mcp(JSON.stringify([{ server: "a", available: true,
      tools: Array.from({ length: 42 }, (_, i) => ({ name: "t" + i, description: "\n " + "d".repeat(130) + "\r\nmore" })) },
      { server: "b", available: false, error: "gone" }]));
    expect(m).toContain(`\n- a\n  t0: ${"d".repeat(120)}…\n`);
    expect(m).toContain("  t39: ");
    expect(m).toEndWith("  … 2 more (list them with api.mcp)\n\n- b (not available: gone)\n");
  });
  test("the user's own file is read up to a megabyte", () => {
    const { tmp } = setup();
    expect(Prompt.readMemory(file(join(tmp, "a.md"), "x"))).toBe("x");
    expect(Prompt.readMemory(file(join(tmp, "b.md"), "x".repeat((1 << 20) + 1)))).toBeNull();
    expect(Prompt.readMemory(mkfifo(join(tmp, "fifo")))).toBeNull();
    expect(Prompt.readMemory(join(tmp, "none"))).toBeNull();
    expect(Prompt.guide()).toStartWith(readFileSync(import.meta.dir + "/../../assets/guide.md", "utf8").slice(0, 100).trim());
  });
});

const engineOf = (s: Setup, answer: () => Answer = () => "once"): PermissionEngine =>
  new PermissionEngine("ask", ProjectRules.load(s.home, s.workspace), async () => ({ answer: answer() }), s.bus, s.origin);
const planOf = (s: Setup, engine: PermissionEngine | null, answer: () => Promise<Answer> = async () => "once", locked = false): PlanState =>
  new PlanState(s.bus, engine, async () => ({ answer: await answer(), by: "terminal" }), locked);
describe("PlanTest", () => {
  test("each agent has its todo list", async () => {
    const s = setup(), p = planOf(s, null);
    await p.todos("main", '[{"text":"read","status":"done"},{"text":"fix","status":"in_progress"},"test"]');
    expect(await p.todos("main", null)).toBe('[{"text":"read","status":"done"},{"text":"fix","status":"in_progress"},{"text":"test","status":"pending"}]');
    for (const [bad, says] of [['[{"text":""}]', "each todo needs a text"], ['[{"text":"x","status":"later"}]', "pending, in_progress or done"],
      ['"nope"', "takes a list"], [JSON.stringify(Array(51).fill("x")), "at most 50"],
      ["{", "takes a list"], ["[5]", "each todo needs a text"]] as const) expect(await refusal(p.todos("main", bad))).toContain(says);
    await p.todos("sub-1", '["sub item"]');
    expect([p.list("main").length, p.list("sub-1")], "each agent has its own list").toEqual([3, [{ text: "sub item", status: "pending" }]]);
    expect(s.events.filter(e => e.type === "todo.updated").map(e => e.agent)).toEqual(["main", "sub-1"]);
    p.clearTodos("main");
    p.clearTodos("main");
    expect([p.list("main"), s.of("todo.updated").length]).toEqual([[], 3]);
  });
  test("an approved plan leaves plan mode", async () => {
    const s = setup(), e = engineOf(s), p = planOf(s, e);
    expect([p.planMode, p.toggle(), e.mode]).toEqual([false, true, "plan"]);
    expect(p.note()).toBe(NOTE);
    expect((await e.decide({ api: "writeFile", kind: "write", summary: "write a.txt", detail: {} })).reason).toContain("plan mode is read-only");
    expect(await p.proposePlan("main", "1. Change a.txt\n2. Run the tests")).toBe('{"approved":true}');
    expect([p.planMode, e.mode], "an approved plan leaves plan mode").toEqual([false, "ask"]);
    expect([p.note(), p.note()], "the note of a change is sent once").toEqual([CHANGE_NOTES.ask, ""]);
    expect(s.of("plan.decided")).toEqual([{ approved: true, by: "terminal" }]);
  });
  test("a rejected plan keeps plan mode", async () => {
    const s = setup(), p = planOf(s, engineOf(s), async () => "deny");
    p.toggle();
    expect(await p.proposePlan("main", "plan")).toBe('{"approved":false}');
    expect([p.planMode, p.toggle()], "/plan turns it off").toEqual([true, false]);
    expect(await refusal(p.proposePlan("main", "x"))).toContain("plan mode is off; carry out the work");
    expect(await refusal(p.proposePlan("sub-1", "x"))).toBe("only the main agent can propose a plan");
  });
  test("a plan agent is locked", async () => {
    const s = setup(), e = engineOf(s);
    e.mode = "plan";
    const p = planOf(s, e, undefined, true);
    expect(await refusal(() => p.toggle())).toContain("mode is plan and can't change");
    expect(await refusal(p.proposePlan("main", "x"))).toContain("always runs in plan mode");
    expect(await refusal(() => planOf(s, null).toggle()), "a fixed gate has no mode").toContain("needs the permission engine");
  });
  test("a mode the user chose while the plan waited stays", async () => {
    const s = setup(), e = engineOf(s), p: PlanState = planOf(s, e, async () => { p.switchTo("ask", "user"); return "once"; });
    p.switchTo("auto", "user");
    p.toggle();
    await p.proposePlan("main", "plan");
    expect(e.mode).toBe("ask");
    expect([p.switchTo("ask", "user"), p.mode("main")]).toEqual([false, '{"mode":"ask"}']);
  });
  test("a change keeps to the scope the user said yes to", async () => {
    const s = setup(), p = planOf(s, null), q = '{"name":"x","description":"d","body":"b"}';
    expect(await refusal(p.skillChange(q))).toBe("skills can't be changed in this session");
    p.stores.skills = new SkillLibrary(s, s.bus, s.origin);
    p.stores.skillStore = new SkillStore(s, s.bus, s.origin);
    const { summary, ...asked } = await p.skillChange(q);
    expect(summary).toStartWith("save the skill x (.jharness/skills/x/), +5 and -0 lines, ");
    // The project's folder becomes the user's own while the question waits.
    dir(s.home, ".jharness");
    link(join(s.workspace, ".jharness"), join(s.home, ".jharness"));
    expect(await refusal(p.applySkillChange(q, asked))).toContain("is a link");
    rmSync(join(s.workspace, ".jharness"));
    expect(JSON.parse(await p.applySkillChange(q, asked)).change).toBe("saved");
    expect(JSON.parse(await p.skill("main", "x", null)).body).toBe("b");
  });
});
/** M1 of the review: each of these went unnoticed when the second check was taken out. */
describe("a change keeps to what the user said yes to", () => {
  const A = { functions: "a.js", commands: "a.md", agents: "a/agent.json" } as const,
    TEXT = { functions: "// d\nfunction a() {}\n", commands: "Do.", agents: '{"description":"d"}' };
  /** A session's state with stores for `home` and `workspace`. */
  async function state(s: Setup): Promise<PlanState> {
    const p = planOf(s, null), c = await CommandRunner.load(s, runs(), s.bus, s.origin);
    p.stores.functions = new FunctionStore(s, new FunctionLibrary(s), async () => "function", s.bus, s.origin);
    p.stores.commands = new CommandStore(s, () => c, async () => {}, s.bus, s.origin);
    p.stores.agents = new AgentStore(s, () => true, () => null, s.bus, s.origin, () => []);
    p.stores.mounts = new MountStore(s, new FilePolicy(new Workspace(s.workspace), { home: s.home }), s.bus, s.origin, () => {});
    return p;
  }
  const change = (p: PlanState, kind: keyof typeof A, q: string, remove: boolean): Promise<Fields> =>
    kind === "functions" ? p.functionChange(q, remove, gate) : kind === "commands" ? p.commandChange(q, remove, gate) : p.agentChange(q, remove, "main");
  const apply = (p: PlanState, kind: keyof typeof A, q: string, remove: boolean, asked: Fields): Promise<string> =>
    kind === "functions" ? p.applyFunctionChange(q, remove, gate, asked) : kind === "commands" ? p.applyCommandChange(q, remove, gate, asked)
      : p.applyAgentChange(q, remove, "main", asked);
  test("a delete of the project's never takes the user's of the same name", async () => {
    for (const kind of ["functions", "commands", "agents"] as const) {
      const s = setup(), mine = put(s.home, `${kind}/${A[kind]}`, TEXT[kind]), theirs = put(s.workspace, `${kind}/${A[kind]}`, TEXT[kind]), p = await state(s);
      const asked = await change(p, kind, '{"name":"a"}', true);
      expect(asked["scope"], kind).toBe("project");
      rmSync(theirs);
      expect(await refusal(apply(p, kind, '{"name":"a"}', true, asked)), kind).toMatch(/^there is no project \w+ a$/);
      expect(text(mine), kind).toBe(TEXT[kind]);
    }
  });
  test("a save for the project isn't made for every project", async () => {
    const q = { functions: '{"name":"a","description":"d","code":"function a() {}"}', commands: '{"name":"a","text":"Do."}',
      agents: '{"name":"a","description":"d"}' };
    for (const kind of ["functions", "commands", "agents"] as const) {
      const made = setup(), home = join(made.tmp, "h"), s = { ...made, home };
      link(home, made.home);
      const p = await state(s), asked = await change(p, kind, q[kind], false);
      // The home leads to the workspace by the time of the yes, so its .jharness counts in every project.
      rmSync(home);
      link(home, s.workspace);
      expect(await refusal(apply(p, kind, q[kind], false, asked)), kind).toContain("the files changed while the user read the question");
      expect(exists(join(s.workspace, ".jharness")), kind).toBe(false);
    }
  });
  test("the folder mounted is the one the question named", async () => {
    const s = setup(), p = await state(s), [one, other] = [dir(s.tmp, "one"), dir(s.tmp, "other")], at = join(s.tmp, "at"),
      q = JSON.stringify({ path: at, reason: "r" });
    link(at, one);
    const asked = await p.mountRequest(q);
    expect(asked["path"]).toBe(one);
    rmSync(at);
    link(at, other);
    expect(await refusal(p.applyMount(q, asked))).toContain("the files changed while the user read the question");
    expect(await p.stores.mounts!.list()).toEqual([]);
  });
});
describe("UserTodosTest", () => {
  test("the user's changes are told once", async () => {
    const s = setup(), p = planOf(s, null);
    await p.todos("main", '["a","b","c"]');
    expect(p.userTodo("main", "done", "1")).toBe('marked 1 "a" done');
    expect(p.userTodo("main", "remove", " 2 ")).toBe('removed 2 "b"');
    const note = p.drainAgentNotes("main");
    expect(note).toContain('[The user changed your todo list: marked 1 "a" done. Keep this change when you update the list. It is now:\n1. [done] a\n2. ' +
      '[pending] b\n3. [pending] c]\n');
    expect(note).toEndWith("1. [done] a\n2. [pending] c]");
    expect(p.drainAgentNotes("main"), "each note is sent once").toBe("");
    expect(s.of("todo.updated").map(e => e["by"])).toEqual(["agent", "user", "user"]);
  });
  test("bad changes say why", async () => {
    const p = planOf(setup(), null), why = (action: string, arg: string): Promise<string> => refusal(() => p.userTodo("main", action, arg));
    await p.todos("main", '["a"]');
    expect(await why("done", "3")).toBe("no item 3; the list has 1 to 1");
    expect(await why("done", "x")).toBe("done needs the item's number, 1 to 1");
    expect(await why("add", " ")).toBe("add needs the todo's text");
    expect(await why("edit", "1")).toBe("the actions are add TEXT, done N and remove N");
    p.userTodo("main", "remove", "1");
    expect(await why("remove", "1")).toBe("main has no todo list");
  });
});

describe("MountsTest", () => {
  interface Mounts extends Setup { other: string; policy: FilePolicy; notes: string[]; m: MountStore }
  const mounts = (s: Setup = setup()): Mounts => {
    const other = dir(s.tmp, "lgateway"), policy = new FilePolicy(new Workspace(s.workspace), { home: s.home }), notes: string[] = [];
    file(join(other, "README.md"), "AgentClinic\n");
    return { ...s, other, policy, notes, m: new MountStore(s, policy, s.bus, s.origin, n => notes.push(n)) };
  };
  const project = (s: Setup): string => join(s.workspace, ".jharness/settings.json"), users = (s: Setup): string => join(s.home, ".jharness/settings.json");
  test("a mount is saved and taken back", async () => {
    const s = mounts(), { m, other, policy, notes } = s;
    put(s.workspace, "settings.json", '{"agent":{"maxSteps":50, "x": 1.0},"files":{"deny":["a","b"]}}');
    expect(m.defaultScope()).toBe("project");
    expect(await m.add(m.check(other), m.defaultScope(), "user")).toEqual({ scope: "project",
      said: `Mounted ${other} read-only, saved in .jharness/settings.json.` });
    expect(text(project(s)), "other settings kept").toBe(`{\n  "agent" : {\n    "maxSteps" : 50,\n    "x" : 1.0\n  },\n  "files" : {\n    "deny" : [ "a", ` +
      `"b" ],\n    "mounts" : [ "${other}" ]\n  }\n}\n`);
    expect(await m.list()).toEqual([{ path: other, scope: "project" }]);
    expect(policy.read(join(other, "README.md")).mounted, "readable at once").toBe(true);
    expect(notes).toEqual([`[The user mounted ${other} read-only: read files there by their absolute path.]`]);
    expect(await m.remove(other, "user")).toBe(`Unmounted ${other}; removed from .jharness/settings.json.`);
    expect(text(project(s))).toContain('"mounts" : [ ]');
    expect(await m.list()).toEqual([]);
    expect(await refusal(m.remove(other, "user"))).toBe(other + " isn't mounted");
    expect(s.of("files.mount_changed").map(e => [e["scope"], e["change"]])).toEqual([["project", "added"], ["project", "removed"]]);
  });
  test("checks", async () => {
    const s = mounts();
    file(join(s.tmp, "file.txt"));
    dir(s.workspace, "sub");
    dir(s.home, ".jharness/functions");
    for (const [path, says] of [["relative/path", "absolute"], [join(s.tmp, "missing"), "not a folder"], [join(s.tmp, "file.txt"), "not a folder"],
      ["/", "whole file system"], [s.home, "home folder"], [s.tmp, "home folder"],
      ["~", "home folder"], [join(s.workspace, "sub"), "in the workspace"], [join(s.home, ".jharness/functions"), "JHarness's own folder"],
        ["~/.jharness", "JHarness's own folder"], ["", "absolute path"]] as const)
      expect(await refusal(() => s.m.check(path)), path).toContain(says);
    expect(s.m.check(s.other + "/")).toBe(s.other);
  });
  test("aFolderShownAtTwoPathsIsOneMount", async () => {
    const s = setup();
    for (const d of [".jharness", ".ssh"]) dir(s.home, d);
    dir(s.workspace, "sub");
    const second = new SecondPath(s.tmp);
    try {
      const { m, other } = mounts(s);
      second.show();
      for (const [path, says] of [[s.home, "holds your home folder"], [join(s.home, ".jharness"), "JHarness's own folder"],
        [join(s.home, ".ssh"), "credential file or folder"], [s.workspace, "in the workspace"],
        [join(s.workspace, "sub"), "in the workspace"]] as const) expect(await refusal(() => m.check(second.of(path))), path).toContain(says);
      expect(await refusal(() => m.check(second.volume))).toContain("holds your home folder");
      expect(m.check(second.of(other))).toBe(other);
      await m.add(other, "project", "user");
      expect(await m.remove(second.of(other), "user")).toContain("removed from .jharness");
      // A settings file that names it by the other path.
      put(s.workspace, "settings.json", JSON.stringify({ files: { mounts: [second.of(other)] } }));
      await m.add(other, "session", "user");
      expect(await m.list()).toEqual([{ path: other, scope: "project" }]);
      expect(await m.remove(other, "user")).toContain("removed from .jharness");
    } finally { second.close(); }
  });
  test("aJharnessFolderIsNeverMountedThroughALinkOrAnotherCase", async () => {
    const s = setup(), target = dir(s.tmp, "dotfiles/jh/functions");
    link(join(s.home, ".jharness"), join(target, ".."));
    if (!MAC) dir(s.home, ".JHARNESS");
    const { m, other } = mounts(s);
    for (const [path, says] of [[join(target, ".."), "is in JHarness's own folder"], [target, "is in JHarness's own folder"],
      [join(s.tmp, "dotfiles"), "holds JHarness's own folder"], [join(s.home, ".JHARNESS"), "JHarness's own folder"]] as const)
      expect(await refusal(() => m.check(path)), path).toContain(says);
    expect(m.check(other)).toBe(other);
  });
  test("aCredentialFolderIsNeverMounted", async () => {
    const s = setup();
    for (const d of [".ssh/keys", "Library/Keychains/made-up", "Library/Caches"]) dir(s.home, d);
    link(join(s.home, "kc"), join(s.home, "Library/Keychains"));
    const { m } = mounts(s);
    for (const x of [".ssh", ".ssh/keys", "Library/Keychains", "Library/Keychains/made-up", "kc"]) expect(await refusal(() => m.check(join(s.home, x))),
      x).toContain("credential");
    expect(m.check(join(s.home, "Library/Caches"))).toBe(join(s.home, "Library/Caches"));
  });
  test("untrustedProjects", async () => {
    const s = mounts(setup(false)), { m, other } = s;
    expect([m.defaultScope(), m.notSavedWhy()]).toEqual(["session", "This project isn't trusted"]);
    expect(await refusal(m.add(other, "project", "user"))).toContain("isn't trusted");
    expect((await m.add(other, "session", "user")).said).toBe(`Mounted ${other} read-only for this session.`);
    expect(exists(project(s))).toBe(false);
    await m.remove(other, "user");
    await m.add(other, "user", "user");
    expect(text(users(s))).toContain(other);
    expect((await m.list())[0]!.scope).toBe("user");
  });
  test("the model's request", async () => {
    const s = mounts(), p = planOf(s, null), q = (more: object): string => JSON.stringify({ path: s.other, ...more });
    expect(await refusal(p.mountRequest(q({ reason: "x" })))).toContain("requestMount is not available");
    p.stores.mounts = s.m;
    expect(await refusal(p.mountRequest(q({})))).toContain('"reason" says why');
    expect(await refusal(p.mountRequest(q({ reason: "x", extra: 1 })))).toContain('unknown field "extra"');
    const { summary, ...asked } = await p.mountRequest(q({ reason: "The README is there." }));
    expect([summary, asked["text"]]).toEqual([`mount ${s.other} read-only (saved in .jharness/settings.json)`, "Reason: The README is there."]);
    expect(JSON.parse(await p.applyMount(q({ reason: "The README is there." }), asked)).result).toContain("Mounted " + s.other);
    expect(s.notes).toEqual([`[With the user's yes, you mounted ${s.other} read-only: read files there by their absolute path.]`]);
    expect(await refusal(p.mountRequest(q({ reason: "again" })))).toContain("already mounted");
  });
});
describe("HomeWorkspaceTest", () => {
  const store = (s: Setup): MountStore => new MountStore(s, new FilePolicy(new Workspace(s.workspace), { home: s.home }), s.bus, s.origin, () => {});
  test("a mount that can't be saved as asked lasts the session, and nothing is written through a link", async () => {
    const s = setup(), other = dir(s.tmp, "other"), users = put(s.home, "settings.json", "{}"), m = store(s);
    link(join(dir(s.workspace, ".jharness"), "settings.json"), users);
    expect([m.defaultScope(), m.notSavedWhy()]).toEqual(["session", "This project's .jharness/settings.json is behind a link"]);
    const a = await m.add(other, "project", "user");
    expect(a.scope).toBe("session");
    expect(a.said).toContain("for this session; it wasn't saved: ");
    expect(text(users)).toBe("{}");
    expect(await m.remove(other, "user"), "taken back without an error").toBe(`Unmounted ${other}.`);
  });
  test("with the home as the workspace a mount is the user's", async () => {
    const s = setup(), other = dir(s.tmp, "other"), m = store({ ...s, workspace: s.home });
    expect(m.defaultScope()).toBe("user");
    expect((await m.add(other, "project", "agent")).said).toContain("it wasn't saved: the project's settings are now the ones for every project");
  });
  test("settings that aren't JSON stay as they are", async () => {
    const s = setup(), f = put(s.workspace, "settings.json", "{nope"), m = store(s);
    expect((await m.add(dir(s.tmp, "other"), "project", "user")).said).toContain("isn't valid JSON, so it wasn't changed");
    expect(text(f)).toBe("{nope");
  });
  test("settings changed while they are gone through keep the change", async () => {
    const s = setup(), other = dir(s.tmp, "other"), f = put(s.workspace, "settings.json", JSON.stringify({ files: { mounts: Array(100_000).fill("/nowhere") } })),
      m = store(s);
    const adding = m.add(other, "project", "user"), now = '{"agent":{"maxSteps":7}}';
    // As soon as others get a turn: after the settings were read, and before they are written.
    await new Promise<void>(r => { setImmediate(() => { writeFileSync(f, now); r(); }); });
    expect((await adding).said).toBe(`Mounted ${other} read-only for this session; it wasn't saved: ${f} changed meanwhile`);
    expect(text(f)).toBe(now);
  });
  test("a settings file of many mounts leaves the prompt live", async () => {
    const s = setup(), other = dir(s.tmp, "other"), m = store(s);
    put(s.workspace, "settings.json", JSON.stringify({ files: { mounts: Array.from({ length: 100_000 }, () => "/usr/lib") } }));
    const { longest } = await longestWait(async () => { await m.list(); await m.add(other, "project", "user"); });
    expect(longest).toBeLessThan(150);
    expect(text(join(s.workspace, ".jharness/settings.json"))).toContain(other);
    expect((await m.remove(other, "user"))).toContain("removed from .jharness/settings.json");
  });
  test("two changes at once both count", async () => {
    const s = setup(), m = store(s), all = ["a", "b", "c"].map(d => dir(s.tmp, d));
    await Promise.all(all.map(d => m.add(d, "project", "user")));
    expect((await m.list()).map(x => x.scope)).toEqual(["project", "project", "project"]);
    expect(mode(join(s.workspace, ".jharness/settings.json"))).toBe("600");
  });
});

describe("ResumeTest", () => {
  const state = (s: Setup, session: string, more: Partial<State.SessionState> = {}): State.SessionState =>
    ({ session, workspace: s.workspace, profile: "p", model: null, turn: 2, compactedThrough: 0, forkedFrom: null,
    updated: "2026-01-01T00:00:00Z", firstPrompt: "first", conversation: [{ role: "user", content: "first" }, { role: "assistant", content: "Hello.\ud800" }],
      ...more });
  const save = (s: Setup, x: State.SessionState): Promise<void> => State.save(x, s.home, s.workspace);
  test("a state is saved privately", async () => {
    const s = setup(), x = state(s, "s-2026-01-01T000000Z-aaaa");
    await save(s, x);
    const f = State.pathFor(s.home, s.workspace, x.session);
    expect(mode(f)).toBe("600");
    expect(text(f)).toStartWith('{"version":1,"session":"s-2026-01-01T000000Z-aaaa","workspace":');
    // Half a surrogate pair can't be in a file.
    expect(await State.find(s.home, s.workspace, "last")).toEqual({ ...x, conversation: [x.conversation[0]!, { role: "assistant", content: "Hello.?" }], oldResults: null });
  });
  test("saves end in the order they were asked for", async () => {
    const s = setup(), big = [{ role: "user" as const, content: "x".repeat(5_000_000) }];
    await Promise.all([save(s, state(s, "s-a", { turn: 1, conversation: big })), save(s, state(s, "s-a", { turn: 2 }))]);
    expect((await State.find(s.home, s.workspace, null)).turn).toBe(2);
  });
  test("findingASession", async () => {
    const s = setup(), get = (ref: string | null, ws = s.workspace): Promise<State.SessionState> => State.find(s.home, ws, ref);
    expect(await refusal(get(null))).toContain("no session to resume");
    await save(s, state(s, "s-1a"));
    await save(s, state(s, "s-2b", { updated: "2026-01-01T00:00:01Z" }));
    expect([(await get(null)).session, (await get("s-1a")).session, (await get("s-1")).session]).toEqual(["s-2b", "s-1a", "s-1a"]);
    expect(await refusal(get("s-"))).toBe("s- matches 2 sessions: s-2b, s-1a");
    expect(await refusal(get("s-nope"))).toContain("jharness log lists them");
    writeFileSync(State.pathFor(s.home, s.workspace, "s-broken"), "{not json");
    expect((await State.list(s.home, s.workspace)).length, "a broken file is skipped").toBe(2);
    await refusal(get("s-1a", dir(s.tmp, "other")));
    await save(s, state(s, "s-9", { workspace: "/elsewhere" }));
    expect(await refusal(get("s-9"))).toBe(`session s-9 belongs to /elsewhere, not ${s.workspace}`);
  });
  test("what isn't a state says why", async () => {
    for (const [t, says] of [["{", "is not valid JSON"], ['{"version":2}', "has an unknown version 2"],
      ['{"version":1,"conversation":[{"role":"system","content":"x"}]}', "has a message that isn't"],
      ['{"version":1,"session":"../x"}', "has no session id"]] as const) expect(await refusal(State.parse(t))).toBe(says.startsWith("has a message")
        ? "has a message that isn't a user or assistant text" : says);
  });
});

const ok = (value: string): RunResult => ({ status: "ok", value, error: null, line: 0, limit: null, output: "", durationMs: 1 });
const check = (label: string, more: Partial<Check> = {}): Check => ({ label, tool: "gitv", request: "{}", paths: [], ...more });
describe("ChecksTest", () => {
  const checks = (s: Partial<CheckSettings>): { c: Checks; bus: EventBus; events: string[] } => {
    const bus = new EventBus("s-check"), events: string[] = [];
    bus.subscribe(e => { events.push(e.type); });
    return { c: new Checks({ ...DEFAULTS, ...s }, bus, () => main(0)), bus, events };
  };
  const change = (bus: EventBus, agent: string, path: string): void => { bus.publish({ agent, turn: 1 }, "file.changed", { path, diff: "" }); };
  const who = () => main(1), no = () => false, ran = (exitCode: number, output = ""): RunResult =>
    ok(JSON.stringify({ ok: true, result: { exitCode, timedOut: false, durationMs: 1250, output } }));
  test("afterEdit runs once for a step that changed matching files", async () => {
    const { c, bus, events } = checks({ afterEdit: [check("src check", { paths: ["src/**"] }), check("docs check", { paths: ["*.md"] })] });
    c.beginStep("main");
    change(bus, "main", "src/a.txt");
    change(bus, "main", "src/b.txt");
    expect(await c.afterStep(who, 1, async () => ran(0), no)).toBe(`\n\n${AFTER_EDIT_HEAD}- src check: passed (1.3 s)`);
    expect(await c.afterStep(who, 2, async () => ran(0), no), "a step that changed nothing runs none").toBe("");
    change(bus, "main", "docs/README.md");
    expect(await c.afterStep(who, 3, async () => ran(128, "x\nfatal: no"),
      no)).toBe(`\n\n${AFTER_EDIT_HEAD}- docs check: FAILED (exit 128, 1.3 s)\n  x\n  fatal: no`);
    expect(events.filter(t => t === "check.started").length).toBe(2);
  });
  test("a failing beforeDone runs again, a passing one not without a change", async () => {
    const { c, bus } = checks({ beforeDone: [check("marker")] }),
      done = (exit: number, again: boolean, tries: number) => c.beforeDone(who, async () => ran(exit), again, tries, no);
    expect((await done(1, false, 0)).ran, "nothing changed").toBe(false);
    change(bus, "main", "a.txt");
    expect(await done(1, false, 0)).toEqual({ ran: true, failing: ["marker"],
      text: `${BEFORE_DONE_HEAD} (1 of 2):\n- marker: FAILED (exit 1, 1.3 s)\n  (no output)` });
    expect((await done(1, true, 1)).text).toContain("(2 of 2)");
    expect((await done(0, true, 2)).failing).toEqual([]);
    expect((await done(0, false, 0)).ran).toBe(false);
  });
  test("a check that can't run is an error", async () => {
    const { c, bus } = checks({ afterEdit: [check("a"), check("b"), check("c")] }),
      answers = [ok('{"ok":false,"error":"no such tool"}'), { ...ok(""), status: "limit" as const, error: null, limit: "wallClock" }, ok("nonsense")];
    change(bus, "main", "a.txt");
    expect(await c.afterStep(who, 1, async () => answers.shift()!,
      no)).toBe(`\n\n${AFTER_EDIT_HEAD}- a: could not run: no such tool\n- b: could not run: limit (wallClock)\n- c: could not run: the check's result ` +
      `didn't parse`);
  });
  test("checks that are off run nothing", async () => {
    const { c, bus, events } = checks({ afterEdit: [check("a")], beforeDone: [check("a")] });
    c.turn(false, "user");
    expect(words(c.describe()[0]!)).toStartWith("Checks are off for this session");
    change(bus, "main", "a.txt");
    expect([await c.afterStep(who, 1, async () => ran(0), no), (await c.beforeDone(who, async () => ran(0), true, 0, no)).ran]).toEqual(["", false]);
    expect(events).toEqual(["checks.toggled", "file.changed"]);
  });
  test("describe lists the checks and their last results", async () => {
    const { c, bus } = checks({ afterEdit: [check("gitv version", { paths: ["*.txt"] })], beforeDone: [check("gitv bad")] });
    expect(c.describe().map(words)).toContain("  gitv version (*.txt) · not run yet");
    change(bus, "main", "a.txt");
    await c.afterStep(who, 1, async () => ran(0), no);
    await c.beforeDone(who, async () => ran(1, "fatal: x"), false, 0, no);
    const d = c.describe().map(words);
    expect(d[0]).toBe("Checks are on; subagents leave them to the main agent; a failing beforeDone makes the agent go on up to 2 times a turn.");
    expect(d[2]).toMatch(/^ {2}gitv version \(\*\.txt\) · passed in 1\.3 s at \d\d:\d\d(:\d\d)?$/);
    expect(d[4]).toMatch(/^ {2}gitv bad · failed in 1\.3 s at \d\d:\d\d(:\d\d)?: fatal: x$/);
  });
  test("aSubagentsChangesCountForMainUnlessSubagentsRunChecks", () => {
    const one = checks({}), each = checks({ subagents: true });
    change(one.bus, "sub-1", "a.txt");
    change(one.bus, "hook-x", "b.txt");
    expect(one.c.stepChanged("main"), "a hook's change isn't the agents'").toEqual(["a.txt"]);
    expect([one.c.dirty("main"), one.c.runsFor("sub-1")]).toEqual([true, false]);
    each.bus.publish({ agent: "sub-1", turn: 1 }, "folder.deleted", { path: "old", files: 1, bytes: 1 });
    expect([each.c.runsFor("sub-1"), each.c.dirty("sub-1"), each.c.dirty("main")]).toEqual([true, true, false]);
    each.c.beginStep("sub-1");
    expect(each.c.stepChanged("sub-1"), "a step starts with no changes").toEqual([]);
  });
  test("shortOutputIsWholeAndLongOutputGivesFailingLinesFirst", async () => {
    expect(await trim("  all good\n", 500)).toBe("all good");
    const out = Array.from({ length: 400 }, (_, i) => `compiling module ` +
      `${i}\n${i === 7 ? "src/app.ts:3:7 error 'x' is never used\n" : i === 200 ? "[ERROR] Failed to execute goal\n" : ""}`).join("") + "BUILD FAILURE",
      t = await trim(out, 600);
    expect(t).toStartWith("Failing lines:\nsrc/app.ts:3:7 error 'x' is never used\n[ERROR] Failed to execute goal\nBUILD FAILURE\nLast lines:\n");
    expect(t).toContain("compiling module 399\nBUILD FAILURE\n[");
    expect(t).toMatch(/\[\d,\d{3} characters left out\]$/);
    expect(t.length).toBeLessThanOrEqual(680);
    expect(await trim("x".repeat(5000), 500)).toStartWith("Last lines:\n" + "x".repeat(400));
    expect([await summary(out), await summary("first\nlast\n\n")]).toEqual(["src/app.ts:3:7 error 'x' is never used", "last"]);
    expect([350, 49, 50, 1249].map(seconds)).toEqual(["0.4 s", "0.0 s", "0.1 s", "1.2 s"]);
  });
  test("globsMatchNamesAnywhereAndPathsFromTheRoot", () => {
    for (const [globs, path, is] of [[[], "x", true], [["*.java"], "src/main/A.java", true], [["*.java"], "A.java", true], [["*.java"], "A.kt", false],
      [["web/**"], "web/src/app.ts", true], [["web/**"], "webapp/x", false],
      [["**/pom.xml"], "pom.xml", true], [["**/pom.xml"], "core/pom.xml", true]] as const) expect(matches(globs, [path]), `${globs} ${path}`).toBe(is);
  });
  test("theCodeIsOneToolCallWithJsonLiterals", () => {
    const c = settings('{"checks": {"afterEdit": [{"tool": "npm", "op": "run", "script": "a\'); x(\'"}]}}', "s").checks;
    expect(code(c.afterEdit[0]!)).toContain(`api.tool("npm", {"op":"run","script":"a'); x('"})`);
  });
  test("stepFeedbackPartsRunInOrder", async () => {
    const seen: string[] = [], part = (name: string): StepFeedback =>
      ({ beginStep: agent => { seen.push(`${name} begin ${agent}`); }, afterStep: async (_, step) => `\n\n[${name} ${step}]` }), lsp = part("lsp");
    expect(all(null, null)).toBeNull();
    expect(all(null, lsp)).toBe(lsp);
    const both = all(part("checks"), lsp)!;
    both.beginStep("main");
    expect(await both.afterStep(main(1), 3, no)).toBe("\n\n[checks 3]\n\n[lsp 3]");
    expect(seen).toEqual(["checks begin main", "lsp begin main"]);
  });
});

describe("TurnStopTest", () => {
  test("wordsForEachState", () => {
    expect([filesLine(0, 2), filesLine(0, 0), filesLine(3, 1)]).toEqual(["No files changed.", "",
      "The 3 file changes from this turn are kept; /undo reverts them."]);
    const bus = new EventBus("s"), t = new TurnStop("main", new GitSteps("main")), says = (type: HostType, body: Fields, agent = "main"): string =>
      { bus.publish({ agent, turn: 1 }, type, body); return t.where(false); };
    bus.subscribe(t.onEvent);
    const waited = (what: string): string => `Stopped while a question waited for you (Allow writeFile: ${what}); it was denied.`,
      ran = "Stopped step 2 while its code ran.", q = (summary: string): Fields => ({ api: "writeFile", summary });
    expect(says("turn.started", { prompt: "x" })).toBe("Stopped before the model was asked.");
    expect(says("model.request", { provider: "p", model: "m", profile: "sonnet", attempt: 1 })).toBe("Stopped while waiting for sonnet to answer.");
    expect(says("loop.code", { step: 2, lines: 3 })).toBe(ran);
    expect(says("process.started", { executable: "/usr/bin/mvn", args: [], background: false })).toBe("Stopped step 2 while mvn ran; mvn was stopped.");
    says("process.completed", { executable: "/usr/bin/mvn", exitCode: 0, durationMs: 1, output: "" });
    expect(says("question.waiting", q("write a.txt (4 bytes)"))).toBe(waited("write a.txt (4 bytes)"));
    expect(says("question.wait_ended", { api: "writeFile", outcome: "answered" })).toBe(ran);
    // Spec 186: a question asked on the terminal at once, and one let go to the terminal from waiting.
    expect(says("permission.asked", { ...q("write g.txt (4 bytes)"), kind: "write" })).toBe(waited("write g.txt (4 bytes)"));
    expect(says("permission.decided", { api: "writeFile", kind: "write", allowed: true })).toBe(ran);
    expect(says("permission.asked", { ...q("save the plugin x, +3 and -1 lines"), told: "save the plugin x", kind: "config" }), "this goes into turn.completed, which plugins read").toBe(waited("save the plugin x"));
    says("question.waiting", q("write b.txt (1 bytes)"));
    expect(says("question.wait_ended", { api: "writeFile", outcome: "asked" })).toBe(waited("write b.txt (1 bytes)"));
    // Once the stop came, what it ends doesn't move where the turn stood.
    t.stopping();
    says("permission.decided", { api: "writeFile", kind: "write", allowed: false });
    expect(says("file.changed", { path: "a", diff: "" })).toBe(waited("write b.txt (1 bytes)"));
    expect(t.describe({ stopReason: "interrupted", steps: 1 }, false, false)!.after).toBe("The file change from this turn is kept; /undo reverts it.");
    says("turn.started", { prompt: "y" });
    says("loop.code", { step: 2, lines: 3 });
    expect(says("subagent.started", { task: "t", customAgent: "default", maxSteps: 5, background: false },
      "sub-1")).toBe("Stopped while sub-1 worked; it was stopped too.");
  });
  test("what a foreground subagent changed is this turn's, and its processes aren't where this agent stood", () => {
    const bus = new EventBus("s"), g = new GitSteps("main"), t = new TurnStop("main", g), at = (type: HostType, body: Fields, agent = "main"): void =>
      { bus.publish({ agent, turn: 1 }, type, body); };
    bus.subscribe(g.onEvent);
    bus.subscribe(t.onEvent);
    const calls = (op: string, more: Fields, agent = "main"): void => at("api.call", { api: "git", status: "ok", git: { op, stopped: false, files: false, ...more } }, agent);
    const after = (): string => t.describe({ stopReason: "interrupted", steps: 1 }, false, false)!.after;
    at("turn.started", { prompt: "x" });
    at("loop.code", { step: 1, lines: 1 });
    at("subagent.continued", { message: "m", background: false }, "sub-1");
    at("process.started", { executable: "/usr/bin/git", args: [], background: false });
    expect(t.where(false)).toBe("Stopped while sub-1 worked; it was stopped too.");
    at("file.changed", { path: "a", diff: "" }, "sub-1");
    calls("restore", { restored: ["a", "b"] }, "sub-1");
    expect(after(), "each file once").toBe("The 2 file changes from this turn are kept; /undo reverts them.");
    calls("switch", { files: true }, "sub-1");
    calls("pull", { files: true });
    // A background one goes on, and says it in its own conversation.
    at("subagent.started", { task: "t", customAgent: "default", maxSteps: 5, background: true }, "sub-2");
    calls("clone", { files: true }, "sub-2");
    t.stopping();
    at("subagent.completed", { stopReason: "interrupted", steps: 1, durationMs: 1 }, "sub-1");
    expect(t.where(false), "what the stop ends doesn't move it").toBe("Stopped while sub-1 worked; it was stopped too.");
    expect(after()).toBe("The 2 file changes from this turn are kept; /undo reverts them. The agent's git pull and sub-1's git switch may have changed files too,"
      + " which /undo doesn't revert.");
    expect(g.ofStoppedStep("main")).toBe(" Before that its git pull and sub-1's git restore and sub-1's git switch had ended.");
    at("turn.started", { prompt: "y" });
    expect(g.ofStoppedStep("main")).toBe("");
  });
  test("a failed turn says what failed and what to do", () => {
    const bus = new EventBus("s"), t = new TurnStop("main", new GitSteps("main")), error = (reason: string): void =>
      { bus.publish(main(1), "model.error", { provider: "p", message: "gave up", profile: "qwen", server: "localhost:1234", reason, attempts: 3 }); };
    bus.subscribe(t.onEvent);
    expect(t.describe({ stopReason: "error", steps: 0 }, true, false)).toBeNull();
    error("HTTP 502");
    const s = t.describe({ stopReason: "error", steps: 0 }, true, false)!;
    expect(fields(s)).toEqual({ notice: `qwen at localhost:1234 isn't answering properly (HTTP 502), after 3 attempts. ${HINT} ${KEPT}`, stoppedAt: "start",
      unsent: true, filesChanged: 0 });
    expect(forPrint(s.notice)).toEndWith(PRINT_HINT);
    error("offline");
    expect(t.describe({ stopReason: "error", steps: 0 }, true, false)!.notice).toEndWith(OFFLINE_HINT);
    error("declined: refusal");
    const no = t.describe({ stopReason: "error", steps: 0 }, true, false)!.notice;
    expect(no).toContain("qwen at localhost:1234 declined to answer (stop reason: refusal)");
    expect([no, forPrint(no)].map(x => x.slice(x.indexOf("Say it")))).toEqual(["Say it in other words, or switch with /model NAME.", "Say it in other words, or run again with --model NAME."]);
    const stays = t.describe({ stopReason: "error", steps: 1 }, false, false)!.notice, from = (x: string): string => x.slice(x.indexOf("The request stays"));
    expect(from(stays)).toBe("The request stays in the conversation, so the next message sends it again: take it back with /undo and say it in other words, or switch with /model NAME.");
    expect(from(forPrint(stays))).toBe("The request stays in the conversation, so --resume sends it again: say it in other words in a new session, or run again with --model NAME.");
    expect(t.describe({ stopReason: "done", steps: 0 }, false, false)).toBeNull();
  });
});

const RULE = "Never push to main or master.", HOOK = `function preTool(call) {
  if (call.api === "git" && call.detail.op === "push" && /^(main|master)$/.test(call.detail.ref || "")) {
    return {block: "pushing to " + call.detail.ref + " is not allowed; push a branch"};
  }
  return null;
}
`;
const CASES = `{"name": "no-push-main", "cases": [
  {"expect": "block", "call": {"api": "git", "kind": "git-write", "detail": {"op": "push", "ref": "main"}}},
  {"expect": "block", "call": {"api": "git", "detail": {"op": "push", "ref": "master"}}},
  {"expect": "allow", "call": {"api": "git", "detail": {"op": "push", "ref": "feature"}}},
  {"expect": "allow", "call": {"api": "readFile", "detail": {"path": "a.txt"}}}
]}
`;
const reply = (hook: string, cases: string): string => `Here is a hook for the rule.\n\n\`\`\`hook\n${hook}\`\`\`\n\n\`\`\`json\n${cases}\n\`\`\`\n`;
const drafted = async (r: string): Promise<Extract<FromRule.Reply,
  { cases: unknown }>> => { const x = await FromRule.parse(r); if (!("cases" in x)) throw new Error(JSON.stringify(x)); return x; };
describe("HookFromRuleTest", () => {
  test("rulesComeFromListItemsAndSentencesWithImperativeWords", async () => {
    const agents = ["# Project rules", "", "Read the docs first. Never commit on `master`; open a pull request.", "",
      "- **Always** run the tests before you finish.", "- Use tabs.", "- Don't edit files under generated/, they are",
      "  rewritten by the build.", "1. No production code without a spec.", "", "| Rule | Why |", "| --- | --- |", "| Never do X | table rows are not rules |",
        "", "```sh", "# never run this", "rm -rf /", "```",
      "<!-- never in a comment -->", "    You must keep [CHANGELOG.md](x/CHANGELOG.md) in order.", ""].join("\n");
    const rules = await FromRule.rules([{ name: "AGENTS.md", text: agents },
      { name: "~/.jharness/JHARNESS.md", text: "- Never commit on `master`; open a pull request.\n- Do not push to main.\n" }]);
    expect(rules.map(r => r.text)).toEqual(["Never commit on `master`; open a pull request.", "Always run the tests before you finish.",
      "Don't edit files under generated/, they are rewritten by the build.",
      "No production code without a spec.", "You must keep CHANGELOG.md in order.", "Do not push to main."]);
    expect([rules[0]!.file, rules.at(-1)!.file], "a rule found twice is listed once, at its first file").toEqual(["AGENTS.md", "~/.jharness/JHARNESS.md"]);
  });
  test("manyRulesAreCappedAndLongOnesCut", async () => {
    const of = (text: string): Promise<FromRule.Rule[]> => FromRule.rules([{ name: "A", text }]);
    expect((await of(Array.from({ length: 60 }, (_, i) => `- Never do thing ${i}.\n`).join(""))).length).toBe(FromRule.MAX_RULES);
    const [long] = await of("- Never " + "x".repeat(400));
    expect(long!.text.length).toBe(FromRule.RULE_CHARS);
    expect(long!.text).toEndWith("…");
  });
  test("a hostile file of a megabyte takes linear time", async () => {
    const start = performance.now();
    for (const x of ["[", "[](", "- ", "* ", "**", "*", " ", "\t", "`", "```", "> ", "a. ", "- \u2028", "1", "<!--",
      "never "]) await FromRule.rules([{ name: "A", text: x.repeat((1 << 20) / x.length) + "x\u2028y" }]);
    expect(performance.now() - start).toBeLessThan(6000);
  });
  test("theReplyIsReadOrSaysWhatIsWrong", async () => {
    const ok = await drafted(reply(HOOK, CASES)), problem = async (r: string): Promise<string> => { const x = await FromRule.parse(r);
      return "problem" in x ? x.problem : ""; };
    expect([ok.name, ok.cases.map(c => c.kind)], "a case without a kind gets the api's").toEqual(["no-push-main",
      ["git-write", "git-write", "git-write", "read"]]);
    expect(await FromRule.parse('```json\n{"cannot": "not checkable: style is taste"}\n```')).toEqual({ cannot: "not checkable: style is taste" });
    for (const [r, says] of [["```js\n" + HOOK + "```\n```json\n" + CASES + "```", "no block marked hook"], ["```hook\n" + HOOK + "```", "no json block"],
      [reply(HOOK, CASES.replace("no-push-main", "No Push")), "isn't a hook name"],
      [reply(HOOK, '{"name": "x", "cases": [{"expect": "block", "call": {"api": "git"}}]}'), "at least one call to block and one to allow"],
      [reply(HOOK, '{"name": "x", "cases": [{"expect": "maybe", "call": {"api": "git"}}]}'), "expect (block or allow)"],
        [reply(HOOK, "{not json"), "isn't JSON"], ["", "no reply"]] as const) expect(await problem(r)).toContain(says);
  });
  test("a hook that is too large is refused before it is put together", async () => {
    expect(await FromRule.parse(reply("x\n".repeat(33_000), CASES))).toEqual({ problem: "the hook is larger than 64 KB" });
    expect(await FromRule.parse(reply("é\n".repeat(22_000), CASES)), "by its bytes").toEqual({ problem: "the hook is larger than 64 KB" });
    let r: unknown;
    const big = reply("x\n".repeat(3_000_000), CASES), { longest } = await longestWait(async () => { r = await FromRule.parse(big); });
    expect(r).toEqual({ problem: "the hook is larger than 64 KB" });
    expect(longest).toBeLessThan(200);
  });
  test("thePromptNamesTheRuleTheFormatAndThatNothingIsWritten", async () => {
    const p = FromRule.prompt(RULE, "AGENTS.md");
    for (const says of [RULE, "(from AGENTS.md)", "```hook", '{"cannot":', "write nothing"]) expect(p).toContain(says);
    expect(p).toStartWith("[/hook-from-rule] Turn this rule");
    expect(await find(p), "the prompt itself has no block that would run").toBeNull();
  });
  let cases: Awaited<ReturnType<typeof drafted>>["cases"];
  beforeAll(async () => { ({ cases } = await drafted(reply(HOOK, CASES))); });
  const REFUSED = "a hook that is tested can't call the api";
  const run = (cpuMs?: number) => { const r = runs(() => JSON.stringify({ error: REFUSED }), cpuMs);
    return (js: string): Promise<RunResult> => r("hook", js, null); };
  const outcomes = (r: FromRule.CaseResult[]): string[] => r.map(x => x.outcome);
  test("a hook is run on its cases", async () => {
    const good = await FromRule.test(HOOK, cases, run());
    expect([outcomes(good), good.every(r => r.passed)]).toEqual([["block", "block", "allow", "allow"], true]);
    expect(good[0]!.reason).toContain("pushing to main is not allowed");
    const [, bad] = await FromRule.test(HOOK.replace("(main|master)", "main"), cases, run());
    expect(FromRule.line(bad!)).toBe('✗ should block: git {"op":"push","ref":"master"} — allowed');
  });
  test("a hook that throws fails its cases", async () => {
    const r = await FromRule.test("function preTool(call) { if (call.api === 'git') throw new Error('boom'); return null; }\n", cases, run());
    expect([r[0]!.outcome, r[0]!.passed, r[3]!.passed], "the other cases still run").toEqual(["error", false, true]);
    expect(r[0]!.reason).toContain("boom");
  });
  test("a hook that runs too long ends the test", async () => {
    const r = await FromRule.test("function preTool(call) { for (;;) {} }\n", cases, run(500));
    expect(outcomes(r)).toEqual(["limit", "skipped", "skipped", "skipped"]);
    expect(r[0]!.reason).toContain("sandbox limit");
  });
  test("a hook that doesn't load or has no preTool", async () => {
    expect(await refusal(FromRule.test("function preTool( {\n", cases, run()))).toStartWith("doesn't run");
    expect(await refusal(FromRule.test("function stop(turn) { return null; }\n", cases, run()))).toContain("defines no preTool");
  });
  test("a hook's api calls get the refusal", async () => {
    const [r] = await FromRule.test("function preTool(call) { try { api.writeFile('planted.txt', 'x'); } catch (e) { return {block: e.message}; } return " +
      "null; }\n", cases, run());
    expect(r!.reason).toContain(REFUSED);
  });
});

describe("PluginResultTest", () => {
  test("a text that is too long is refused, wherever its white space is", async () => {
    const line = (l: string) => PluginResult.parse("p", JSON.stringify({ display: { line: l } })), a = "a".repeat(200);
    for (const l of [` ${a} MORE`, ` ${a}${" ".repeat(65_536)}MORE`,
      `${a}${"\u200b".repeat(200_000)}M`]) expect(await refusal(line(l))).toBe("display.line is longer than 200 characters");
    for (const l of [` ${a} `, `${" ".repeat(70_000)}${a}${"\u200b ".repeat(70_000)}`]) expect((await line(l)).display!.line).toBe(a);
  });
  const parse = (v: unknown): Promise<PluginResult.PluginResult> => PluginResult.parse("p", typeof v === "string" ? v : JSON.stringify(v));
  test("a result is read, or refused as a whole", async () => {
    expect(await parse("null")).toEqual({ emit: [], actions: null });
    expect(await parse({ state: { n: 1 }, display: { line: " a\n\u202e\x1b[1m b ", rows: ["x", { text: 5, tone: "ok" }] }, emit: [{ type: "plugin.p.x" }],
      actions: [{ id: "a", label: "Go", send: "do it" }, { id: "b", label: "Run" }] })).toEqual({
      state: '{"n":1}', display: { line: "a [1m b", badge: "", rows: [{ text: "x", tone: "normal" }, { text: "5", tone: "ok" }] },
        emit: ['{"type":"plugin.p.x"}'],
      actions: [{ id: "a", label: "Go", kind: "send", send: "do it" }, { id: "b", label: "Run", kind: "run" }] });
    expect(await parse({ state: null, display: null })).toEqual({ state: null, display: null, emit: [], actions: null });
    for (const [v, says] of [["{", "the result is not JSON"], [[1], "not array"], [{ html: 1 }, 'unknown result field "html"'],
      [{ state: "x".repeat(70_000) }, "state is larger than 64 KB"], [{ display: { line: "x".repeat(201) } }, "longer than 200"],
      [{ display: { rows: [{ text: "x", tone: "loud" }] } }, "a row's tone is one of"], [{ emit: [{ type: "turn.started" }] }, "must have type plugin.p.*"],
        [{ emit: Array(11).fill({}) }, "at most 10 events"],
      [{ actions: [{ id: "a", label: "x" }, { id: "a", label: "y" }] }, "its own id"], [{ actions: [{ id: "a", label: "\u200b" }] }, "needs a label"],
        [{ actions: [{ id: "a", label: "x", send: " " }] }, "a message of 1 to 4000"]] as const)
      expect(await refusal(parse(v))).toContain(says);
  });
});

describe("GatesTest", () => {
  const op = (api: string, kind: Operation["kind"] = "read", detail: Fields = {}): Operation => ({ api, kind, summary: api, detail });
  test("a custom agent's gate refuses what it doesn't list, before any question", async () => {
    const seen: string[] = [], next: PermissionGate = { decide: async o => { seen.push(o.api); return allow("yes"); } },
      g = toolsGate(next, "writer", new Set(["readFile", "tool:maven"]));
    expect((await g.decide(op("writeFile"))).reason).toBe("agent writer can't use api.writeFile (its tools: readFile, tool:maven)");
    expect([g.precheck!(op("grep"))!.allowed, g.precheck!(op("readFile"))]).toEqual([false, null]);
    const inner = toolsGate({ ...next, precheck: () => deny("plan mode") }, "writer", new Set(["readFile"]));
    expect(inner.precheck!(op("readFile"))!.reason, "what the gate inside refuses stays refused").toBe("plan mode");
    expect([(await g.decide(op("tool", "build", { tool: "maven" }))).allowed, (await g.decide(op("tool", "build", { tool: "npm" }))).allowed,
      seen]).toEqual([true, false, ["tool"]]);
  });
  test("a plugin's gate only narrows, and asks as the plugin with a question for yes or no", async () => {
    let plan = false, silenced = false, loading = false, taken = 0, over: string | null = null,
      asked: { op: Operation; as: string; unattended: boolean } | null = null;
    const budget: Budget = { take: () => { taken++; return over; }, silenced: () => silenced, loading: () => loading };
    const g = pluginGate({ decide: async o => { asked = { op: o, as: Caller.current(), unattended: Unattended.active() }; return allow("yes"); } }, "p",
      new Set(["writeFile", "stopAgent"]), () => plan, budget);
    const why = async (o: Operation): Promise<string> => (await g.decide(o)).reason, write = op("writeFile", "write", { path: "a" });
    expect(await why(op("stopAgent"))).toContain("messages to agents go only through the user");
    expect(await why(op("readFile"))).toBe("plugin p can't use api.readFile (its tools: stopAgent, writeFile)");
    expect(taken, "refusals count nothing").toBe(0);
    expect(await why(write)).toBe("yes");
    expect(asked!).toEqual({ op: { ...write, detail: { path: "a", yesNoOnly: true } }, as: "plugin-p", unattended: true });
    expect(write.detail, "the caller's detail stays").toEqual({ path: "a" });
    over = "too many calls";
    expect(await why(write)).toBe("too many calls");
    silenced = true;
    expect(await why(write)).toContain("3 of its questions were refused");
    plan = true;
    expect(await why(write)).toBe("plan mode: plugins make no api calls");
    loading = true;
    expect(await why(write)).toContain("while plugin.js loads");
  });
});
