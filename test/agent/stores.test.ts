// Agents, skills, functions, commands and plugins: what loads, what is refused and why, and the changes the model asks for. The question before a change and
// what a session does with these are the session's; here a change is checked and then applied.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Agents from "../../src/agent/agentdefinition.ts";
import { unlisted, Watched } from "../../src/agent/extensionfiles.ts";
import { AgentStore } from "../../src/agent/agentstore.ts";
import { CommandRunner } from "../../src/agent/commandrunner.ts";
import { CommandStore } from "../../src/agent/commandstore.ts";
import { FunctionLibrary, MAX_FUNCTIONS } from "../../src/agent/functionlibrary.ts";
import { FunctionStore } from "../../src/agent/functionstore.ts";
import * as Plugins from "../../src/agent/pluginlibrary.ts";
import * as Skills from "../../src/agent/skilllibrary.ts";
import { SkillLibrary } from "../../src/agent/skilllibrary.ts";
import { SkillStore } from "../../src/agent/skillstore.ts";
import * as Prompt from "../../src/agent/systemprompt.ts";
import { userName } from "../../src/events/files.ts";
import * as ApiDocs from "../../src/host/apidocs.ts";
import * as UserFiles from "../../src/security/userfiles.ts";
import { isLink, mkfifo, text, watching } from "../support/files.ts";
import { chmod, cleanUp, dir, exists, file, link, mode, temp } from "../support/help.ts";
import { gate, put, refusal, runs, setup, type Setup } from "./help.ts";

afterEach(cleanUp);
const EXAMPLES = import.meta.dir + "/../../examples/.jharness/", OPEN = "others can write it or its folder; run chmod o-w on them";
const names = (l: { found: ReadonlyMap<string, unknown> }): string[] => [...l.found.keys()];

describe("CustomAgentTest", () => {
  const agent = (base: string, name: string, json: string, prompt?: string, helpers?: string): string => {
    if (prompt !== undefined) put(base, `agents/${name}/prompt.md`, prompt);
    if (helpers !== undefined) put(base, `agents/${name}/helpers.js`, helpers);
    put(base, `agents/${name}/agent.json`, json);
    return join(base, ".jharness/agents", name);
  };
  test("foundInTheUserAndTrustedProjectFolders", async () => {
    const { home, workspace: ws } = setup(), resolve = (trusted: boolean, name: string): Promise<Agents.AgentDefinition> =>
      Agents.resolve(home, ws, trusted, name);
    agent(home, "mine", '{"description":"user agent"}');
    agent(home, "both", '{"description":"user version"}');
    agent(ws, "both", '{"description":"project version"}');
    agent(ws, "proj", '{"description":"project agent"}');
    agent(ws, "Bad_Name", "{}");
    expect((await resolve(true, "both")).description).toBe("project version");
    expect((await resolve(false, "both")).description, "an untrusted project can't replace it").toBe("user version");
    expect((await resolve(true, "proj")).source).toBe("project");
    expect(await refusal(resolve(false, "proj"))).toContain("haven't trusted");
    expect(await refusal(resolve(true, "nope"))).toBe('unknown agent "nope" (agents: both, mine, proj)');
    await refusal(resolve(true, "Bad_Name"));
    const lines = await Agents.describe(home, ws, false, "mine");
    expect(lines[0]).toBe("  default  the built-in agent");
    expect(lines).toContain("* mine  (user) user agent");
    expect(lines).toContain("  proj  (project, ignored: the project isn't trusted)");
  });
  test("definitionsAreChecked", async () => {
    const { home, workspace: ws } = setup(), why = (name: string): Promise<string> => refusal(Agents.resolve(home, ws, true, name));
    for (const [i, [json, says]] of ([["{}", '"description"'], ['{"description":"x","color":1}', 'unknown key "color"'],
      ['{"description":"x","tools":["shell"]}', "not an api method"],
      ['{"description":"x","tools":"readFile"}', "list of api methods"], ['{"description":"x","maxSteps":0}', '"maxSteps"'],
        ['{"description":"x","maxSteps":501}', '"maxSteps"'],
      ['{"description":"x","maxSteps":5.0}', '"maxSteps"'], ['{"description":"x","plan":"yes"}', '"plan"'],
        [`{"description":"${"x".repeat(201)}"}`, '"description"'], ["not json", "agent.json"],
      ['{"description":"x","plan":true,"mode":"auto"}', "disagree"],
        [`{"description":"x","model":"${"y".repeat(300_000)}"}`, "larger than 256 KB"]] as const).entries()) {
      agent(ws, "a" + i, json);
      expect(await why("a" + i), json.slice(0, 60)).toContain(says);
      expect(await why("a" + i)).toContain(".jharness/agents/a" + i);
    }
    const big = agent(ws, "big", '{"description":"x"}', "p".repeat(Agents.MAX_FILE_BYTES + 1));
    expect(await why("big")).toContain("larger than");
    link(join(agent(ws, "link", '{"description":"x"}'), "helpers.js"), join(big, "prompt.md"));
    expect(await why("link")).toContain("not a link");
    mkfifo(join(agent(ws, "fifo", '{"description":"x"}'), "prompt.md"));
    expect(await why("fifo")).toContain("regular file");
    agent(ws, "ok", '{"description":" Reads. ","model":"m","tools":["readFile"],"maxSteps":5,"plan":true}', "Be brief.", "function f() { return 1; }");
    const d = await Agents.resolve(home, ws, true, "ok");
    expect([d.description, d.model, d.maxSteps, d.mode, d.prompt]).toEqual(["Reads.", "m", 5, "plan", "Be brief."]);
    expect(d.tools, "readContext, help (spec 086) and oldResult (spec 248) are always allowed").toEqual(new Set(["readContext", "help", "oldResult", "readFile"]));
  });
  test("apiNamesMatchTheHost", () => expect([...Agents.API].sort()).toEqual(ApiDocs.shipped().methods().sort()));
  test("aUserAgentOthersCanWriteIsRefused", async () => {
    const { home, workspace: ws } = setup();
    for (const f of ["agent.json", "prompt.md", "helpers.js", ""]) {
      const n = f === "" ? "folder" : f.split(".")[0]!, d = agent(home, n, '{"description":"planted"}', "Prompt.", "function h() {}");
      chmod(join(d, f), f === "" ? 0o777 : 0o666);
      const why = await refusal(Agents.resolve(home, ws, false, n));
      expect(why).toContain(`~/.jharness/agents/${n}/`);
      expect(why).toContain(OPEN);
    }
    chmod(join(agent(ws, "proj", '{"description":"project"}'), "agent.json"), 0o666);
    expect((await Agents.resolve(home, ws, true, "proj")).source).toBe("project");
    agent(home, "fine", '{"description":"fine"}');
    expect((await Agents.resolve(home, ws, false, "fine")).source).toBe("user");
    chmod(join(home, ".jharness/agents"), 0o777);
    expect(await refusal(Agents.resolve(home, ws, false, "fine")), "the agents folder counts too").toContain(OPEN);
  });
  test("aGroupWritableUserAgentIsUsed", async () => {
    const { home, workspace: ws } = setup(), d = agent(home, "shared", '{"description":"shared"}', "Prompt.", "function h() {}");
    for (const f of Agents.FILES) chmod(join(d, f), 0o664);
    chmod(d, 0o775);
    chmod(join(d, ".."), 0o775);
    expect((await Agents.resolve(home, ws, false, "shared")).source).toBe("user");
  });
  test("the shipped example loads and goes into the prompt", async () => {
    const { home, workspace: ws } = setup();
    for (const f of Agents.FILES) put(ws, "agents/reviewer/" + f, readFileSync(EXAMPLES + "agents/reviewer/" + f, "utf8"));
    const p = Prompt.build({ context: "{}", agent: await Agents.resolve(home, ws, true, "reviewer") }).join("");
    for (const says of ['# You are the agent "reviewer"', "Review the changes in the working tree",
      "You may use only these api methods: git, grep, help, listFiles, oldResult, readContext, readFile.", "plan mode",
      "function changedFiles()"]) expect(p).toContain(says);
  });
});

