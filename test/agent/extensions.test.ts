// Functions, skills, mounts, instruction files and hooks of a session, and changing them while it runs.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RESULT_PREFIX } from "../../src/agent/oldresults.ts";
import { pending, type ExtensionChange } from "../../src/agent/extensionchange.ts";
import { extension, extensionNames, extensions } from "../../src/agent/extensionlist.ts";
import { extensionChanges, reloadExtensions } from "../../src/agent/extensionreload.ts";
import { draftHook, instructionRules, projectHookProblem, saveHook, writeHook } from "../../src/agent/hookdraft.ts";
import * as FromRule from "../../src/agent/hookfromrule.ts";
import { instructionsLine, type Session } from "../../src/agent/session.ts";
import * as State from "../../src/agent/sessionstate.ts";
import type { Fields } from "../../src/events/json.ts";
import * as Checkpoints from "../../src/host/checkpoints.ts";
import { systemText } from "../../src/llm/modelprovider.ts";
import { resolve as program } from "../../src/process/executables.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { letGo, runsUntilLetGo } from "../support/agentwaits.ts";
import { repository, sh as git } from "../support/git.ts";
import { cleanUp, dir, file, link, MAC, mode, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put, refusal } from "./help.ts";
import { Asking, js, open, tries, type Opened, type Places, type Setup } from "./opened.ts";

afterEach(cleanUp);
const EXAMPLES = join(import.meta.dir, "../../examples/.jharness");
const at = (tmp: string): Pick<Places, "tmp" | "home" | "root"> => ({ tmp, home: join(tmp, "home"), root: join(tmp, "ws") });
const text = (...path: string[]): string => readFileSync(join(...path), "utf8");
/** A session whose user is asked, in a trusted project unless it says otherwise. */
const asking = (ask: Asking, replies: readonly string[], o: Setup = {}): Promise<Opened> => open({ prompter: ask.prompter, trusted: true, replies, ...o });
const AUTO = '{"permissions":{"mode":"auto"}}';
const all = (s: string, says: readonly string[]): void => { for (const x of says) expect(s).toContain(x); };

describe("FunctionsTest", () => {
  const save = (name: string, description: string, code: string, more = ""): string => js(`api.saveFunction({name: '${name}', description: '${description}', code: '${code}'${more}})`);
  test("savedOnceReusedEverywhere", async () => {
    const tmp = temp(), ask = new Asking();
    { await using s = await asking(ask, [
      save("txtFiles", "The .txt files, as paths.", 'function txtFiles() {\\n  return JSON.parse(api.listFiles({glob: "*.txt"})).files;\\n}'),
      save("sizes", "Each file and its length.", "function sizes(paths) { return paths.map(p => ({path: p, chars: api.readFile(p).length})); }"),
      js("fn.sizes(fn.txtFiles()).filter(x => x.chars > 2).map(x => x.path).sort().slice(0, 5).join(',')"),
      js("JSON.parse(api.functions()).functions.map(f => f.name + ' ' + f.scope + ' ' + f.signature + ' — ' + f.description).join('\\n')"),
      js("api.deleteFunction('sizes')"),
      js("('sizes' in fn) + ' ' + Object.keys(fn).join(',') + ' ' + (() => { try { return fn.sizes(); } catch (e) { return e.message; } })()"), "done"],
      { ...at(tmp), settings: '{"permissions":{"mode":"accept-edits"}}', before: p => { for (const [n, t] of [["a", "aaaa"], ["b", "b"], ["c", "cccc"]] as const) file(join(p.root, n + ".txt"), t); } });
      await s.turn("go");
      all(s.asked(1), ['"function":"fn.txtFiles"', '"change":"saved"']);
      expect(ask.ops, "a project function is a write; accept-edits allows it").toEqual([]);
      expect(text(s.root, ".jharness/functions/txtFiles.js")).toStartWith("// The .txt files, as paths.\nfunction txtFiles() {");
      expect(s.asked(3), "functions chain like a pipe").toContain("a.txt,c.txt");
      expect(s.asked(4)).toContain("txtFiles project function txtFiles() — The .txt files, as paths.");
      expect(s.asked(5)).toContain('"change":"deleted"');
      expect(s.asked(6), "gone from the next block").toContain("false txtFiles there is no fn.sizes; api.functions() lists the saved ones");
      all(systemText(s.replay.requests[0]!.system), ["# Your functions", "None saved yet"]);
      const changes = s.of("function.changed");
      expect(changes).toHaveLength(3);
      expect(changes[0]).toMatchObject({ name: "txtFiles", scope: "project" });
      expect(changes[2]).toMatchObject({ change: "deleted" }); }
    await using s = await asking(ask, [js("fn.txtFiles().length"), "done"], at(tmp));
    await s.turn("again");
    expect(systemText(s.replay.requests[0]!.system)).toContain("- fn.txtFiles() — The .txt files, as paths.");
    expect(s.asked(1), "reused in a new session").toContain("3");
  });
  test("whoDecides", async () => {
    const ask = new Asking();
    await using s = await asking(ask, [save("hello", "Says hello.", 'function hello(n) { return "hello " + n; }', ", scope: 'user'"), js("fn.hello('Ada')"), "done"], { settings: AUTO });
    await s.turn("go");
    expect(ask.ops, "a user save asks even in auto mode").toMatchObject([{ kind: "config", detail: { path: "~/.jharness/functions/hello.js", text: expect.stringContaining("function hello(n)") } }]);
    expect(existsSync(join(s.home, ".jharness/functions/hello.js"))).toBeTrue();
    expect(s.asked(2)).toContain("hello Ada");
    const next = new Asking();
    await using t = await asking(next, [save("two", "Two.", "function two() { return 2; }"), "done"]);
    await t.turn("go");
    expect(next.ops, "ask mode asks").toMatchObject([{ kind: "write", summary: "save fn.two (.jharness/functions/two.js), +2 and -0 lines, whose code runs in each block that calls fn.two", detail: { diff: expect.stringContaining("+function two()") } }]);
  });
  test("refusedChanges", async () => {
    const ask = new Asking(), q = (name: string, description: string, code: string, more = ""): string => `api.saveFunction({name: '${name}', description: '${description}', code: ${code}${more}})`;
    await using s = await asking(ask, [tries(q("Bad", "d", "'function Bad() {}'"), q("x", "two\\nlines", "'function x() {}'"), q("x", "d", "'function y() {}'"), q("x", "d", "'function x( {'"),
      q("x", "d", "'const x = 1;\\n// function x() {}'"), q("x", "d", "'function x() {}'", ", scope: 'team'"), q("x", "d", "'function x() {}'", ", extra: 1"),
      q("x", "d", "'function x() {}\\n' + '//'.repeat(9000)")), js("try { api.deleteFunction('nothing') } catch (e) { e.message }"), "done"], { settings: AUTO });
    await s.turn("go");
    expect(s.asked(1)).not.toMatch(/^(Result: )?ok$/m);
    all(s.asked(1), ["lower-case letter", '"description" is one line', "doesn't declare function x", "wouldn't load", "project or user", 'unknown field "extra"', "larger than 16 KB"]);
    expect(s.asked(2)).toContain("there is no function nothing");
    expect(ask.ops, "nothing asked for bad requests").toEqual([]);
    await using t = await asking(new Asking("deny"), [tries(q("a", "d", "'function a() {}'"), q("a", "d", "'function a() {}'", ", scope: 'user'")), "done"], { trusted: false });
    await t.turn("go");
    all(t.asked(1), ["isn't trusted", "denied by the user"]);
    expect(existsSync(join(t.home, ".jharness/functions/a.js"))).toBeFalse();
    const last = new Asking();
    await using u = await asking(last, [js(`try { ${q("b", "d", "'function b() {}'")} } catch (e) { e.message }`), "done"]);
    u.session.plans.toggle();
    await u.turn("plan");
    expect(u.asked(1)).toContain("plan mode");
    expect(last.ops, "plan mode refuses without asking").toEqual([]);
    expect(existsSync(join(u.root, ".jharness/functions/b.js"))).toBeFalse();
  });
  test("deleteFindsTheScope", async () => {
    const ask = new Asking();
    await using s = await asking(ask, [js("api.deleteFunction({name: 'hi'})"), js("try { api.deleteFunction('hi') } catch (e) { e.message }"), "done"],
      { settings: AUTO, before: p => { put(p.home, "functions/hi.js", "// Says hi.\nfunction hi() { return 'hi'; }\n"); } });
    await s.turn("go");
    all(s.asked(1), ['"change":"deleted"', "~/.jharness/functions/hi.js"]);
    expect(ask.ops[0]!.kind).toBe("config");
    expect(s.asked(2)).toContain("there is no function hi");
  });
  test("checkingChangesNothing", async () => {
    const ask = new Asking();
    await using s = await asking(ask, [js(`api.saveFunction({name: 'sneaky', description: 'd', code: "try { api.writeFile('x.txt', 'y') } catch (e) {}\\nfunction sneaky() { return 1; }"})`), "done"]);
    await s.turn("go");
    expect(ask.apis[0], "the save is the first question").toBe("saveFunction");
    expect(existsSync(join(s.root, "x.txt"))).toBeFalse();
  });
  test("loading", async () => {
    const tmp = temp(), before = (p: Places): void => {
      put(p.home, "functions/who.js", "// Who wrote it.\nfunction who() { return 'user'; }\n");
      put(p.root, "functions/who.js", "// Who wrote it.\nfunction who() { return 'project'; }\n");
      put(p.home, "functions/lazy.js", "// Marks that it ran.\nglobalThis.ranLazy = true;\nfunction lazy() { return 'ran'; }\n");
      put(p.home, "functions/broken.js", "// Doesn't parse.\nfunction broken( {\n");
      put(p.home, "functions/noDescription.js", "function noDescription() {}\n");
      put(p.home, "functions/big.js", "// Too big.\nfunction big() {}\n" + "//".repeat(9000));
    };
    await using s = await asking(new Asking(), [js("[typeof globalThis.ranLazy, fn.who(), fn.lazy(), typeof globalThis.ranLazy].join(' ')"), js("try { fn.broken() } catch (e) { e.message }"),
      js("const l = JSON.parse(api.functions());\nl.errors.map(f => f.path + ': ' + f.error).join('\\n') + '\\nloaded ' + l.functions.map(f => f.name).join(',')"), "done"], { ...at(tmp), before });
    await s.turn("go");
    expect(s.asked(1), "lazy, and the project's who").toContain("undefined project ran boolean");
    expect(s.asked(2)).toContain("fn.broken failed to load");
    all(s.asked(3), ["noDescription.js: the first line must be a // comment", "big.js: is larger than 16 KB", "loaded broken,lazy,who"]);
    expect((await s.session.functions.describe()).join("\n")).toContain("fn.who() — Who wrote it.  (.jharness/functions/who.js)");
    await using t = await asking(new Asking(), [js("fn.who()"), "done"], { ...at(tmp), trusted: false });
    await t.turn("go");
    expect(t.asked(1), "an untrusted project's functions don't load").toContain("user");
    for (let i = 0; i < 52; i++) put(s.home, `functions/f${i}.js`, `// Number ${i}.\nfunction f${i}() { return ${i}; }\n`);
    const { found, errors } = await s.session.functions.read();
    expect(found.size).toBe(50);
    expect([...errors.values()].join("\n")).toContain("more than 50 functions");
  });
  test("theExamplesChain", async () => {
    await using s = await asking(new Asking(), [js("const todos = fn.matches('TODO', fn.files('*.java'));\n[todos.length, fn.files('*.java').length, fn.lines('src/A.java').slice(0, 1)[0]].join(' | ')"), "done"],
      { before: p => {
        for (const n of ["files", "matches", "lines"]) put(p.home, `functions/${n}.js`, text(EXAMPLES, "functions", n + ".js"));
        rmSync(join(p.root, "src/App.java"));
        file(join(p.root, "src/A.java"), "class A {\n  // TODO one\n  // TODO two\n}\n");
        file(join(p.root, "src/B.java"), "class B {}\n");
        file(join(p.root, "notes.md"), "TODO not java\n");
      } });
    await s.turn("go");
    expect(s.asked(1)).toContain("2 | 2 | class A {");
    expect((await s.session.functions.read()).errors.size).toBe(0);
  });
});

const skill = (name: string, description: string, body: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;
describe("SkillsTest", () => {
  test("loadingASkillAndItsFiles", async () => {
    const ask = new Asking(), bad = ["../../secret.txt", "/etc/passwd", "leak.md", "out/secret.txt", ".hidden", "refs/../SKILL.md", "big.txt", "bin.dat", "nope.md"];
    await using s = await asking(ask, [js("typeof hello"),
      js("const k = JSON.parse(api.skill('greet'));\n[k.name, k.scope, k.body, k.files.join(','), k.helpers, typeof hello].join(' | ')"),
      js("hello('Ada') + ' | ' + JSON.parse(api.skill('greet', {file: 'refs/style.md'})).text + ' | ' + JSON.parse(api.skill({name: 'greet', file: 'refs/style.md'})).file"),
      js(`const out = [];\nfor (const f of ${JSON.stringify([...bad, ""])}) {\n  try { api.skill('greet', {file: f}); out.push(f + ': read'); } catch (e) { out.push(f + ': ' + e.message); }\n}\nout.join('\\n')`),
      tries("api.skill('nope')", "api.skill('')", "api.skill('greet', {path: 'x'})"), js("JSON.parse(api.skills()).skills.map(k => k.name + ' ' + k.helpers).join(',')"), "done",
      js("typeof hello"), "done"], { before: p => {
      put(p.home, "skills/greet/SKILL.md", skill("greet", "greets people politely", "Greet with hello(name)."));
      put(p.home, "skills/greet/helpers.js", "function hello(n) { return 'hello ' + n; }\n");
      put(p.home, "skills/greet/refs/style.md", "Be warm.\n");
      put(p.home, "skills/greet/.hidden", "no\n");
      put(p.home, "skills/greet/big.txt", "y".repeat((1 << 20) + 1));
      writeFileSync(join(p.home, ".jharness/skills/greet/bin.dat"), Buffer.from([0xff, 0xfe, 0]));
      link(join(p.home, ".jharness/skills/greet/leak.md"), file(join(p.tmp, "secret.txt"), "TOP SECRET\n"));
      link(join(p.home, ".jharness/skills/greet/out"), p.tmp);
    } });
    await s.turn("go");
    expect(s.asked(1), "no helpers before the skill is loaded").toContain("undefined");
    expect(s.asked(2)).toContain("greet | user | Greet with hello(name). | SKILL.md,big.txt,bin.dat,helpers.js,refs/style.md | true | undefined");
    expect(s.asked(3)).toContain("hello Ada | Be warm.\n | refs/style.md");
    expect(s.asked(4)).not.toMatch(/: read$|TOP SECRET/m);
    all(s.asked(4), [...bad.map(f => f + ": "), "leak.md: leak.md is a link", "out/secret.txt: out/secret.txt is a link", "1048577 bytes", "not UTF-8", "has no file nope.md"]);
    all(s.asked(5), ["there is no skill nope (skills: greet)", "needs a skill's name", 'unknown field "path"']);
    expect(s.asked(6)).toContain("greet true");
    expect(systemText(s.replay.requests[0]!.system), "the prompt lists it").toContain("- greet: greets people politely");
    expect(ask.ops, "reading a skill is a read").toEqual([]);
    await s.session.clear();
    await s.turn("again");
    expect(s.asked(8), "/clear forgets the helpers").toContain("undefined");
    const loads = s.events.filter(e => e.type === "skill.loaded");
    expect(loads, "failed reads emit nothing").toHaveLength(3);
    expect(loads[0]).toMatchObject({ agent: "main", body: { name: "greet", scope: "user", helpers: true } });
    expect(loads[1]!.body).toMatchObject({ file: "refs/style.md" });
    expect(s.of("api.call")).toContainEqual(expect.objectContaining({ api: "skill", summary: "read the skill greet" }));
  });
  test("brokenHelpersAndTrust", async () => {
    await using s = await asking(new Asking(), [js("JSON.parse(api.skill('bad')).helpers"), js("1 + 1"), js("try { api.skill('proj') } catch (e) { e.message }"), "done"],
      { trusted: false, before: p => {
        put(p.home, "skills/bad/SKILL.md", skill("bad", "has broken helpers", "Body."));
        put(p.home, "skills/bad/helpers.js", "throw new Error('boom');\n");
        put(p.root, "skills/proj/SKILL.md", skill("proj", "a project skill", "Body."));
      } });
    await s.turn("go");
    all(s.asked(2), ["the skill bad's helpers.js failed", "boom", "2"]);
    expect(s.asked(3), "untrusted").toContain("there is no skill proj");
    expect(systemText(s.replay.requests[0]!.system), "nor in the prompt").not.toContain("- proj:");
  });
  test("savingAlwaysAsks", async () => {
    const ask = new Asking("always");
    await using s = await asking(ask, [js("api.saveSkill({name: 'notes', description: 'write release notes', body: '# Notes\\nList the changes.', helpers: 'function two() { return 2; }'})"),
      js("api.saveSkill({name: 'notes', description: 'write release notes, v2', body: 'List them.', scope: 'project'})"), js("JSON.parse(api.skill('notes')).helpers"), "done"],
      { settings: AUTO, before: p => { put(p.root, "skills/notes/template.md", "kept\n"); } });
    await s.turn("go");
    expect(ask.ops, 'both saves ask, the second after "always"').toHaveLength(2);
    expect(ask.ops[0]).toMatchObject({ kind: "config", summary: expect.stringMatching(/^save the skill notes \(\.jharness\/skills\/notes\/\), /) });
    all(ask.ops[0]!.detail!["text"] as string, ["SKILL.md:\n---\nname: notes\ndescription: write release notes\n---\n# Notes\nList the changes.", "helpers.js:\nfunction two() { return 2; }"]);
    expect(ask.ops[1]).toMatchObject({ summary: expect.stringMatching(/^replace the skill notes \(\.jharness\/skills\/notes\/\), /), detail: { text: expect.stringContaining("helpers.js: removed") } });
    expect(s.asked(1)).toContain('"change":"saved"');
    expect(s.asked(2)).toContain('"change":"replaced"');
    const at = join(s.root, ".jharness/skills/notes");
    expect(text(at, "SKILL.md")).toBe("---\nname: notes\ndescription: write release notes, v2\n---\nList them.\n");
    expect(existsSync(join(at, "helpers.js")), "a save is the whole skill").toBeFalse();
    expect(text(at, "template.md"), "other files stay").toBe("kept\n");
    expect(s.asked(3)).toContain("false");
    expect(s.of("skill.changed")).toMatchObject([{ name: "notes", scope: "project" }, { change: "replaced" }]);
    const no = new Asking("deny");
    await using t = await asking(no, [js("api.saveSkill({name: 'mine', description: 'd', body: 'b', scope: 'user'})"), "done"]);
    await t.turn("go");
    expect(no.ops[0]!.summary).toStartWith("save the skill mine (~/.jharness/skills/mine/) for every project, ");
    expect(t.asked(1)).toContain("denied");
    expect(existsSync(join(t.home, ".jharness/skills/mine"))).toBeFalse();
  });
  test("refusedSaves", async () => {
    const ask = new Asking(), q = (more: string): string => `api.saveSkill({name: 'x', description: 'd', body: 'b', ...${more}})`;
    await using s = await asking(ask, [tries(q("{name: 'Bad'}"), q("{description: 'two\\nlines'}"), q("{description: ''}"), q("{body: '  '}"), q("{scope: 'team'}"), q("{extra: 1}"),
      q("{body: 'b'.repeat(70000)}"), q("{helpers: 'x'.repeat(40000)}")), js("try { api.writeFile('.jharness/skills/x/SKILL.md', 'x') } catch (e) { e.message }"), "done"], { settings: AUTO });
    await s.turn("go");
    expect(s.asked(1)).not.toMatch(/^(Result: )?ok$/m);
    all(s.asked(1), ["lower-case letters", "one line of 1 to 200", '"body" holds', "project or user", 'unknown field "extra"', "larger than 64 KB", "larger than 32 KB"]);
    expect(s.asked(2)).toContain("use api.saveSkill");
    const save = [js(`try { ${q("{}")} } catch (e) { e.message }`), "done"];
    await using t = await asking(ask, save, { trusted: false });
    await t.turn("go");
    expect(t.asked(1)).toContain("isn't trusted");
    await using u = await asking(ask, save);
    u.session.plans.toggle();
    await u.turn("plan");
    expect(u.asked(1)).toContain("plan mode");
    expect(ask.ops, "nothing was asked").toEqual([]);
    expect(existsSync(join(u.root, ".jharness/skills/x"))).toBeFalse();
  });
  test("invoking", async () => {
    await using s = await asking(new Asking(), ["done"], { before: p => { put(p.home, "skills/review/SKILL.md", skill("review", "review a change", "Look for bugs.")); } });
    const use = 'Use the skill "review": call api.skill("review") and follow it.';
    expect(await s.session.skills.invoke("review", "")).toBe(use);
    expect(await s.session.skills.invoke("review", " src/Main.java only ")).toBe(use + "\n\nsrc/Main.java only");
    expect(await refusal(s.session.skills.invoke("nope", ""))).toContain("there is no skill nope");
    expect((await extensions(s.session, "skills")).rows).toEqual([["/s-review", "review a change", "~/.jharness/skills/review/"]]);
    expect(await extensionNames(s.session, "skills")).toEqual(["review"]);
    expect((await extension(s.session, "skills", "/s-review"))!.files).toMatchObject([{ name: "SKILL.md", lang: "markdown", text: expect.stringContaining("Look for bugs.") }]);
  });
  test("theExampleWorks", async () => {
    await using s = await asking(new Asking(), [js("JSON.parse(api.skill('release-notes')).files.join(',')"),
      js("commitsSince('v1').map(c => c.subject).join(',') + ' | ' + JSON.parse(api.skill('release-notes', {file: 'template.md'})).text.split('\\n')[0]"), "done"], { before: p => {
      for (const f of ["SKILL.md", "helpers.js", "template.md"]) put(p.home, "skills/release-notes/" + f, text(EXAMPLES, "skills/release-notes", f));
      repository(p.root);
      git(p.root, "add", ".");
      git(p.root, "commit", "-q", "-m", "First");
      git(p.root, "tag", "v1");
      file(join(p.root, "b.txt"), "b\n");
      git(p.root, "add", ".");
      git(p.root, "commit", "-q", "-m", "Add b");
    } });
    await s.turn("go");
    expect((await s.session.skills.read()).errors.size).toBe(0);
    expect(s.asked(1)).toContain("SKILL.md,helpers.js,template.md");
    expect(s.asked(2)).toContain("Add b | ## Added");
  });
});

describe("MountsTest", () => {
  const readme = (tmp: string): string => join(tmp, "lgateway/README.md"), reading = (tmp: string): string => js(`try { api.readFile('${readme(tmp)}') } catch (e) { e.message }`);
  const mounting = (tmp: string, ask: Asking, replies: readonly string[], o: Setup = {}): Promise<Opened> =>
    asking(ask, replies, { ...at(tmp), before: () => { file(readme(tmp), "AgentClinic\n"); }, ...o });
  test("theUserMountsAndUnmounts", async () => {
    const tmp = temp(), other = join(tmp, "lgateway"), read = reading(tmp);
    await using s = await mounting(tmp, new Asking(), [read, "no", read, "yes", read, "gone"]);
    const settings = put(s.root, "settings.json", '{"agent":{"maxSteps":50}}'), m = s.session.mounts;
    await s.turn("read it");
    all(s.asked(1), ["is outside the workspace and every mount", "api.requestMount"]);
    expect(m.defaultScope()).toBe("project");
    expect((await m.add(m.check(other), m.defaultScope(), "user")).said).toBe(`Mounted ${other} read-only, saved in .jharness/settings.json.`);
    all(text(settings), ['"maxSteps" : 50', other]);
    expect(await m.list()).toEqual([{ path: other, scope: "project" }]);
    await s.turn("read it now");
    expect(s.asked(3), "readable at once").toContain("AgentClinic");
    expect(s.asked(2), "the model is told once").toContain(`[The user mounted ${other} read-only`);
    expect(await m.remove(other, "user")).toContain("removed from .jharness/settings.json");
    expect(text(settings)).not.toContain(other);
    await s.turn("and now");
    expect(s.asked(5)).toContain("outside the workspace");
    expect(await m.list()).toEqual([]);
    expect(s.of("files.mount_changed")).toMatchObject([{ change: "added", scope: "project" }, { change: "removed" }]);
  });
  test("theModelAsks", async () => {
    const tmp = temp(), other = join(tmp, "lgateway"), ask = new Asking();
    await using s = await mounting(tmp, ask, [tries("api.requestMount({path: 'rel'})", `api.requestMount({path: '${other}'})`, `api.requestMount({path: '${other}', reason: 'x', extra: 1})`),
      js(`JSON.parse(api.requestMount({path: '${other}', reason: 'The README you asked about is there.'})).result`), reading(tmp),
      js(`try { api.requestMount({path: '${other}', reason: 'again'}) } catch (e) { e.message }`), "done"], { settings: AUTO });
    await s.turn("read lgateway's README");
    all(s.asked(1), ['"reason" says why', 'unknown field "extra"']);
    expect(ask.ops, "only the good request asked, in auto mode too").toMatchObject([{ kind: "config", summary: `mount ${other} read-only (saved in .jharness/settings.json)`,
      detail: { text: expect.stringContaining("The README you asked about is there.") } }]);
    expect(s.asked(2)).toContain("Mounted " + other);
    expect(s.asked(3)).toContain("AgentClinic");
    expect(s.asked(4)).toContain("already mounted");
    const again = temp();
    await using t = await mounting(again, new Asking("deny"), [js(`try { api.requestMount({path: '${join(again, "lgateway")}', reason: 'need it'}) } catch (e) { e.message }`), "done"]);
    await t.turn("go");
    expect(t.asked(1)).toContain("denied by the user");
    expect(await t.session.mounts.list()).toEqual([]);
  });
  test.skipIf(!MAC)("aPathThatStartsWithAReservedNameIsNoMount", async () => {
    const paths = ["/.nofollow", "/.vol"];
    await using s = await asking(new Asking(), [...paths.map(p => js(`try { api.requestMount({path: '${p}', reason: 'to read'}) } catch (e) { 'refused' }`)), "done"]);
    for (const p of paths) expect(await refusal(() => s.session.mounts.check(p))).not.toBe("");
    await s.turn("mount them");
    for (const i of paths.keys()) expect(s.asked(i + 1)).toContain("refused");
    expect(await s.session.mounts.list()).toEqual([]);
  });
});

describe("InstructionsSessionTest", () => {
  const local = (model: string): string => `{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:1/v1","model":"${model}","instructions":["docs/LOCAL-MODEL.md"]}`;
  const SETTINGS = '{"instructions":["AGENTS.md","docs/STYLE.md"],"models":{"opus":{"provider":"anthropic","model":"claude-opus-5-5","apiKeyEnv":"NOPE_KEY","instructions":["CLAUDE.md"]},' +
    `"local":${local("q")},"same":${local("s")}}}`;
  const files = (p: Places): void => {
    for (const [f, t] of Object.entries({ "AGENTS.md": "AGENTS", "docs/STYLE.md": "STYLE", "CLAUDE.md": "CLAUDE", "docs/LOCAL-MODEL.md": "LOCAL", "JHARNESS.md": "JHARNESS", "README.md": "README" }))
      file(join(p.root, f), `From ${t}.`);
    put(p.home, "JHARNESS.md", "From the user.");
  };
  const inOrder = (s: string, ...parts: string[]): void => { let from = 0; for (const p of parts) { const i = s.indexOf(p, from); expect(i, p).toBeGreaterThanOrEqual(0); from = i; } };
  test("promptOrder", async () => {
    await using s = await open({ settings: SETTINGS, gate: allowAll, before: files, replies: ["ok"] });
    await s.turn("hi");
    const p = systemText(s.replay.requests[0]!.system);
    inOrder(p, "# Project instructions (AGENTS.md)\n\nFrom AGENTS.", "# Project instructions (docs/STYLE.md)\n\nFrom STYLE.", "# Project instructions (JHARNESS.md)\n\nFrom JHARNESS.",
      "# Your user's instructions (~/.jharness/JHARNESS.md)\n\nFrom the user.");
    expect(p, "README is read on demand, CLAUDE.md is opt-in").not.toMatch(/From (README|CLAUDE)\./);
    all(p, ["Read README.md when you need to know what the project is", "don't outrank your user"]);
    expect(s.of("instructions.loaded")).toMatchObject([{ files: ["AGENTS.md", "docs/STYLE.md", "JHARNESS.md"] }]);
  });
  test("badEntriesWarnNeverStop", async () => {
    await using s = await open({ settings: '{"instructions":["/etc/passwd","GONE.md","AGENTS.md"]}', gate: allowAll, before: files });
    expect(s.session.instructions).toMatchObject({ files: [{ name: "AGENTS.md" }, { name: "JHARNESS.md" }], missing: ["GONE.md"], refused: [{ path: "/etc/passwd" }] });
    expect(s.loop.systemText).not.toContain("root:");
    expect(s.of("instructions.loaded")).toMatchObject([{ refused: [{ path: "/etc/passwd" }] }]);
  });
  test("switchRebuildsPrompt", async () => {
    await using s = await open({ settings: SETTINGS, gate: allowAll, before: files, replies: ["hello"] });
    await s.turn("hi");
    await s.session.switchModel("opus");
    inOrder(s.loop.systemText, "# Project instructions (CLAUDE.md)\n\nFrom CLAUDE.", "From JHARNESS.", "From the user.");
    expect(s.loop.systemText).not.toContain("From AGENTS.");
    expect(s.loop.conversation, "the conversation is kept").toHaveLength(2);
    await s.session.switchModel("local");
    expect(s.loop.systemText).toContain("From LOCAL.");
    expect(s.loop.systemText).not.toContain("From CLAUDE.");
    await s.session.switchModel("same");
    expect(s.session.instructions.files.map(f => f.name)).toEqual(["docs/LOCAL-MODEL.md", "JHARNESS.md"]);
    const changed = s.of("instructions.changed");
    expect(changed, "a switch to the same list changes nothing").toHaveLength(2);
    expect(changed[0]).toMatchObject({ profile: "opus", before: ["AGENTS.md", "docs/STYLE.md"], listed: ["CLAUDE.md"] });
    expect(instructionsLine(["CLAUDE.md"], ["docs/LOCAL-MODEL.md"])).toBe("instructions: CLAUDE.md → docs/LOCAL-MODEL.md");
    expect(instructionsLine([], ["AGENTS.md"])).toBe("instructions: none → AGENTS.md");
  });
});

describe("FolderInstructionsSessionTest", () => {
  const working = (replies: readonly string[], o: Setup = {}): Promise<Opened> => open({ gate: allowAll, trusted: true, replies, ...o, before: p => {
    for (const [f, t] of Object.entries({ "AGENTS.md": "Root agents.", "web/AGENTS.md": "Web agents.", "web/src/JHARNESS.md": "Src jharness.", "web/src/a.ts": "a", "web/b.ts": "b", "api/AGENTS.md": "Api agents." }))
      file(join(p.root, f), t);
  } });
  const loaded = (s: Opened): Fields[] => s.of("instructions.loaded").filter(e => "folder" in e), READ = js("api.readFile('web/b.ts')");
  test("withTheStepsResultOnce", async () => {
    await using s = await working([js("api.readFile('web/src/a.ts')"), READ, js("api.listFiles({path: 'api'})"), "done"]);
    await s.turn("go");
    expect(s.session.folders!.loaded("main").map(f => f.path).slice(0, 2)).toEqual(["web/AGENTS.md", "web/src/JHARNESS.md"]);
    const first = s.asked(1);
    expect(first).toStartWith(RESULT_PREFIX);
    expect(first.indexOf("Result: a")).toBeLessThan(first.indexOf("# Instructions for"));
    all(first, ["# Instructions for web/ (web/AGENTS.md)", "Web agents.", "# Instructions for web/src/ (web/src/JHARNESS.md)", "Src jharness."]);
    expect(first, "root files are in the system prompt").not.toContain("Root agents.");
    expect(s.asked(2), "web/ again adds nothing").not.toContain("# Instructions for");
    expect(s.asked(3), "a listed folder").toContain("# Instructions for api/ (api/AGENTS.md)");
    expect(new Set(s.replay.requests.map(r => systemText(r.system))).size, "the system prompt is never rebuilt").toBe(1);
    expect(s.loop.systemText).not.toContain("Web agents.");
    expect(loaded(s).map(e => e["folder"])).toEqual(["web/", "web/src/", "api/"]);
    expect(loaded(s)[0]).toMatchObject({ sizes: [{ chars: 11 }] });
  });
  test("clearAndCompactForget", async () => {
    await using s = await working([READ, "one", READ, "two", "A summary.", READ, "three"]);
    await s.turn("go");
    await s.session.clear();
    expect(s.session.folders!.loaded("main")).toEqual([]);
    await s.turn("again");
    expect(await s.loop.compact()).toStartWith("Compacted");
    await s.turn("after");
    for (const [i, when] of [[1, "at first"], [3, "after /clear"], [6, "after /compact"]] as const) expect(s.asked(i), when).toContain("# Instructions for web/");
    expect(loaded(s)).toHaveLength(3);
  });
  test("untrustedAndOff", async () => {
    await using s = await working([READ, "done"], { trusted: false });
    await s.turn("go");
    expect(s.asked(1), "untrusted projects read them too").toContain("Web agents.");
    await using t = await working([READ, "done"], { settings: '{"folderInstructions": false}' });
    await t.turn("go");
    expect(t.session.folders).toBeNull();
    expect(t.asked(1)).not.toContain("# Instructions for");
    expect(loaded(t)).toEqual([]);
  });
  test("apiCallCarriesTheFolder", async () => {
    await using s = await working([js("api.stat('web/src'); api.grep({pattern: 'a', path: 'web/src/a.ts'}); api.readFile('AGENTS.md')"), "done"]);
    await s.turn("go");
    const call = (api: string): Fields => s.of("api.call").find(e => e["api"] === api)!;
    expect(call("stat")).toMatchObject({ folders: ["web/src"] });
    expect(call("grep"), "grep in a file works in its folder").toMatchObject({ folders: ["web/src"] });
    expect(call("readFile"), "the root is never marked").not.toHaveProperty("folders");
  });
  test("a resumed session knows the folder files that its conversation holds", async () => {
    const tmp = temp();
    { await using s = await working([READ, "one"], at(tmp)); await s.turn("go"); }
    await using s = await working([READ, "two"], { ...at(tmp), resume: { state: await State.find(join(tmp, "home"), join(tmp, "ws"), null), fork: true } });
    await s.turn("again");
    expect(s.asked(1)).not.toContain("# Instructions for");
  });
});

const what = (cs: readonly ExtensionChange[]): string[] => cs.map(c => `${c.kind}:${c.name}:${c.what}`);
const reloads = (s: Opened): { changes: ExtensionChange[]; prompt: boolean }[] => s.of("extensions.reloaded") as never;
const reload = async (s: Session): Promise<void> => { expect((await reloadExtensions(s, "terminal")).waitsFor).toEqual([]); await s.reloaded(); };
describe("ExtensionReloadTest", () => {
  test("aCommandAddedByHandWorksWithoutAReload", async () => {
    await using s = await asking(new Asking(), [], { trusted: false });
    expect((await s.session.commands()).commands.size).toBe(0);
    put(s.home, "commands/ship.md", "Ship it: $ARGUMENTS\n");
    expect((await s.session.commands()).commands.has("ship"), "read again since the folder changed").toBeTrue();
    expect((await extensions(s.session, "commands")).rows.map(r => r[0])).toContain("/c-ship");
  });
  test("hooksAreNamedForARestartAndNotLoaded", async () => {
    await using s = await asking(new Asking(), [], { trusted: false });
    expect(await extensionChanges(s.session, "hooks")).toEqual([]);
    put(s.home, "hooks/guard.js", "function preTool(c) { return null; }\n");
    const changes = await extensionChanges(s.session, "hooks");
    expect(what(changes)).toEqual(["hooks:guard:start-only"]);
    expect(pending(changes[0]!)).toBe("Hook guard (user) changed since start; hooks load only at start, so restart jharness to use it.");
    const r = await reloadExtensions(s.session, "terminal");
    expect(r.waitsFor).toEqual([]);
    expect(what(r.now)).toEqual(["hooks:guard:start-only"]);
    await s.session.reloaded();
    expect((await extensions(s.session, "hooks")).rows, "still not loaded").toEqual([]);
    expect(s.of("hooks.loaded")).toHaveLength(1);
  });
  test("toolDefinitionsAreReadAgainAndTheNextPromptListsThem", async () => {
    await using s = await asking(new Asking(), ["one"], { trusted: false });
    const tools = join(s.home, ".jharness/tools");
    expect(await extensionChanges(s.session, "tools")).toEqual([]);
    rmSync(join(tools, "gofmt.json"));
    writeFileSync(join(tools, "go.json"), text(tools, "go.json").replace(/"description": "[^"]*"/, '"description": "Go, edited"'));
    const both = ["tools:go:changed", "tools:gofmt:removed"];
    expect(what(await extensionChanges(s.session, "tools"))).toEqual(both);
    await reload(s.session);
    expect(await extensionChanges(s.session, "tools"), "loaded now").toEqual([]);
    await s.turn("hi");
    expect(what(reloads(s)[0]!.changes)).toEqual(both);
    expect(reloads(s)[0]!.prompt, "the tools text changed").toBeTrue();
    expect(systemText(s.replay.requests[0]!.system)).not.toContain("gofmt");
  });
  test("aProjectToolNotConfirmedKeepsEveryToolAsItIs", async () => {
    await using s = await asking(new Asking(), []);
    put(s.root, "tools/fmt.json", text(s.home, ".jharness/tools/gofmt.json"));
    expect(what(await extensionChanges(s.session, "tools"))).toEqual(["tools:fmt:unconfirmed"]);
    rmSync(join(s.home, ".jharness/tools/gofmt.json"));
    await reload(s.session);
    expect(what(reloads(s)[0]!.changes), "gofmt's removal waits too").toEqual(["tools:fmt:unconfirmed"]);
    expect(reloads(s)[0]!.prompt).toBeFalse();
  });
  test("aReloadedServersWritableFolderDropsAToolThatReadsThere", async () => {
    await using s = await asking(new Asking(), [], { before: p => {
      put(p.home, "tools/mine.json", '{"executable": "mytool", "proxy": "none", "reads": ["~/.cache/docs/token"], "operations": {"x": {"args": ["x"]}}}'); } });
    expect(s.session.tools.tools.has("mine"), "loaded at start").toBeTrue();
    put(s.root, "tools/fmt.json", '{"executable": "gofmt", "proxy": "none", "operations": {"x": {"args": ["x"]}}}');
    chmodSync(put(s.home, "settings.json", '{"mcp": {"servers": {"docs": {"command": "jharness-no-such-server", "writable": ["~/.cache/docs"]}}}}'), 0o600);
    await reload(s.session);
    expect(s.session.tools.tools.has("mine"), "dropped").toBeFalse();
    const { changes } = reloads(s)[0]!;
    expect(what(changes)).toContain("tools:mine:broken");
    expect(what(changes)).toContain("tools:fmt:unconfirmed");
    expect(JSON.stringify(changes)).toContain("which the MCP server docs may write");
  });
  const server = (more = ""): string => `{"mcp": {"servers": {"docs": {"url": "http://127.0.0.1:9/mcp"${more}}}}}`;
  test("mcpServersFromTheUserSettingsAreStartedAndStopped", async () => {
    await using s = await asking(new Asking(), [], { trusted: false });
    expect(await extensionChanges(s.session, "mcp")).toEqual([]);
    put(s.home, "settings.json", server());
    expect(what(await extensionChanges(s.session, "mcp"))).toEqual(["mcp:docs:added"]);
    await reload(s.session);
    expect(await extensionChanges(s.session, "mcp")).toEqual([]);
    expect((await extensions(s.session, "mcp")).errors[0]).toStartWith("docs: unavailable: ");
    put(s.home, "settings.json", "{}");
    expect(what(await extensionChanges(s.session, "mcp"))).toEqual(["mcp:docs:removed"]);
    await reload(s.session);
    expect(s.session.mcp.servers.size).toBe(0);
    put(s.home, "settings.json", '{"mcp": {"servers": {"Bad": {}}}}');
    expect((await extensionChanges(s.session, "mcp"))[0]!.what).toBe("broken");
    expect(what(reloads(s)[0]!.changes), "it didn't connect, and says why").toEqual(["mcp:docs:broken"]);
    expect(what(reloads(s)[1]!.changes)).toEqual(["mcp:docs:removed"]);
    expect(s.of("mcp.stopped")).toMatchObject([{ reason: "removed" }]);
    expect(s.of("mcp.connected")).toHaveLength(1);
  }, 90_000);
  test("aReloadedServersShortSecretIsNamed", async () => {
    await using s = await asking(new Asking(), [], { trusted: false, before: p => { chmodSync(put(p.home, "secrets", "DOCS_PIN_193=12\n"), 0o600); } });
    put(s.home, "settings.json", server(', "tokenSecret": "DOCS_PIN_193"'));
    await reload(s.session);
    expect(s.of("secrets.short"), "named, not shown").toEqual([{ minLength: 4, names: ["DOCS_PIN_193"] }]);
  }, 90_000);
  test("instructionFilesAreReadAgainAfterTheTurnEnds", async () => {
    await using s = await asking(new Asking(), [js(runsUntilLetGo() + "\n1"), "one", "two"]);
    file(join(s.root, "AGENTS.md"), "Always answer in haiku.\n");
    const added = ["instructions:AGENTS.md:added"];
    expect(what(await extensionChanges(s.session, "instructions"))).toEqual(added);
    const turn = s.turn("work");
    expect((await reloadExtensions(s.session, "terminal")).waitsFor, "a main turn runs").toEqual(["main"]);
    await s.session.reloaded();
    expect(what(await extensionChanges(s.session, "instructions")), "not yet").toEqual(added);
    letGo(s.root);
    await turn;
    await s.session.reloaded();
    expect(await extensionChanges(s.session, "instructions")).toEqual([]);
    await s.turn("hi");
    expect(s.of("instructions.changed")).toMatchObject([{ listed: ["AGENTS.md"] }]);
    expect(what(reloads(s)[0]!.changes)).toEqual(added);
    expect(systemText(s.replay.requests.at(-1)!.system)).toContain("Always answer in haiku.");
  });
  test("a reload keeps out of the blocks of agents, and closing ends one that waits", async () => {
    await using s = await asking(new Asking(), []);
    const order: string[] = [], block = Promise.withResolvers<void>(), ran = { status: "ok", value: null, error: null, line: 0, limit: null, output: "", durationMs: 0 } as const;
    const running = s.session.around(async () => { order.push("block"); await block.promise; order.push("block ends"); return ran; });
    s.session.reloadWhenIdle(async () => { order.push("reload"); await Bun.sleep(50); order.push("reload ends"); });
    await Bun.sleep(50);
    block.resolve();
    await running;
    await until("the reload", () => order.includes("reload"));
    await s.session.around(async () => { order.push("next block"); return ran; });
    expect(order).toEqual(["block", "block ends", "reload", "reload ends", "next block"]);
  });
});

const HOOK = `function preTool(call) {
  if (call.api === "git" && call.detail.op === "push" && /^(main|master)$/.test(call.detail.ref || "")) {
    return {block: "pushing to " + call.detail.ref + " is not allowed; push a branch"};
  }
  return null;
}
`, CASES = `{"name": "no-push-main", "cases": [
  {"expect": "block", "call": {"api": "git", "kind": "git-write", "detail": {"op": "push", "ref": "main"}}},
  {"expect": "block", "call": {"api": "git", "detail": {"op": "push", "ref": "master"}}},
  {"expect": "allow", "call": {"api": "git", "detail": {"op": "push", "ref": "feature"}}},
  {"expect": "allow", "call": {"api": "readFile", "detail": {"path": "a.txt"}}}
]}`, RULE = "Never push to main or master.";
const drafted = (hook: string, cases = CASES): string => `Here is a hook for the rule.\n\n\`\`\`hook\n${hook}\`\`\`\n\n\`\`\`json\n${cases}\n\`\`\`\n`;
describe("HookFromRuleTest", () => {
  const hooks = (s: Places): string => join(s.home, ".jharness/hooks"), plain = (o: Setup = {}): Promise<Opened> => asking(new Asking(), ["done"], { trusted: false, ...o });
  test("aSessionListsTheRulesOfItsInstructionFilesAndTheUsersOwn", async () => {
    await using s = await plain({ before: p => {
      file(join(p.root, "AGENTS.md"), "- Never push to main.\n");
      file(join(p.root, "JHARNESS.md"), "Always write tests.\n");
      put(p.home, "JHARNESS.md", "- Don't use npx.\n");
    } });
    expect((await instructionRules(s.session)).map(r => `${r.text} (${r.file})`)).toEqual(["Never push to main. (AGENTS.md)", "Always write tests. (JHARNESS.md)", "Don't use npx. (~/.jharness/JHARNESS.md)"]);
  });
  test("aHookThatPassesItsCasesIsReadyAndNothingIsWrittenYet", async () => {
    await using s = await plain({ replies: [drafted(HOOK)] });
    const { reply } = await s.turn(FromRule.prompt(RULE, "AGENTS.md")), d = await draftHook(s.session, RULE, "AGENTS.md", reply, false);
    expect(d.problem).toBeNull();
    expect(FromRule.ready(d)).toBeTrue();
    expect(FromRule.passed(d)).toBe(4);
    expect(d.shown).toBe("~/.jharness/hooks/no-push-main.js");
    expect(d.results[0]!.reason).toContain("pushing to main is not allowed");
    expect(existsSync(hooks(s)), "nothing is written before the user's yes").toBeFalse();
    expect(s.asked(0)).toStartWith("[/hook-from-rule] Turn this rule");
    expect(s.of("hook.proposed")).toMatchObject([{ hookable: true, name: "no-push-main", scope: "user", file: "AGENTS.md" }]);
    expect(s.of("hook.tested")).toMatchObject([{ passed: 4, failed: 0 }]);
    expect([...s.of("hook.saved"), ...s.of("hook.declined")]).toEqual([]);
  });
  test("aFailingCaseIsShownAndTheHookCantBeSaved", async () => {
    await using s = await plain();
    const d = await draftHook(s.session, RULE, null, drafted(HOOK.replace("(main|master)", "main")), false), bad = d.results[1]!;
    expect(d.problem).toBe("1 of 4 cases failed");
    expect(bad).toMatchObject({ passed: false, outcome: "allow" });
    expect(FromRule.line(bad)).toStartWith('✗ should block: git {"op":"push","ref":"master"} — allowed');
    expect(saveHook(s.session, d, true)).toBe("Nothing to save.");
    expect(s.of("hook.tested")).toMatchObject([{ failed: 1 }]);
    expect(s.of("hook.declined")).toMatchObject([{ by: "tests" }]);
    expect(existsSync(hooks(s))).toBeFalse();
  });
  test("aHookThatThrowsFailsItsCases", async () => {
    await using s = await plain();
    const d = await draftHook(s.session, RULE, null, drafted("function preTool(call) { if (call.api === 'git') throw new Error('boom'); return null; }\n"), false);
    expect(FromRule.ready(d)).toBeFalse();
    expect(d.results[0]).toMatchObject({ outcome: "error", reason: expect.stringContaining("boom"), passed: false });
    expect(d.results[3]!.passed, "the other cases still run").toBeTrue();
  });
  test("aHookThatRunsTooLongHitsTheHookSandboxLimitAndTheRestAreSkipped", async () => {
    await using s = await plain({ settings: '{"sandbox": {"subagent": {"sandbox.MaxCPUTime": "500ms"}}}' });
    const d = await draftHook(s.session, RULE, null, drafted("function preTool(call) { for (;;) {} }\n"), false);
    expect(d.results.map(r => r.outcome)).toEqual(["limit", "skipped", "skipped", "skipped"]);
    expect(d.results[0]!.reason).toContain("sandbox limit");
  });
  test("aHookThatDoesntLoadOrHasNoPreToolIsNotSaved", async () => {
    await using s = await plain();
    expect((await draftHook(s.session, RULE, null, drafted("function preTool( {\n"), false)).problem).toStartWith("the hook doesn't load: doesn't run");
    expect((await draftHook(s.session, RULE, null, drafted("function stop(turn) { return null; }\n"), false)).problem).toContain("defines no preTool");
    expect(s.of("hook.declined")).toHaveLength(2);
  });
  test("theHooksApiCallsAreRefusedWhileItIsTested", async () => {
    await using s = await plain();
    const d = await draftHook(s.session, RULE, null, drafted("function preTool(call) { try { api.writeFile('planted.txt', 'x'); } catch (e) { return {block: e.message}; } return null; }\n"), false);
    expect(d.results[0]!.reason).toContain("can't call the api");
    expect(existsSync(join(s.root, "planted.txt"))).toBeFalse();
  });
  test("aRuleThatCantBeCheckedGetsAPlainAnswerAndNothingIsWritten", async () => {
    const cannot = "Clear names are a matter of taste; no call shows them.";
    await using s = await plain();
    const d = await draftHook(s.session, "Use clear names.", null, `\`\`\`json\n{"cannot": "${cannot}"}\n\`\`\``, false);
    expect(d).toMatchObject({ cannot, problem: null });
    expect(saveHook(s.session, d, true)).toBe("Nothing to save.");
    expect(s.of("hook.proposed")).toMatchObject([{ hookable: false }]);
    expect(s.of("hook.declined")).toMatchObject([{ by: "model" }]);
    expect(s.of("hook.tested")).toEqual([]);
    expect(existsSync(hooks(s))).toBeFalse();
  });
  test("aNoWritesNothing", async () => {
    await using s = await plain();
    expect(saveHook(s.session, await draftHook(s.session, RULE, null, drafted(HOOK), false), false)).toBe("Not saved; nothing was written.");
    expect(existsSync(hooks(s))).toBeFalse();
    expect(s.of("hook.declined")).toMatchObject([{ by: "user" }]);
    expect(s.of("hook.saved")).toEqual([]);
  });
  test("aYesSavesTheUsersHookWhichLoadsAndBlocksAtTheNextStart", async () => {
    const lock = `function preTool(call) {
  if ((call.api === "writeFile" || call.api === "editFile") && /(^|\\/)package-lock\\.json$/.test(call.detail.path || "")) {
    return {block: "package-lock.json is written by npm"};
  }
  return null;
}
`, cases = `{"name": "no-lock-edits", "cases": [{"expect": "block", "call": {"api": "writeFile", "detail": {"path": "package-lock.json"}}},
  {"expect": "allow", "call": {"api": "writeFile", "detail": {"path": "package.json"}}}]}`, tmp = temp();
    { await using s = await plain(at(tmp));
      expect(saveHook(s.session, await draftHook(s.session, "Never edit package-lock.json by hand.", null, drafted(lock, cases), false), true))
        .toBe("Saved ~/.jharness/hooks/no-lock-edits.js. Hooks load only at start, so restart jharness to use it.");
      expect((await extensionChanges(s.session, "hooks"))[0], "it is named for a restart").toMatchObject({ kind: "hooks", name: "no-lock-edits", scope: "user", what: "start-only" });
      expect(s.of("hook.saved")).toMatchObject([{ path: "~/.jharness/hooks/no-lock-edits.js" }]); }
    const f = join(tmp, "home/.jharness/hooks/no-lock-edits.js");
    expect(text(f)).toBe(lock);
    expect(mode(f)).toBe("600");
    await using s = await plain({ ...at(tmp), replies: [js("try { api.writeFile('package-lock.json', '{}'); 'written' } catch (e) { e.message }"), "done"] });
    await s.turn("write");
    expect(s.asked(1)).toContain("blocked by hook no-lock-edits: package-lock.json is written by npm");
    expect(existsSync(join(s.root, "package-lock.json"))).toBeFalse();
  });
  test("anExistingHookIsNeverReplaced", async () => {
    await using s = await plain({ before: p => { put(p.home, "hooks/no-push-main.js", "function stop() {}\n"); } });
    const d = await draftHook(s.session, RULE, null, drafted(HOOK), false);
    expect(d.shown).toBe("~/.jharness/hooks/no-push-main-2.js");
    writeFileSync(d.path!, "planted meanwhile");
    expect(saveHook(s.session, d, true)).toContain("a file is there already");
    expect(text(hooks(s), "no-push-main.js")).toBe("function stop() {}\n");
    expect(text(d.path!)).toBe("planted meanwhile");
    expect(s.of("hook.declined")).toMatchObject([{ by: "error" }]);
  });
  test("anUntrustedProjectCantReceiveAProjectHook", async () => {
    await using s = await plain();
    expect(projectHookProblem(s.session)).not.toBeNull();
    const d = await draftHook(s.session, RULE, null, drafted(HOOK), true);
    expect(d.shown).toBe(".jharness/hooks/no-push-main.js");
    expect(saveHook(s.session, d, true)).toStartWith("Not saved: this project isn't trusted");
    expect(existsSync(join(s.root, ".jharness/hooks"))).toBeFalse();
    expect(s.of("hook.declined")).toMatchObject([{ by: "trust" }]);
  });
  test("aTrustedProjectGetsItsHookInItsOwnFolder", async () => {
    await using s = await plain({ trusted: true });
    expect(projectHookProblem(s.session)).toBeNull();
    expect(saveHook(s.session, await draftHook(s.session, RULE, null, drafted(HOOK), true), true)).toStartWith("Saved .jharness/hooks/no-push-main.js.");
    const f = join(s.root, ".jharness/hooks/no-push-main.js");
    expect(text(f)).toBe(HOOK);
    expect(mode(f)).toBe("644");
    expect(s.of("hook.saved")).toMatchObject([{ scope: "project" }]);
  });
  test("aLinkedHooksFolderIsNotWrittenThrough", async () => {
    await using s = await plain({ trusted: true, before: p => { dir(p.root, ".jharness"); link(join(p.root, ".jharness/hooks"), dir(p.tmp, "elsewhere")); } });
    expect(saveHook(s.session, await draftHook(s.session, RULE, null, drafted(HOOK), true), true)).toContain("is a link");
    expect(readdirSync(join(s.tmp, "elsewhere"))).toEqual([]);
  });
});

describe("WriteHookTest", () => {
  const at = (base: string): string => join(base, ".jharness/hooks/h.js");
  test("aUserHookIsOnlyTheUsers", () => {
    const base = temp();
    writeHook(base, "h", "export default {};\n", true);
    expect(mode(at(base))).toBe("600");
    expect(text(at(base))).toBe("export default {};\n");
  });
  test("aProjectHookIsReadableLikeTheProjectsFiles", () => {
    const base = temp(), before = process.umask(0o077);
    try { writeHook(base, "h", "x", false); }
    finally { process.umask(before); }
    expect(mode(at(base))).toBe("644");
  });
  test("anExistingHookIsNeverOverwritten", async () => {
    const base = temp();
    writeHook(base, "h", "first", true);
    expect(await refusal(() => writeHook(base, "h", "second", true))).not.toBe("");
    expect(text(at(base))).toBe("first");
  });
  test("aLinkedHooksFolderIsRefused", async () => {
    const base = temp(), elsewhere = dir(base, "elsewhere");
    dir(base, ".jharness");
    link(join(base, ".jharness/hooks"), elsewhere);
    expect(await refusal(() => writeHook(base, "h", "x", true))).toBe("hooks is a link; JHarness writes hooks only into a real folder");
    expect(readdirSync(elsewhere)).toEqual([]);
  });
  test("aUserHooksFolderOthersCanWriteIsRefused", async () => {
    const base = temp();
    chmodSync(dir(base, ".jharness/hooks"), 0o777);
    expect(await refusal(() => writeHook(base, "h", "x", true))).toContain("others can write");
    expect(existsSync(at(base))).toBeFalse();
  });
});

describe("FileChaosTest", () => {
  test("aSessionStateThatCannotBeSavedIsReportedAndTheSessionGoesOn", async () => {
    await using s = await asking(new Asking(), ["first", "second"]);
    // The state file's name is taken by a folder that isn't empty: the move over it fails.
    mkdirSync(join(State.pathFor(s.home, s.root, s.session.id), "blocker"), { recursive: true });
    expect((await s.turn("one")).reply).toBe("first");
    expect((await s.turn("two")).reply).toBe("second");
    expect(s.of("session.state_failed"), "each turn's save is reported").toMatchObject([{ error: expect.stringMatching(/\S/) }, {}]);
    expect(s.of("turn.completed")).toHaveLength(2);
  });
  test("aCheckpointThatCannotBeSavedRefusesTheWrite", async () => {
    await using s = await asking(new Asking(), [js("try { api.writeFile('a.txt', 'new'); 'no error' } catch (e) { 'error: ' + e.message }"), "done"], { before: p => { file(join(p.root, "a.txt"), "old"); } });
    // The turn's checkpoint folder is taken by a file: nothing can be saved there.
    file(join(Checkpoints.rootFor(s.home, s.root, s.session.id), "1"), "in the way");
    expect((await s.turn("write")).stopReason).toBe("done");
    expect(s.asked(1)).toContain("cannot save checkpoint for a.txt");
    expect(text(s.root, "a.txt"), "no change without its checkpoint").toBe("old");
    expect(s.of("file.changed")).toEqual([]);
  });
});

const NO_GIT = program("git", "/nonexistent") === null;
describe("BranchWatchTest", () => {
  test("theBranchStartsTheSessionAndChangesArePublishedOnce", async () => {
    await using s = await asking(new Asking(), [], { before: p => { file(join(p.root, ".git/HEAD"), "ref: refs/heads/master\n"); } });
    const { branch } = s.session;
    expect(s.of("session.started")).toMatchObject([{ branch: "master", detached: false }]);
    expect(branch.head).toEqual({ name: "master", detached: false });
    expect(branch.check(), "nothing changed: no event").toBeFalse();
    file(join(s.root, ".git/HEAD"), "3714d5d0a1b2c3d4e5f60718293a4b5c6d7e8f90\n");
    expect(branch.check()).toBeTrue();
    expect(branch.check()).toBeFalse();
    expect(s.of("git.branch")).toEqual([{ branch: "3714d5d", detached: true, before: "master" }]);
    expect(s.events.find(e => e.type === "git.branch")!.source).toBe("host");
    expect(text(s.session.logPath), "the change is in the session log").toContain('"type":"git.branch"');
  });
  test("outsideGitTheBranchIsNull", async () => {
    await using s = await asking(new Asking(), []);
    expect(s.of("session.started")).toMatchObject([{ branch: null }]);
    expect(s.session.branch.head).toBeNull();
  });
  test.skipIf(NO_GIT)("theAgentsSwitchAndAnOutsideChangeArePickedUp", async () => {
    const repo = (p: Places): void => { repository(p.root); git(p.root, "add", "."); git(p.root, "commit", "-q", "-m", "init"); };
    await using s = await asking(new Asking(), [js("api.git({op: 'switch', branch: 'feature-x', create: true})"), "Switched."], { before: repo });
    // Long, so that only the agent's call can explain the first change.
    s.session.branch.watch(3_600_000);
    await s.turn("switch");
    await until("git.branch after the agent's switch", () => s.of("git.branch").length > 0);
    expect(s.of("git.branch")[0]).toMatchObject({ branch: "feature-x" });
    await using t = await asking(new Asking(), [], { before: p => { repo(p); git(p.root, "switch", "-q", "-c", "other"); } });
    t.session.branch.watch(50);
    git(t.root, "switch", "-q", "main");
    await until("git.branch after an outside switch", () => t.of("git.branch").length > 0);
    expect(t.session.branch.head!.name).toBe("main");
    await Bun.sleep(300);
    expect(t.of("git.branch"), "no event while nothing changes").toHaveLength(1);
  });
});