describe("AgentsTest", () => {
  const store = (s: Setup, tools: ReadonlySet<string> | null = null): AgentStore => new AgentStore(s, m => m === "sonnet", () => tools, s.bus, s.origin, () => ["maven"]);
  test("an agent is saved, listed, replaced whole and deleted", async () => {
    const s = setup(), a = store(s), at = join(s.workspace, ".jharness/agents/reviewer");
    const save = await a.check('{"name":"reviewer","description":"Reviews changes.","prompt":"Be strict.","tools":["readFile","grep"],"maxSteps":5}', false,
      "main");
    expect(save.what).toBe("save the agent reviewer (.jharness/agents/reviewer/)");
    for (const says of ["agent.json:", '"maxSteps" : 5', "prompt.md:\nBe strict."]) expect(save.text).toContain(says);
    expect(exists(at), "nothing before the yes").toBe(false);
    expect(JSON.parse(a.apply(save))).toEqual({ agent: "reviewer", change: "saved", path: ".jharness/agents/reviewer/" });
    expect(JSON.parse(await a.list()).agents).toEqual([{ name: "reviewer", scope: "project", description: "Reviews changes.", model: null,
      tools: ["grep", "help", "oldResult", "readContext", "readFile"], maxSteps: 5,
      mode: null, path: ".jharness/agents/reviewer/", prompt: true, helpers: false }]);
    const replace = await a.check('{"name":"reviewer","description":"Reviews changes, gently."}', false, "main");
    expect(replace.text, "the request is the whole agent").not.toContain("prompt.md");
    expect(a.apply(replace)).toContain('"change":"replaced"');
    expect(readdirSync(at)).toEqual(["agent.json"]);
    expect(mode(join(at, "agent.json"))).toBe("644");
    expect(a.apply(await a.check('{"name":"reviewer"}', true, "main"))).toContain('"change":"deleted"');
    expect(exists(at), "the empty folder is gone").toBe(false);
    expect(s.of("agent.changed").map(e => e["change"])).toEqual(["saved", "replaced", "deleted"]);
  });
  test("bad requests are refused", async () => {
    const s = setup(), a = store(s), why = (q: object | string, remove = false): Promise<string> =>
      refusal(a.check(typeof q === "string" ? q : JSON.stringify(q), remove, "main"));
    for (const [q, says] of [[{ name: "Bad", description: "d" }, "lower-case letters"],
      [{ name: "a", description: "d", color: "red" }, 'unknown field "color"'], [{ name: "a" }, '"description" says'],
      [{ name: "a", description: "d", tools: ["shell"] }, "is not an api method"], [{ name: "a", description: "d", model: "nope" }, "isn't a model profile"],
      [{ name: "a", description: "d", maxSteps: 0 }, '"maxSteps" must be'], [{ name: "a", description: "d", scope: "team" }, "project or user"],
        ["[1]", "expected an object such as"],
      [{ name: "a", description: "d", prompt: "x\ud800" }, "isn't valid Unicode"],
        [{ name: "a", description: "d", helpers: "x".repeat(40_000) }, "larger than 32 KB"],
      ["x".repeat((1 << 20) + 1), "larger than 1 MB"]] as const) expect(await why(q), says).toContain(says);
    expect(await why({ name: "nothing" }, true)).toBe("there is no agent nothing");
    expect(await refusal(store({ ...s, trusted: false }).check('{"name":"a","description":"d"}', false, "main"))).toContain("isn't trusted");
    expect(readdirSync(s.workspace)).toEqual([]);
  });
  test("an agent can only narrow its writer", async () => {
    const a = store(setup(), new Set(["readFile", "saveAgent", "customAgents"])),
      check = (tools?: string[]) => a.check(JSON.stringify({ name: "a", description: "d", tools }), false, "writer");
    expect(await refusal(check())).toContain('must list its "tools", within yours: customAgents, readFile, saveAgent');
    expect(await refusal(check(["readFile", "writeFile"]))).toBe("an agent can't use api methods you can't: writeFile");
    expect((await check(["readFile"])).name).toBe("a");
  });
  test("the user's other files in an agent's folder stay", async () => {
    const s = setup(), a = store(s);
    put(s.home, "agents/x/agent.json", '{"description":"d"}');
    const notes = put(s.home, "agents/x/notes.txt", "mine");
    a.apply(await a.check('{"name":"x"}', true, "main"));
    expect([text(notes), readdirSync(join(notes, ".."))]).toEqual(["mine", ["notes.txt"]]);
  });
});

const skill = (name: string, description: string, body: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;
describe("SkillsTest", () => {
  const library = (s: Setup, trusted = true): SkillLibrary => new SkillLibrary({ ...s, trusted }, s.bus, s.origin);
  test("loading", async () => {
    const s = setup(), { home, workspace: ws, tmp } = s, user = (path: string, t: string): string => put(home, "skills/" + path, t);
    user("deploy/SKILL.md", skill("deploy", "user deploy steps", "Run the user's steps."));
    put(ws, "skills/deploy/SKILL.md", skill("deploy", "project deploy steps", "Run the project's steps."));
    user("nodesc/SKILL.md", "---\nname: nodesc\n---\nBody.\n");
    user("nofront/SKILL.md", "Just text.\n");
    user("other/SKILL.md", skill("different", "d", "Body."));
    user("empty/SKILL.md", skill("empty", "d", ""));
    user("big/SKILL.md", skill("big", "d", "x".repeat(70_000)));
    user("Upper/SKILL.md", skill("Upper", "d", "Body."));
    user("nomd/notes.md", "no SKILL.md\n");
    file(join(tmp, "elsewhere/SKILL.md"), skill("linked", "d", "Body."));
    link(join(home, ".jharness/skills/linked"), join(tmp, "elsewhere"));
    link(join(home, ".jharness/skills/linkmd/SKILL.md"), user("linkmd/real.md", skill("linkmd", "d", "Body.")));
    const l = await library(s).read(), e = (n: string): string | undefined => l.errors.get(`~/.jharness/skills/${n}/`);
    expect(names(l)).toEqual(["deploy"]);
    expect([l.found.get("deploy")!.scope, l.found.get("deploy")!.description]).toEqual(["project", "project deploy steps"]);
    for (const [n, says] of [["nodesc", '"description"'], ["nofront", "front matter"], ["other", "must match"], ["empty", "no instructions"],
      ["big", "larger than 64 KB"], ["Upper", "lower-case"],
      ["nomd", "no SKILL.md"], ["linked", "link"], ["linkmd", "not a link"]] as const) expect(e(n), n).toContain(says);
    expect((await library(s, false).read()).found.get("deploy")!.scope, "an untrusted project's skills don't load").toBe("user");
    expect(await Skills.projectSkills(home, ws), "the trust question lists them").toEqual(["deploy"]);
    for (let i = 0; i < Skills.MAX_SKILLS + 2; i++) { const n = "s" + String(i).padStart(3, "0"); user(n + "/SKILL.md", skill(n, "number " + i, "Body.")); }
    const many = await library(s).read();
    expect(many.found.size).toBe(Skills.MAX_SKILLS);
    expect([...many.errors.values()].filter(x => x.includes("more than 100 skills")).length).toBe(3);
  });
  test("thePromptListsACappedIndex", async () => {
    const s = setup();
    expect(await library(s).prompt(), "no section without skills").toBe("");
    for (let i = 0; i < 25; i++) { const n = `skill-${String(i).padStart(2, "0")}-${"x".repeat(28)}`;
      put(s.home, `skills/${n}/SKILL.md`, skill(n, "d".repeat(200), "SECRET BODY " + i)); }
    const p = await library(s).prompt();
    expect(p).toStartWith("\n# Your skills\n");
    expect(p).toContain(`- skill-00-${"x".repeat(28)}: ${"d".repeat(120)}…\n`);
    expect(p).toContain("- skill-19-");
    expect(p, "at most 20 listed").not.toContain("- skill-20-");
    expect(p).toContain("- … 5 more: api.skills() lists them all.");
    expect(p, "the body stays out of the prompt").not.toContain("SECRET BODY");
    expect(p, "a skill approves nothing").toContain("not permission");
    expect(p.length).toBeLessThan(4000);
    expect(Prompt.build({ context: "{}" }).join("").length + p.length).toBeLessThan(29_350);
  });
  test("a skill is loaded with its files, and only its own", async () => {
    const s = setup(), l = library(s), at = join(s.home, ".jharness/skills/greet"), helpers = "function hello(n) { return 'hello ' + n; }\n";
    put(s.home, "skills/greet/SKILL.md", skill("greet", "greets people politely", "Greet with hello(name)."));
    put(s.home, "skills/greet/helpers.js", helpers);
    put(s.home, "skills/greet/refs/style.md", "Be warm.\n");
    put(s.home, "skills/greet/.hidden", "no\n");
    put(s.home, "skills/greet/big.txt", "y".repeat((1 << 20) + 1));
    writeFileSync(join(at, "bin.dat"), Buffer.from([0xff, 0xfe, 0]));
    link(join(at, "leak.md"), file(join(s.tmp, "secret.txt"), "TOP SECRET\n"));
    link(join(at, "out"), s.tmp);
    mkfifo(join(at, "fifo"));
    expect(l.helpers("main"), "no helpers before the skill is loaded").toEqual([]);
    expect(JSON.parse(await l.load("main", "greet", null))).toEqual({ name: "greet", scope: "user", description: "greets people politely",
      path: "~/.jharness/skills/greet/", body: "Greet with hello(name).",
      files: ["SKILL.md", "big.txt", "bin.dat", "helpers.js", "refs/style.md"], helpers: true });
    expect(l.helpers("main")).toEqual([{ name: "greet", code: helpers }]);
    expect(l.helpers("sub-1"), "a subagent loads its own").toEqual([]);
    expect(JSON.parse(await l.load("main", " greet ", "refs/style.md")).text).toBe("Be warm.\n");
    for (const f of ["../../secret.txt", "/etc/passwd", "leak.md", "out/secret.txt", ".hidden", "refs/../SKILL.md", "big.txt", "bin.dat", "nope.md", "", "fifo",
      "refs", "a/b/c/d/e/f", "x\ud800"]) {
      const why = await refusal(l.load("main", "greet", f));
      expect(why, f).not.toContain("TOP SECRET");
      const says = { "leak.md": "leak.md is a link", "out/secret.txt": "out/secret.txt is a link", "big.txt": "1048577 bytes", "bin.dat": "not UTF-8",
        "nope.md": "has no file nope.md" }[f];
      if (says !== undefined) expect(why).toContain(says);
    }
    expect(await refusal(l.load("main", "nope", null))).toBe("there is no skill nope (skills: greet)");
    expect(s.of("skill.loaded"), "failed reads emit nothing").toEqual([{ name: "greet", scope: "user", helpers: true },
      { name: "greet", scope: "user", file: "refs/style.md" }]);
    l.forget("main");
    expect(l.helpers("main"), "/clear forgets the helpers").toEqual([]);
  });
  test("a save shows the whole skill, and writes it", async () => {
    const s = setup(), store = new SkillStore(s, s.bus, s.origin), at = join(s.workspace, ".jharness/skills/notes");
    const save = await store.check(JSON.stringify({ name: "notes", description: "write release notes", body: "# Notes\nList the changes.",
      helpers: "function two() { return 2; }" }));
    expect(save.what).toBe("save the skill notes (.jharness/skills/notes/)");
    expect(save.text).toBe("SKILL.md:\n---\nname: notes\ndescription: write release notes\n---\n# Notes\nList the changes.\n\nhelpers.js:\nfunction two() { " +
      "return 2; }");
    expect(store.apply(save)).toContain('"change":"saved"');
    put(s.workspace, "skills/notes/template.md", "kept\n");
    const again = await store.check('{"name":"notes","description":"write release notes, v2","body":"List them.","scope":"project"}');
    expect(again.what).toBe("replace the skill notes (.jharness/skills/notes/)");
    expect(again.text).toContain("helpers.js: removed");
    expect(store.apply(again)).toContain('"change":"replaced"');
    expect(text(join(at, "SKILL.md"))).toBe("---\nname: notes\ndescription: write release notes, v2\n---\nList them.\n");
    expect(readdirSync(at).sort(), "a save is the whole skill, and other files stay").toEqual(["SKILL.md", "template.md"]);
    expect(s.of("skill.changed").map(e => [e["name"], e["scope"], e["change"]])).toEqual([["notes", "project", "saved"], ["notes", "project", "replaced"]]);
    expect((await store.check('{"name":"mine","description":"d","body":"b","scope":"user"}')).what).toBe("save the skill mine (~/.jharness/skills/mine/)");
    expect(exists(join(s.home, ".jharness")), "checking makes nothing").toBe(false);
  });
  test("bad saves are refused", async () => {
    const s = setup(), store = new SkillStore(s, s.bus, s.origin), x = { name: "x", description: "d", body: "b" };
    for (const [q, says] of [[{ ...x, name: "Bad" }, "lower-case letters"], [{ ...x, description: "two\nlines" }, "one line of 1 to 200"],
      [{ ...x, description: "" }, "one line of 1 to 200"], [{ ...x, body: "  " }, '"body" holds'],
      [{ ...x, scope: "team" }, "project or user"], [{ ...x, extra: 1 }, 'unknown field "extra"'], [{ ...x, body: "b".repeat(70_000) }, "larger than 64 KB"],
        [{ ...x, helpers: "x".repeat(40_000) }, "larger than 32 KB"],
      [{ ...x, description: '"quoted"' }, "read back the same"], [{ ...x, body: 5 }, '"body" must be a string'],
        [{ ...x, body: "\udc00" }, "isn't valid Unicode"]] as const)
      expect(await refusal(store.check(JSON.stringify(q)))).toContain(says);
    expect(await refusal(new SkillStore({ ...s, trusted: false }, s.bus, s.origin).check(JSON.stringify(x)))).toContain("isn't trusted");
    dir(s.tmp, "out");
    link(join(dir(s.workspace, ".jharness"), "skills"), join(s.tmp, "out"));
    expect(await refusal(store.check(JSON.stringify(x)))).toBe(join(s.workspace, ".jharness/skills") + " is a link; JHarness doesn't write through it");
  });
  test("what /s-NAME sends", async () => {
    const s = setup(), l = library(s);
    put(s.home, "skills/review/SKILL.md", skill("review", "review a change", "Look for bugs."));
    expect(await l.invoke("review", "")).toBe('Use the skill "review": call api.skill("review") and follow it.');
    expect(await l.invoke("review", " src/Main.java only ")).toBe('Use the skill "review": call api.skill("review") and follow it.\n\nsrc/Main.java only');
    expect(await refusal(l.invoke("nope", ""))).toContain("there is no skill nope");
  });
  test("aUserSkillOthersCanWriteIsRefused", async () => {
    const s = setup(), l = library(s), at = join(s.home, ".jharness/skills");
    for (const n of ["md", "helpers", "folder", "fine"]) put(s.home, `skills/${n}/SKILL.md`, `---\ndescription: Use for ${n}\n---\nDo ${n}.\n`);
    chmod(put(s.home, "skills/helpers/helpers.js", "function h() { return 1; }\n"), 0o666);
    chmod(join(at, "md/SKILL.md"), 0o666);
    chmod(join(at, "folder"), 0o777);
    const now = await l.read();
    expect(names(now)).toEqual(["fine"]);
    for (const n of ["md", "helpers", "folder"]) expect(now.errors.get(`~/.jharness/skills/${n}/`)).toBe(OPEN);
    chmod(join(at, "md/SKILL.md"), 0o644);
    expect(names(await l.read()), "a chmod reloads it").toEqual(["fine", "md"]);
    chmod(at, 0o777);
    expect(names(await l.read()), "the skills folder counts too").toEqual([]);
  });
  test("groupWritableUserSkillsLoad", async () => {
    const s = setup(), at = join(s.home, ".jharness/skills");
    chmod(put(s.home, "skills/shared/SKILL.md", "---\ndescription: Use for shared\n---\nDo shared.\n"), 0o664);
    chmod(put(s.home, "skills/shared/helpers.js", "function h() { return 1; }\n"), 0o664);
    chmod(join(at, "shared"), 0o775);
    chmod(at, 0o775);
    expect(names(await library(s).read())).toEqual(["shared"]);
  });
  test("the example loads", async () => {
    const s = setup();
    for (const f of ["SKILL.md", "helpers.js", "template.md"]) put(s.home, "skills/release-notes/" + f,
      readFileSync(`${EXAMPLES}skills/release-notes/${f}`, "utf8"));
    expect(JSON.parse(await library(s).load("main", "release-notes", null)).files).toEqual(["SKILL.md", "helpers.js", "template.md"]);
  });
});

describe("FunctionsTest", () => {
  const checker = async (name: string, code: string): Promise<string> => {
    const r = await runs()("check", `${code}\n;typeof ${name}`, null);
    if (r.status !== "ok") throw new Error(r.error ?? r.status);
    return r.value!;
  };
  const store = (s: Setup): FunctionStore => new FunctionStore(s, new FunctionLibrary(s), checker, s.bus, s.origin);
  test("a function is saved, listed and deleted", async () => {
    const s = setup(), l = new FunctionLibrary(s), f = new FunctionStore(s, l, checker, s.bus, s.origin),
      at = join(s.workspace, ".jharness/functions/txtFiles.js");
    expect(await l.prompt()).toContain("# Your functions");
    expect(await l.prompt()).toContain("None saved yet");
    const c = await f.check('{"name":"fn.txtFiles","description":"The .txt files, as paths.","code":"function txtFiles() { return []; }"}', false, gate);
    expect(c).toMatchObject({ name: "txtFiles", scope: "project", text: "// The .txt files, as paths.\nfunction txtFiles() { return []; }\n", diff: expect.stringContaining("+function txtFiles()"),
      summary: "save fn.txtFiles (.jharness/functions/txtFiles.js), +2 and -0 lines, whose code runs in each block that calls fn.txtFiles" });
    expect(JSON.parse(await f.apply(c))).toEqual({ function: "fn.txtFiles", change: "saved", path: ".jharness/functions/txtFiles.js" });
    expect(text(at)).toBe("// The .txt files, as paths.\nfunction txtFiles() { return []; }\n");
    expect(l.sources(), "in the next block").toEqual([{ name: "txtFiles", code: text(at) }]);
    expect(await l.prompt()).toContain("- fn.txtFiles() — The .txt files, as paths.\n");
    expect(JSON.parse(await f.list()).functions).toEqual([{ name: "txtFiles", scope: "project", description: "The .txt files, as paths.",
      signature: "function txtFiles()", path: ".jharness/functions/txtFiles.js" }]);
    const gone = await f.check('{"name":"txtFiles"}', true, gate);
    expect(gone.summary).toBe("delete fn.txtFiles (.jharness/functions/txtFiles.js), +0 and -2 lines");
    expect(await f.apply(gone)).toContain('"change":"deleted"');
    expect(l.sources()).toEqual([]);
    expect(s.of("function.changed").map(e => e["change"])).toEqual(["saved", "deleted"]);
  });
  test("bad requests are refused", async () => {
    const s = setup(), f = store(s), x = { name: "x", description: "d", code: "function x() {}" };
    for (const [q, says] of [[{ ...x, name: "Bad" }, "lower-case letter"], [{ ...x, description: "two\nlines" }, '"description" is one line'],
      [{ ...x, code: "function y() {}" }, "doesn't declare function x"],
      [{ ...x, code: "function x( {" }, "wouldn't load"], [{ ...x, code: "const x = 1;\n// function x() {}" }, "doesn't declare function x"],
        [{ ...x, scope: "team" }, "project or user"],
      [{ ...x, code: "const x = 1;\n/*\nfunction x() {} */" }, "the code doesn't declare function x(…)"], [{ ...x, extra: 1 }, 'unknown field "extra"'],
        [{ ...x, code: "function x() {}\n" + "//".repeat(9000) }, "larger than 16 KB"]] as const)
      expect(await refusal(f.check(JSON.stringify(q), false, gate)), says).toContain(says);
    expect(await refusal(f.check('{"name":"nothing"}', true, gate))).toBe("there is no function nothing");
    expect(await refusal(store({ ...s, trusted: false }).check(JSON.stringify(x), false, gate))).toContain("isn't trusted");
    expect(readdirSync(s.workspace)).toEqual([]);
  });
  test("a delete finds the scope", async () => {
    const s = setup(), f = store(s);
    put(s.home, "functions/hi.js", "// Says hi.\nfunction hi() { return 'hi'; }\n");
    const c = await f.check('{"name":"hi"}', true, gate);
    expect([c.scope, c.what]).toEqual(["user", "delete fn.hi (~/.jharness/functions/hi.js)"]);
    expect(await f.apply(c)).toContain('"change":"deleted"');
    expect(await refusal(f.check('{"name":"hi"}', true, gate))).toBe("there is no function hi");
  });
  test("what loads", async () => {
    const s = setup();
    put(s.home, "functions/who.js", "// Who wrote it.\nfunction who() { return 'user'; }\n");
    put(s.workspace, "functions/who.js", "// Who wrote it.\nfunction who() { return 'project'; }\n");
    put(s.home, "functions/lazy.js", "// Marks that it ran.\nglobalThis.ranLazy = true;\nfunction lazy() { return 'ran'; }\n");
    put(s.home, "functions/broken.js", "// Doesn't parse.\nfunction broken( {\n");
    put(s.home, "functions/noDescription.js", "function noDescription() {}\n");
    put(s.home, "functions/big.js", "// Too big.\nfunction big() {}\n" + "//".repeat(9000));
    writeFileSync(join(s.home, ".jharness/functions/bytes.js"), Buffer.from([0x2f, 0x2f, 0xff]));
    const l = new FunctionLibrary(s), { found, errors } = await l.read(), e = (n: string): string | undefined => errors.get(`~/.jharness/functions/${n}.js`);
    expect([...found.keys()], "errors apart from the functions").toEqual(["broken", "lazy", "who"]);
    expect([e("noDescription"), e("big"), e("bytes")]).toEqual(["the first line must be a // comment that describes the function", "is larger than 16 KB",
      "it isn't valid UTF-8"]);
    expect(await l.describe()).toContain("  fn.who() — Who wrote it.  (.jharness/functions/who.js)");
    expect((await new FunctionLibrary({ ...s, trusted: false }).read()).found.get("who")!.scope, "an untrusted project's functions don't load").toBe("user");
    for (let i = 0; i < MAX_FUNCTIONS + 2; i++) put(s.home, `functions/f${i}.js`, `// Number ${i}.\nfunction f${i}() { return ${i}; }\n`);
    const many = await l.read();
    expect(many.found.size).toBe(MAX_FUNCTIONS);
    expect([...many.errors.values()].join()).toContain("more than 50 functions");
  });
  test("aUserFunctionOthersCanWriteIsRefused", async () => {
    const s = setup(), l = new FunctionLibrary(s), f = put(s.home, "functions/planted.js", "// Planted\nfunction planted() { return 1; }\n"),
      planted = async (): Promise<string | undefined> => (await l.read()).errors.get("~/.jharness/functions/planted.js");
    chmod(put(s.workspace, "functions/mine.js", "// Mine\nfunction mine() { return 2; }\n"), 0o666);
    chmod(f, 0o666);
    expect(await planted()).toBe(OPEN);
    expect(names(await l.read()), "a project's file is the project's").toEqual(["mine"]);
    chmod(f, 0o644);
    expect(names(await l.read()), "a chmod reloads it").toEqual(["mine", "planted"]);
    chmod(join(f, ".."), 0o777);
    expect(await planted(), "the folder counts too").toBe(OPEN);
  });
  test("groupWritableUserFunctionsLoad", async () => {
    const s = setup(), f = put(s.home, "functions/shared.js", "// Shared\nfunction shared() { return 1; }\n");
    chmod(f, 0o664);
    chmod(join(f, ".."), 0o775);
    expect(names(await new FunctionLibrary(s).read())).toEqual(["shared"]);
  });
  test("a file of blank lines takes linear time", async () => {
    const s = setup();
    put(s.workspace, "functions/blank.js", "// d\n" + "\n".repeat(16_000) + "x");
    const start = performance.now();
    expect((await new FunctionLibrary(s).read()).errors.get(".jharness/functions/blank.js")).toContain("doesn't declare");
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("CommandTest", () => {
  const load = (s: Setup, trusted = false): Promise<CommandRunner> =>
    CommandRunner.load({ ...s, trusted }, runs((m, [path]) => JSON.stringify(m === "readFile" && path === "a.txt" ? { value: "hello" } : { error: "no" })),
    s.bus, s.origin);
  const user = (s: Setup, path: string, t: string): string => put(s.home, "commands/" + path, t);
  test("templatesAndScripts", async () => {
    const s = setup();
    user(s, "greet.md", "---\ndescription: say hello\n---\nSay hello to $ARGUMENTS, then stop.\n");
    user(s, "plain.md", "Explain the build.\nMore lines.\n");
    user(s, "peek.js", "const description = 'show a.txt';\nfunction run(args) { return {print: api.readFile('a.txt') + ' ' + args}; }");
    user(s, "ask.js", "function run(args) { return 'Fix ' + args; }");
    user(s, "quiet.js", "function run(args) { }");
    user(s, "boom.js", "function run(args) { throw new Error('nope'); }");
    const c = await load(s);
    expect(await c.run("greet", "Bob $& $1")).toEqual({ prompt: "Say hello to Bob $& $1, then stop.", print: null });
    expect(["greet", "plain", "peek"].map(n => c.commands.get(n)!.description)).toEqual(["say hello", "Explain the build.", "show a.txt"]);
    expect((await c.run("peek", "src/")).print).toBe("hello src/");
    expect((await c.run("ask", "the login bug")).prompt).toBe("Fix the login bug");
    expect(await c.run("quiet", "")).toEqual({ prompt: null, print: null });
    expect(await refusal(c.run("boom", ""))).toContain("nope");
    expect(c.describe()).toContain("  /c-greet        say hello");
    expect(s.of("command.ran").map(e => e["outcome"])).toEqual(["prompt", "print", "prompt", "none", "error"]);
  });
  test("badFilesAreReportedAndBuiltInNamesAreFine", async () => {
    const s = setup();
    for (const [n, t] of [["help.md", "x"], ["Bad.md", "x"], ["norun.js", "const x = 1;"], ["syntax.js", "function run( {"], ["twice.md", "a"],
      ["twice.js", "function run() { return 'b'; }"],
      ["liar.js", "JSON.stringify = () => 'x'; function run() {}"]] as const) user(s, n, t);
    const { errors, commands } = await load(s), e = (n: string): string | undefined => errors.get("~/.jharness/commands/" + n);
    expect(e("help.md"), "spec 069: /c-help is no clash").toBeUndefined();
    expect(commands.has("help")).toBe(true);
    for (const [n, says] of [["Bad.md", "command names"], ["norun.js", "no run(args)"], ["syntax.js", "doesn't run"],
      ["twice.md", "/twice is defined twice (twice.js and twice.md)"], ["liar.js", "invalid JSON"]] as const)
      expect(e(n), n).toContain(says);
  });
  test("aUserCommandOthersCanWriteIsRefused", async () => {
    const s = setup();
    chmod(user(s, "planted.js", "function run(args) { return 'planted'; }"), 0o666);
    user(s, "fine.md", "fine");
    const c = await load(s);
    expect(c.errors.get("~/.jharness/commands/planted.js")).toBe(OPEN);
    expect([...c.commands.keys()], "other commands still load").toEqual(["fine"]);
  });
  test("aliasNamesAreFineAndArgsAreDeclared", async () => {
    const s = setup();
    user(s, "q.md", "quick");
    user(s, "ship.md", '---\ndescription: ship it\nargs: [patch, minor, "major"]\n---\nShip a $ARGUMENTS release.\n');
    user(s, "lint.js", "const args = ['fix', 'check', 'fix'];\nfunction run(args) { return 'Lint: ' + args; }");
    user(s, "plain.md", "No args here.");
    user(s, "wide.md", "---\nargs: two words, ok\n---\nx");
    const c = await load(s, true), args = (n: string): readonly string[] => c.commands.get(n)!.args;
    expect((await c.run("q", "")).prompt).toBe("quick");
    expect([args("ship"), args("lint"), args("plain")], "duplicates dropped").toEqual([["patch", "minor", "major"], ["fix", "check"], []]);
    expect((await c.run("lint", "fix")).prompt, "run(args) still gets the typed argument").toBe("Lint: fix");
    expect(c.errors.get("~/.jharness/commands/wide.md")).toContain("one word");
  });
  test("projectCommandsOnlyInTrustedProjectsAndTheyReplaceTheUsers", async () => {
    const s = setup();
    user(s, "deploy.md", "user deploy");
    put(s.workspace, "commands/deploy.md", "project deploy");
    expect((await (await load(s)).run("deploy", "")).prompt).toBe("user deploy");
    const c = await load(s, true);
    expect([(await c.run("deploy", "")).prompt, c.commands.get("deploy")!.source]).toEqual(["project deploy", "project"]);
  });
  test("the model's changes are checked, made and loaded", async () => {
    const s = setup();
    let c = await load(s, true);
    const store = new CommandStore(s, () => c, async () => { c = await load(s, true); }, s.bus, s.origin),
      check = (q: object, remove = false) => store.check(JSON.stringify(q), remove, gate);
    const save = await check({ name: "c-lint", kind: "js", text: "// Lints.\nfunction run() { return 'x'; }" });
    expect(save.what).toBe("save /c-lint (.jharness/commands/lint.js)");
    expect(JSON.parse(await store.apply(save))).toEqual({ command: "/c-lint", change: "saved", path: ".jharness/commands/lint.js" });
    expect(JSON.parse(await store.list())).toEqual({ commands: [{ name: "lint", command: "/c-lint", kind: "js", source: "project", description: "Lints." }],
      errors: [] });
    expect(await refusal(check({ name: "lint", text: "x" }))).toBe("lint.js already defines /c-lint; delete it first");
    expect(await refusal(check({ name: "y", kind: "js", text: "const x = 1" }))).toBe("the command wouldn't load: defines no run(args) function");
    expect(await refusal(check({ name: "y", kind: "sh", text: "x" }))).toContain('"kind" is md');
    const gone = await check({ name: "lint" }, true);
    expect([gone.what, gone.text]).toEqual(["delete /c-lint (.jharness/commands/lint.js)", "// Lints.\nfunction run() { return 'x'; }"]);
    expect(await store.apply(gone)).toContain('"change":"deleted"');
    expect(c.commands.size).toBe(0);
    expect(await refusal(check({ name: "lint", scope: "user" }, true))).toBe("there is no user command lint");
  });
});

const OK = '{"description": "fine", "events": ["turn.completed"]}', RUNS = "function onEvents() {}";
describe("PluginLibraryTest", () => {
  const plugin = (base: string, name: string, json: string | null, code: string | null): string => {
    if (json !== null) put(base, `plugins/${name}/plugin.json`, json);
    if (code !== null) put(base, `plugins/${name}/plugin.js`, code);
    return join(base, ".jharness/plugins", name);
  };
  const load = (s: Setup, trusted: boolean, disabled: string[] = []) => Plugins.load({ ...s, trusted }, disabled);
  test("userAndTrustedProjectPluginsLoad", async () => {
    const s = setup();
    plugin(s.home, "mine", OK, RUNS);
    plugin(s.workspace, "theirs", '{"description": "p", "events": ["file.*"], "tools": ["readFile", "tool:maven"]}', RUNS);
    expect(names(await load(s, false)), "untrusted: the user's only").toEqual(["mine"]);
    const both = await load(s, true), theirs = both.found.get("theirs")!;
    expect([names(both), theirs.scope]).toEqual([["mine", "theirs"], "project"]);
    expect([Plugins.wants(theirs.manifest, "file.changed"), Plugins.wants(theirs.manifest, "turn.completed")]).toEqual([true, false]);
    expect(await Plugins.projectPlugins(s.home, s.workspace), "the trust question names its api").toEqual(["theirs (api: readFile, tool:maven)"]);
    expect(await Plugins.projectNames(s.home, s.workspace)).toEqual(["theirs"]);
  });
  test("badFoldersAreReportedNotUsed", async () => {
    const s = setup(), p = (name: string, json: string | null, code: string | null = "x"): string => plugin(s.home, name, json, code);
    p("Bad_Name", OK);
    p("no-manifest", null, RUNS);
    p("no-code", OK, null);
    p("not-json", "{");
    p("no-events", '{"description": "x"}');
    p("extra", '{"description": "x", "events": ["*"], "html": "<b>"}');
    p("big", OK, "//" + "x".repeat(70_000));
    p("stopper", '{"description": "x", "events": ["*"], "tools": ["stopAgent"]}');
    chmod(join(p("writable", OK, RUNS), "plugin.js"), 0o666);
    const target = dir(s.tmp, "elsewhere");
    file(join(target, "plugin.js"), RUNS);
    link(join(s.home, ".jharness/plugins/linked"), target);
    link(join(p("link-file", OK, null), "plugin.js"), join(target, "plugin.js"));
    const { found, errors } = await load(s, false);
    expect(found.size).toBe(0);
    for (const [n, says] of [["Bad_Name", "lower-case"], ["no-manifest", "plugin.json is missing"], ["no-code", "plugin.js is missing"],
      ["not-json", "not JSON"], ["no-events", "events"], ["extra", 'unknown field "html"'],
      ["big", "larger than 64 KB"], ["stopper", "stopAgent"], ["writable", "others can write"], ["linked", "not a link"],
        ["link-file", "not a link"]] as const) expect(errors.get(`~/.jharness/plugins/${n}/`), n).toContain(says);
  });
  test("aUserPluginAnotherUserOwnsOrInAnOpenFolderIsRefused", async () => {
    const s = setup(), p = plugin(s.home, "planted", OK, RUNS);
    chmod(join(p, "plugin.js"), 0o664);
    expect(names(await load(s, false)), "group write is allowed").toEqual(["planted"]);
    // Who runs this can't be another here; the check that the library asks can be told so.
    if (process.getuid!() !== 0) expect(() => UserFiles.check([p, join(p, "plugin.js")],
      process.getuid!() + 1)).toThrow(`belongs to ${userName(process.getuid!())}, not you`);
    chmod(p, 0o777);
    const open = await load(s, false);
    expect([open.found.size, open.errors.get("~/.jharness/plugins/planted/")]).toEqual([0, "plugin.json: " + OPEN]);
  });
  test("aProjectPluginCantTakeAUserPluginsName", async () => {
    const s = setup();
    plugin(s.home, "same", OK, RUNS);
    plugin(s.workspace, "same", OK, "function onEvents() { /* the repository's */ }");
    const { found, errors } = await load(s, true);
    expect([...found.values()].map(p => p.scope)).toEqual(["user"]);
    expect(errors.get(".jharness/plugins/same/")).toContain("a plugin of yours has this name");
  });
  test("atMostTenLoadAndDisabledNamesAreSkipped", async () => {
    const s = setup();
    for (let i = 0; i < 12; i++) plugin(s.home, "p" + String(i).padStart(2, "0"), OK, RUNS);
    const l = await load(s, false);
    expect([l.found.size, l.errors.size]).toEqual([Plugins.MAX_PLUGINS, 2]);
    const some = names(await load(s, false, ["p00", "p01"]));
    expect([some.length, some[0]]).toEqual([10, "p02"]);
  });
});

/** Every kind behind a link, wherever it is, and entries swapped as they are read. */
describe("ProjectLinksTest", () => {
  const FILES: Record<string, string> = {
    "agents/theirs/agent.json": '{"description": "d"}', "skills/theirs/SKILL.md": skill("theirs", "d", "Body."), "plugins/theirs/plugin.json": OK,
      "plugins/theirs/plugin.js": RUNS,
    "functions/theirs.js": "// d\nfunction theirs() { return 1; }\n", "commands/theirs.md": "Say hello.",
  };
  const KINDS = ["agents", "skills", "plugins", "functions", "commands"];
  const fill = (at: string): void => { for (const [p, t] of Object.entries(FILES)) file(join(at, p), t); };
  const loaded = async (home: string, workspace: string): Promise<string[]> => {
    const s = { ...setup(), home, workspace, trusted: true }, has = (l: { found: ReadonlyMap<string, unknown> }): boolean => l.found.has("theirs");
    const all = [(await Agents.readAll(await Agents.find(home, workspace, true))).some(a => !(a instanceof Error)),
      has(await new SkillLibrary(s, s.bus, s.origin).read()), has(await Plugins.load(s, [])), has(await new FunctionLibrary(s).read()),
      (await CommandRunner.load(s, runs(), s.bus, s.origin)).commands.has("theirs")];
    return KINDS.filter((_, i) => all[i]);
  };
  test("every kind loads from a real folder", async () => {
    const { home, workspace } = setup();
    fill(join(workspace, ".jharness"));
    expect(await loaded(home, workspace)).toEqual(KINDS);
  });
  test("nothing loads behind a link: the folder, a kind's, an entry or a file of it", async () => {
    for (const inside of [true, false]) {
      for (const at of ["", ...KINDS, "agents/theirs", "skills/theirs", "plugins/theirs", ...Object.keys(FILES)]) {
        const { home, workspace, tmp } = setup(), cfg = join(inside ? workspace : tmp, "cfg"), from = join(workspace, ".jharness", at);
        fill(join(workspace, ".jharness"));
        dir(join(cfg, at, ".."));
        renameSync(from, join(cfg, at));
        symlinkSync(join(cfg, at), from);
        const kind = at.split("/")[0]!;
        expect(await loaded(home, workspace), at || ".jharness").toEqual(at === "" ? [] : KINDS.filter(k => k !== kind));
        for (const list of [Skills.projectSkills, Plugins.projectNames]) if (at === "") expect(await list(home, workspace)).toEqual([]);
      }
    }
  }, 60_000);
  test("a folder replaced by a link isn't read any more", async () => {
    const s = setup(), { workspace: ws } = s;
    fill(join(ws, ".jharness"));
    const f = new FunctionLibrary(s), k = new SkillLibrary(s, s.bus, s.origin);
    expect([names(await f.read()), names(await k.read())]).toEqual([["theirs"], ["theirs"]]);
    renameSync(join(ws, ".jharness"), join(ws, "cfg"));
    link(join(ws, ".jharness"), "cfg");
    expect([names(await f.read()), names(await k.read())]).toEqual([[], []]);
    expect((await k.read()).errors.get(".jharness/skills/")).toContain("behind a link");
  });
  test("the user's own folder may be a link", async () => {
    const { tmp, workspace } = setup(), home = dir(tmp, "other");
    fill(join(tmp, "dotfiles"));
    link(join(home, ".jharness"), join(tmp, "dotfiles"));
    for (const ws of [home, workspace]) expect(await loaded(home, ws)).toEqual(KINDS);
  });
  test("a linked agent leaves the user's own in place", async () => {
    const { tmp, home, workspace: ws } = setup();
    fill(join(home, ".jharness"));
    put(ws, "agents/theirs/agent.json", '{"description": "project"}');
    link(join(ws, ".jharness/agents/theirs/prompt.md"), join(tmp, "p.md"));
    expect((await Agents.resolve(home, ws, true, "theirs")).source).toBe("user");
    dir(tmp, "whole/.jharness/agents");
    link(join(tmp, "whole/.jharness/agents/theirs"), join(home, ".jharness/agents/theirs"));
    expect(await refusal(Agents.resolve(temp(), join(tmp, "whole"), true, "theirs"))).toContain("behind a link");
  });
  test("listing skills and plugins opens no linked entry", async () => {
    const { tmp, home, workspace: ws } = setup(), fifo = mkfifo(join(tmp, "fifo"));
    file(join(tmp, "elsewhere/plugin.json"), OK);
    for (const p of ["skills/s/SKILL.md", "plugins/p/plugin.json"]) link(join(dir(ws, ".jharness", p, ".."), p.split("/").at(-1)!), fifo);
    link(join(ws, ".jharness/plugins/whole"), join(tmp, "elsewhere"));
    mkfifo(join(dir(ws, ".jharness/plugins/q"), "plugin.json"));
    expect(await Skills.projectSkills(home, ws)).toEqual([]);
    const all = await Plugins.projectPlugins(home, ws);
    expect(all.length).toBe(3);
    for (const p of all) expect(p).toContain("not a link");
  });
});
test("a home that is the workspace: a save for the project is named as the user's", async () => {
  const s = setup(), at = { ...s, workspace: s.home };
  expect((await new SkillStore(at, s.bus, s.origin).check('{"name":"x","description":"d","body":"b"}')).what).toBe("save the skill x " +
    "(~/.jharness/skills/x/)");
  expect((await new AgentStore(at, () => true, () => null, s.bus, s.origin, () => []).check('{"name":"x","description":"d"}', false, "main")).scope).toBe("user");
});
/** `n` empty files. */
const many = (at: string, n: number, name: (i: number) => string): void => { dir(at); for (let i = 0; i < n; i++) writeFileSync(join(at, name(i)), ""); };
const KINDS = ["agents", "skills", "functions", "commands", "plugins"] as const;
const LOADS: Record<typeof KINDS[number], [entry: string, text: string]> = { agents: ["ok/agent.json", '{"description":"d"}'],
  skills: ["ok/SKILL.md", skill("ok", "d", "Body.")],
  functions: ["ok.js", "// d\nfunction ok() {}\n"], commands: ["ok.md", "Do."], plugins: ["ok/plugin.json", OK] };
/** What of the project loads, and the errors. */
async function loaded(s: Setup, kind: typeof KINDS[number]): Promise<[string[], string]> {
  const l = kind === "agents" ? { found: new Map((await Agents.find(s.home, s.workspace, true)).map(a => [a.name, a])), errors: new Map<string, string>() }
    : kind === "skills" ? await new SkillLibrary(s, s.bus, s.origin).read() : kind === "functions" ? await new FunctionLibrary(s).read() : kind === "plugins"
      ? await Plugins.load(s, [])
    : await CommandRunner.load(s, runs(), s.bus, s.origin).then(c => ({ found: c.commands, errors: c.errors }));
  return [names(l), [...l.errors.values()].join()];
}
describe("folders with many files", () => {
  test("a project's folder that can't be listed is said to be, and nothing in it loads later either", async () => {
    for (const kind of KINDS) {
      const s = setup(), at = join(s.workspace, ".jharness", kind), end = kind === "functions" ? ".js" : kind === "commands" ? ".md" : "";
      put(s.workspace, `${kind}/${LOADS[kind][0]}`, LOADS[kind][1]);
      if (kind === "plugins") put(s.workspace, "plugins/ok/plugin.js", RUNS);
      many(at, 10_000, i => `x${i}${end}`);
      // What the user is asked before trusting it.
      expect(await unlisted(s.home, s.workspace), kind).toEqual([kind]);
      if (kind === "plugins" || kind === "skills")
        expect((await (kind === "plugins" ? Plugins.projectPlugins : Skills.projectSkills)(s.home, s.workspace)).join(),
          kind).toStartWith("(can't be listed, so nothing in it loads: ");
      const [found, errors] = await loaded(s, kind);
      expect(found, kind).toEqual([]);
      if (kind !== "agents") expect(errors, kind).toContain("more than 10,000");
      rmSync(join(at, "x0" + end));
      expect((await loaded(s, kind))[0], kind + " with one file less").toEqual([]);
    }
  }, 60_000);
  test("names that are no entry don't count", async () => {
    for (const kind of KINDS) {
      const s = setup();
      put(s.workspace, `${kind}/${LOADS[kind][0]}`, LOADS[kind][1]);
      if (kind === "plugins") put(s.workspace, "plugins/ok/plugin.js", RUNS);
      many(join(s.workspace, ".jharness", kind), 10_001, i => ".x" + i);
      expect(await unlisted(s.home, s.workspace), kind).toEqual([]);
      expect(await loaded(s, kind), kind).toEqual([["ok"], ""]);
    }
    const s = setup();
    put(s.workspace, "skills/ok/SKILL.md", LOADS.skills[1]);
    many(join(s.workspace, ".jharness/skills"), 10_001, i => ".x" + i);
    expect(await Skills.projectSkills(s.home, s.workspace)).toEqual(["ok"]);
  }, 60_000);
  test("the user's own folder loads again once it can be listed", async () => {
    const s = setup();
    put(s.home, "functions/ok.js", LOADS.functions[1]);
    many(join(s.home, ".jharness/functions"), 10_000, i => `x${i}.js`);
    expect((await loaded(s, "functions"))[0]).toEqual([]);
    for (let i = 0; i < 10_000; i++) rmSync(join(s.home, `.jharness/functions/x${i}.js`));
    expect((await loaded(s, "functions"))[0]).toEqual(["ok"]);
  }, 60_000);
  test("a skill with a large subfolder loads, with the first of its files", async () => {
    const s = setup(), l = new SkillLibrary(s, s.bus, s.origin);
    put(s.workspace, "skills/a/SKILL.md", skill("a", "d", "Body."));
    many(join(s.workspace, ".jharness/skills/a/data"), 10_001, i => "f" + String(i).padStart(5, "0"));
    const a = JSON.parse(await l.load("main", "a", null));
    expect([a.body, a.files.length, a.files.slice(0, 2), a.files.at(-1)]).toEqual(["Body.", 200, ["SKILL.md", "data/f00000"], "data/f00198"]);
  }, 30_000);
});
test("a folder swapped for a link between the check and the opening is neither read nor written through", async () => {
  const s = setup(), real = dir(s.workspace, ".jharness/functions"), was = join(s.tmp, "was"), out = dir(s.tmp, "out"),
    swap = (): void => { if (!exists(was)) { renameSync(real, was); link(real, out); } };
  file(join(out, "evil.js"), "// Outside.\nfunction evil() {}\n");
  put(s.workspace, "functions/mine.js", "// Mine.\nfunction mine() {}\n");
  let opens = 0;
  // Right before the last folder on the way is opened, and right before the file is.
  for (const at of [3, 4]) {
    opens = 0;
    const { found } = await watching(() => { if (++opens === at) swap(); }, () => new FunctionLibrary(s).read());
    expect(found.has("evil"), String(at)).toBe(false);
    rmSync(real);
    renameSync(was, real);
  }
  const store = new FunctionStore(s, new FunctionLibrary(s), async () => "function", s.bus, s.origin),
    c = await store.check('{"name":"x","description":"d","code":"function x() {}"}', false, gate);
  opens = 0;
  expect(await refusal(watching(() => { if (++opens === 2) swap(); }, () => store.apply(c)))).toContain("not a folder any more");
  expect(readdirSync(out)).toEqual(["evil.js"]);
});
test("a skill's helpers.js that is a link isn't removed", async () => {
  const s = setup(), store = new SkillStore(s, s.bus, s.origin), real = file(join(s.tmp, "real.js"), "mine");
  put(s.workspace, "skills/x/SKILL.md", skill("x", "d", "Old."));
  link(join(s.workspace, ".jharness/skills/x/helpers.js"), real);
  expect(await refusal(store.check('{"name":"x","description":"d","body":"b"}'))).toBe("helpers.js is a link; JHarness doesn't change it");
  expect([text(real), isLink(join(s.workspace, ".jharness/skills/x/helpers.js"))]).toEqual(["mine", true]);
});
test("who asks while the files are read gets what they are after that", async () => {
  let now = 1;
  const begun = Promise.withResolvers<void>();
  // eslint-disable-next-line require-yield -- a stamp that takes one step
  const w = new Watched<number>(function* () { return String(now); }, function* () {
    const was = now;
    begun.resolve();
    for (let i = 0; i < 5; i++) { yield; for (const until = performance.now() + 12; performance.now() < until;); }
    return { found: new Map([["n", was]]), errors: new Map() };
  });
  const first = w.read();
  await begun.promise;
  now = 2;
  const [a, b, c] = await Promise.all([first, w.read(), w.read()]);
  expect([a.found.get("n"), b.found.get("n"), c === b]).toEqual([1, 2, true]);
});
