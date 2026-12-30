// Spec 220: a skill, command, function or agent that the deny list names doesn't load; the user sees why, the agent nothing.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { resolve } from "../../src/agent/agentdefinition.ts";
import { DefinitionDeny } from "../../src/agent/denieddefinitions.ts";
import { extension, extensionNames, extensions } from "../../src/agent/extensionlist.ts";
import { openSession } from "../../src/agent/sessionopen.ts";
import { Kept } from "../../src/cli/output.ts";
import { run as program } from "../../src/cli/program.ts";
import { layered } from "../../src/config/settings.ts";
import { projectFolder } from "../../src/events/sessionlog.ts";
import { systemText } from "../../src/llm/modelprovider.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { until } from "../support/until.ts";
import { cleanUp, dir, exists, file, temp } from "../support/help.ts";
import { put, refusal } from "./help.ts";
import { Asking, jh, js, open, TEST_ENGINE, type Opened } from "./opened.ts";

afterEach(cleanUp);
const USERS = "is on the deny list (files.deny in ~/.jharness/settings.json), so it doesn't load";
const KINDS = ["skills", "commands", "functions", "agents"];
interface Folders { readonly tmp: string; readonly home: string; readonly ws: string }
const folders = (): Folders => { const tmp = temp(); return { tmp, home: dir(tmp, "home"), ws: dir(tmp, "ws") }; };
/** One of each kind, called `name`. */
function define(base: string, name: string, what: string): void {
  put(base, `skills/${name}/SKILL.md`, `---\ndescription: ${what}\n---\n${what}\n`);
  put(base, `commands/${name}.md`, what + "\n");
  put(base, `functions/${name}.js`, `// ${what}\nfunction ${name}() { return 1; }\n`);
  put(base, `agents/${name}/agent.json`, JSON.stringify({ description: what }));
}
/** A session with this deny list that ran the code; what the model got, and what the user was asked. */
interface Ran extends Opened { readonly model: string; readonly result: string; readonly asked2: string }
async function session({ tmp }: Folders, deny: string[], code: string, body: (s: Ran) => Promise<void> | void): Promise<void> {
  const user = new Asking();
  await using s = await open({ tmp, trusted: true, prompter: user.prompter, settings: JSON.stringify({ files: { deny } }), replies: [js(code), "done"] });
  await s.turn("go");
  const { requests } = s.replay;
  await body({ ...s, model: requests.map(r => systemText(r.system) + JSON.stringify(r.messages)).join("\n"), result: requests.at(-1)!.messages.at(-1)!.content,
    asked2: user.ops.map(o => o.summary + JSON.stringify(o.detail)).join("\n") });
}
/** The kinds of which a definition called `name` loads. */
const loading = async (s: Ran, name: string): Promise<string[]> => {
  const all = await Promise.all(KINDS.map(k => extensionNames(s.session, k)));
  return KINDS.filter((_, i) => all[i]!.includes(name));
};
const read = (...path: string[]): string => readFileSync(join(...path), "utf8");
const TRY = "const o = []; const t = (f) => { try { o.push('ok ' + f()); } catch (e) { o.push('err ' + e.message); } };\n";

describe("DeniedDefinitionsTest", () => {
  test("theyDontLoadAndOnlyTheUserSeesWhy", async () => {
    const f = folders();
    define(f.home, "hidmine", "TEXT-HIDDEN");
    define(f.ws, "theirs", "TEXT-HIDDEN");
    define(f.ws, "fine", "shown");
    await session(f, ["hidmine", "hidmine.*", "theirs/SKILL.md", "theirs/agent.json", "theirs.md", "theirs.js"], TRY + `
      t(() => api.skills()); t(() => api.commands()); t(() => api.functions()); t(() => api.customAgents());
      t(() => api.skill('nothere')); t(() => api.spawnAgent({task: 'x', agent: 'nothere'}));
      o.join('\\n')`, async s => {
      for (const hidden of ["TEXT-HIDDEN", "hidmine", "theirs"]) expect(s.model).not.toContain(hidden);
      expect(s.model).toContain("fine");
      expect(read(s.session.logPath), "nor do the events").not.toContain("theirs");
      for (const kind of KINDS) {
        const errors = (await extensions(s.session, kind)).errors.join("\n"), names = await extensionNames(s.session, kind);
        for (const says of ["hidmine", "theirs", "is on the deny list (files.deny in ~/.jharness/settings.json), so it doesn't load"]) expect(errors, kind).toContain(says);
        expect(names, kind).not.toContain("theirs");
        expect(names, kind).toContain("fine");
        expect(await extension(s.session, kind, "theirs"), kind).toBeNull();
      }
      expect((await s.session.customAgents()).has("theirs")).toBeFalse();
    });
  });
  // Spec 256.
  test("aListInAnotherCaseTurnsOneOff", async () => {
    const f = folders();
    for (const n of ["theirs", "fine"]) define(f.ws, n, "shown");
    await session(f, ["Theirs", ".jharness/*/THEIRS.*"], "1", async s => {
      expect([await loading(s, "theirs"), await loading(s, "fine")]).toEqual([[], KINDS]);
      expect(s.model).not.toContain("theirs");
    });
  });
  test("aListThatNamesTheWholeFolderTurnsNothingOff", async () => {
    const f = folders();
    define(f.ws, "fine", "shown");
    for (const whole of [[".jharness"], [".jharness/"], [".jharness/**"], ["**/.jharness/**"], [".jharness/*"], [".jharness/*/*"], [".jharness/skills/**/*"], [".jharness/skills/*/*"],
      ["./.jharness/skills/*/*/"], [".jharness/agents/**/*"], ["/.jharness/functions/*.*"], [".jharness/**/*.*"], [".jharness/{skills/*/*,commands/*.*,agents/**/*}"],
      [".jharness/skills", ".jharness/commands/**", "functions", "**/agents/**"], [".jharness/{skills,commands,functions,agents}/*"]])
      await session(f, whole, "1", async s => expect(await loading(s, "fine"), whole.join(" ")).toEqual(KINDS));
  }, 60_000);
  // The agent can't read such a file, so it doesn't get it as a definition either.
  test("oneNamedByItsPathInTheWorkspaceDoesntLoad", async () => {
    const f = folders();
    define(f.ws, "zorro", "TEXT-HIDDEN");
    define(f.ws, "fine", "shown");
    for (const list of [[".jharness/skills/zorro/**", ".jharness/commands/zorro.md", ".jharness/functions/zorro.js", ".jharness/agents/zorro"],
      ["**/skills/zorro/**", "commands/zorro.md/**", "**/functions/zorro.*", "**/agents/zorro/agent.json"], ["/.jharness/*/zorro", ".jharness/*/zorro.*"],
      [".jharness/skills/[!f]*", ".jharness/commands/[!f]*", ".jharness/functions/[!f]*", ".jharness/agents/[!f]*"],
      [".jharness/{skills/*/*,skills/zorro}", ".jharness/{commands,functions,agents}/z*"],
      // Named by itself, it counts next to a glob that names the whole folder.
      [".jharness/**", ".jharness/skills/zorro", ".jharness/{commands,functions}/zorr?.{md,js}", ".jharness/agents/zorro/"]])
      await session(f, list, "api.skills() + api.commands() + api.functions() + api.customAgents()", async s => {
        expect(await loading(s, "zorro"), list.join(" ")).toEqual([]);
        expect(await loading(s, "fine"), list.join(" ")).toEqual(KINDS);
        expect(s.model).not.toContain("TEXT-HIDDEN");
        expect(s.model).not.toContain("zorro");
      });
  }, 30_000);
  // A glob for the files' kind names every one of them, by the file's own name or by its path.
  test("aGlobForTheirFilesCounts", async () => {
    const f = folders();
    define(f.ws, "fine", "shown");
    for (const glob of ["*.md", "**/*.md", ".jharness/commands/*.md"]) await session(f, [glob], "1", async s => expect(await loading(s, "fine"), glob).not.toContain("commands"));
  });
  // The user's own files have no path in a workspace, so such a glob is about the project's.
  test("aPathInTheWorkspaceLeavesTheUsersOwn", async () => {
    const f = folders();
    define(f.home, "zorro", "the user's");
    await session(f, [".jharness/skills/zorro", ".jharness/commands/zorro.md", ".jharness/functions/zorro.js", ".jharness/agents/zorro"], "1",
      async s => expect(await loading(s, "zorro")).toEqual(KINDS));
  });
  // Such a glob is about the workspace's own `release`, which file calls refuse; the definitions they still read.
  test("aGlobFromTheWorkspacesTopLeavesADefinitionOfThatName", async () => {
    const f = folders();
    define(f.home, "mine", "shown");
    define(f.ws, "release", "shown");
    for (const top of ["/NAME", "./NAME", "/NAME/**", "/NAME.*", "./{NAME,NAME.md,NAME.js}"])
      await session(f, ["release", "mine"].map(n => top.replaceAll("NAME", n)), "1", async s => {
        expect(await loading(s, "release"), top).toEqual(KINDS);
        expect(await loading(s, "mine"), top).toEqual(KINDS);
      });
  }, 30_000);
  // A project's hidden one neither stands in the way of the user's own nor goes unsaid.
  test("aHiddenProjectOneLeavesTheUsersOwnUsable", async () => {
    const f = folders();
    define(f.home, "zorro", "the user's");
    define(f.ws, "zorro", "TEXT-HIDDEN");
    await session(f, ["**/.jharness/*/zorro", ".jharness/*/zorro.*"], `const o = [];
      const t = (f) => { try { f(); o.push('ok'); } catch (e) { o.push(e.message); } };
      const name = 'zorro', description = 'saved';
      t(() => api.saveSkill({name, description, body: 'b'}));
      t(() => api.saveCommand({name, text: 'saved'})); t(() => api.deleteCommand(name));
      t(() => api.saveFunction({name, description, code: 'function zorro() { return 2; }'})); t(() => api.deleteFunction(name));
      t(() => api.saveAgent({name, description})); t(() => api.deleteAgent(name));
      o.join('|')`, s => {
      expect(s.result).toContain("ok|ok|ok|ok|ok|ok|ok");
      expect(s.asked2).not.toContain("TEXT-HIDDEN");
    });
    expect(read(jh(f.home, "skills/zorro/SKILL.md"))).toContain("saved");
    for (const gone of ["commands/zorro.md", "functions/zorro.js", "agents/zorro/agent.json"]) {
      expect(exists(jh(f.home, gone)), gone).toBeFalse();
      expect(read(jh(f.ws, gone)), gone).toContain("TEXT-HIDDEN");
    }
  });
  test("aHiddenProjectAgentIsReportedBesideTheUsersOwn", async () => {
    const f = folders();
    define(f.home, "zorro", "the user's");
    put(f.ws, "agents/zorro/agent.json", '{"description": "TEXT-HIDDEN"}');
    await session(f, [".jharness/agents/zorro"], "api.customAgents()", async s => {
      expect((await extensions(s.session, "agents")).errors).toEqual(["zorro (project): " + USERS]);
      expect(await extensionNames(s.session, "agents")).toContain("zorro");
      expect((await s.session.customAgents()).get("zorro")).toBe("the user's");
      expect(s.model).not.toContain("TEXT-HIDDEN");
    });
  });
  // Only a file that is there makes a definition a hidden one.
  test("aGlobForAFileADefinitionDoesntHaveLeavesIt", async () => {
    const f = folders();
    for (const [base, name] of [[f.home, "mine"], [f.ws, "fine"]] as const) {
      define(base, name, "shown");
      define(base, name + "js", "TEXT-HIDDEN");
      for (const kind of ["skills", "agents"]) put(base, `${kind}/${name}js/helpers.js`, "const x = 1;\n");
    }
    for (const globs of [["*.js"], ["prompt.md", "helpers.js"]]) await session(f, globs, "1", async s => {
      for (const name of ["mine", "fine"]) {
        const load = await loading(s, name), withJs = await loading(s, name + "js");
        for (const kind of ["skills", "commands", "agents"]) expect(load, globs.join()).toContain(kind);
        for (const kind of ["skills", "agents"]) expect(withJs, globs.join()).not.toContain(kind);
      }
    });
  });
  // What a save or a delete would write or remove decides, so a glob for scripts leaves the rest.
  test("aGlobForScriptsRefusesOnlyWhatTouchesOne", async () => {
    const f = folders();
    define(f.ws, "fine", "shown");
    define(f.ws, "withjs", "TEXT-HIDDEN");
    for (const kind of ["skills", "agents"]) put(f.ws, kind + "/withjs/helpers.js", "const x = 1;\n");
    unlinkSync(jh(f.ws, "commands/withjs.md"));
    put(f.ws, "commands/withjs.js", "// TEXT-HIDDEN\nfunction run() {}\n");
    await session(f, ["*.js"], `const o = [];
      const t = (f) => { try { f(); o.push('ok'); } catch (e) { o.push(e.message.includes('deny list') ? 'denied' : e.message); } };
      const d = 'd', name = 'fine', js = 'withjs';
      t(() => api.saveSkill({name, description: d, body: 'b'}));
      t(() => api.saveSkill({name, description: d, body: 'b', helpers: 'const y = 1;'}));
      t(() => api.saveSkill({name: js, description: d, body: 'b'}));
      t(() => api.saveAgent({name, description: d, prompt: 'p'}));
      t(() => api.saveAgent({name, description: d, helpers: 'const y = 1;'}));
      t(() => api.saveAgent({name: js, description: d})); t(() => api.deleteAgent(js)); t(() => api.deleteAgent(name));
      t(() => api.saveCommand({name, text: 'x'})); t(() => api.saveCommand({name: 'other', kind: 'js', text: 'function run() {}'}));
      t(() => api.saveCommand({name: js, text: 'x'})); t(() => api.deleteCommand(js)); t(() => api.deleteCommand(js));
      t(() => api.saveFunction({name, description: d, code: 'function fine() {}'})); t(() => api.deleteFunction(name));
      o.join('|')`, s => {
      expect(s.result).toContain("ok|denied|denied|ok|denied|denied|denied|ok|ok|denied|ok|ok|there is no command withjs|denied|denied");
      expect(s.asked2).not.toContain("TEXT-HIDDEN");
    });
    for (const kept of ["skills/withjs/helpers.js", "commands/withjs.js"]) expect(exists(jh(f.ws, kept)), kept).toBeTrue();
  });
  // An agent with a hidden file is unknown to the model, and explained to the user.
  test("anAgentWithAHiddenFileIsUnknownToTheModel", async () => {
    const f = folders();
    define(f.ws, "withjs", "x");
    put(f.ws, "agents/withjs/helpers.js", "const x = 1;\n");
    await session(f, ["*.js"], `const t = (name) => { try { return api.spawnAgent({task: 'x', agent: name}); } catch (e) { return e.message.replaceAll(name, 'NAME'); } };
      String(t('withjs') === t('nowhere')) + t('withjs')`, s => expect(s.result).toContain("trueunknown agent"));
    expect(await refusal(resolve(f.home, f.ws, true, "withjs", new DefinitionDeny({ deny: ["*.js"] })))).toBe('agent "withjs" is on the deny list (files.deny in ~/.jharness/settings.json), so it doesn\'t load');
  });
  test("savingOrDeletingOneIsRefusedWithoutItsText", async () => {
    const f = folders();
    define(f.ws, "theirs", "TEXT-HIDDEN");
    await session(f, ["theirs", "theirs.*", "nowhere", "nowhere.md", "nowhere.js"], TRY + `for (const name of ['theirs', 'nowhere']) {
        t(() => api.saveSkill({name, description: 'd', body: 'b'}));
        t(() => api.saveCommand({name, text: 'x'})); t(() => api.saveCommand({name, kind: 'js', text: 'function run() {}'})); t(() => api.deleteCommand(name));
        t(() => api.saveFunction({name, description: 'd', code: 'function ' + name + '() {}'})); t(() => api.deleteFunction(name));
        t(() => api.saveAgent({name, description: 'd'})); t(() => api.deleteAgent(name)); t(() => api.spawnAgent({task: 'x', agent: name}));
      }
      o.join('\\n')`, s => {
      const lines = s.result.split("\n").filter(l => /err |ok /.test(l)).map(l => l.slice(l.search(/err |ok /)));
      expect(lines).toHaveLength(18);
      for (const l of lines) { expect(l).toStartWith("err "); expect(l).toContain("is on the deny list"); }
      expect(lines.slice(0, 9).map(l => l.replace("theirs", "nowhere")), "the same answer whether there is one or not").toEqual(lines.slice(9));
      expect(s.asked2).toBe("");
      expect(read(s.session.logPath)).not.toContain("TEXT-HIDDEN");
    });
    expect(read(jh(f.ws, "commands/theirs.md"))).toContain("TEXT-HIDDEN");
  });
  test("anAgentToRunAsIsRefusedWithTheReason", async () => {
    const f = folders();
    define(f.home, "hidmine", "x");
    expect(await refusal(resolve(f.home, f.ws, true, "hidmine", new DefinitionDeny({ deny: ["hidmine"] })))).toBe('agent "hidmine" is on the deny list (files.deny in ~/.jharness/settings.json), so it doesn\'t load');
    expect((await resolve(f.home, f.ws, true, "hidmine")).name).toBe("hidmine");
  });
});

// The original's SkillsTest has no test of a file that the list names; the canary suite asks for them too.
test("a skill's file on the deny list is neither listed nor read, by its path in the skill's folder or in the workspace", async () => {
  const f = folders();
  for (const [base, name] of [[f.home, "mine"], [f.ws, "theirs"]] as const) {
    put(base, `skills/${name}/SKILL.md`, "---\ndescription: d\n---\nbody\n");
    for (const n of ["ok.md", "a.key", "in/b.md", "in/ok.md"]) file(jh(base, "skills", name, n), "TEXT-" + n);
  }
  await session(f, [".jharness/skills/theirs/ok.md", "in/b.md"], TRY + `for (const n of ['mine', 'theirs']) { t(() => JSON.parse(api.skill(n)).files.join());
      for (const file of ['ok.md', 'a.key', 'in/b.md']) t(() => JSON.parse(api.skill(n, {file})).text); }
    o.join('\\n')`, s => {
    const no = (file: string): string => `err ${file} is on the deny list (secrets, keys and .git internals are off limits)`;
    expect(s.result).toContain(["ok SKILL.md,in/ok.md,ok.md", "ok TEXT-ok.md", no("a.key"), no("in/b.md"), "ok SKILL.md,in/ok.md", no("ok.md"), no("a.key"), no("in/b.md")].join("\n"));
  });
});

test("an exception for a skill's file takes nothing from the user's files.deny (spec 258)", async () => {
  const f = folders();
  define(f.ws, "rel", "x");
  for (const x of ["priv/x.md", "open/y.md"]) file(join(f.ws, ".jharness/skills/rel", x), "PRIV-TEXT\n");
  put(f.home, "protected-files", "*.md\n!SKILL.md\n!.jharness/skills/rel/priv/x.md\n!.jharness/skills/rel/open/y.md\n");
  await session(f, ["priv/x.md"], TRY + "t(() => JSON.parse(api.skill('rel')).files.join()); t(() => api.skill('rel', {file: 'priv/x.md'})); o.join('\\n')", s => {
    expect(s.result).toContain("ok SKILL.md,open/y.md");
    expect(s.model).not.toContain("PRIV-TEXT");
  });
});

test("a definition that files.deny and a line name is told by the first, which no line opens (spec 258)", async () => {
  const f = folders();
  define(f.home, "mine", "x");
  put(f.home, "protected-files", "mine*\n");
  await session(f, ["mine*"], "1", async s => { expect((await extensions(s.session, "commands")).errors.join()).toContain(USERS); });
});

test("the user is told which line of which file it is, and an exception by the path in the workspace opens a project's (spec 258)", async () => {
  const f = folders(), lines = (at: string, ...all: string[]): void => { put(f.home, at, all.join("\n") + "\n"); };
  define(f.home, "mine", "x");
  define(f.ws, "theirs", "x");
  define(f.ws, "open", "x");
  file(join(f.ws, ".jharness/skills/open/a.pem"));
  file(join(f.ws, ".jharness/skills/open/b.pem"));
  lines("protected-files", "# list", "mine*", "theirs*", "open*", "*.pem");
  lines(`projects/${projectFolder(f.ws)}/protected-files`, "!.jharness/*/open", "!.jharness/*/open.*", "!.jharness/skills/open/a.pem");
  await session(f, [], TRY + "t(() => JSON.parse(api.skill('open')).files.join()); o.join('\\n')", async s => {
    for (const [n, is] of [["mine", []], ["theirs", []], ["open", KINDS]] as const) expect(await loading(s, n), n).toEqual([...is]);
    const { errors } = await extensions(s.session, "commands");
    expect(errors.join("\n")).toContain("is on the deny list (line 2 of ~/.jharness/protected-files), so it doesn't load");
    expect(errors.join("\n")).toContain("(line 3 of ~/.jharness/protected-files)");
    expect(s.result).toContain("ok SKILL.md,a.pem");
    expect(s.result).not.toContain("b.pem");
  });
});

describe("a definition that a deny-listed link leads to", () => {
  const HIDDEN = "is hidden like the files on the deny list, so it doesn't load";
  const linkTo = (f: Folders, name: string, to: string): void => { symlinkSync(to, join(f.ws, name)); };
  test("doesn't load, whichever file of it is the one, and the agent hears nothing of the link", async () => {
    const f = folders();
    define(f.ws, "theirs", "TEXT-HIDDEN");
    define(f.ws, "fine", "shown");
    ["skills/theirs/SKILL.md", "commands/theirs.md", "functions/theirs.js", "agents/theirs"].forEach((p, i) => linkTo(f, `LINK${i}.key`, ".jharness/" + p));
    await session(f, [], TRY + `t(() => api.skills()); t(() => api.commands()); t(() => api.functions()); t(() => api.customAgents());
      t(() => api.saveFunction({name: 'theirs', description: 'd', code: 'function theirs() {}'})); t(() => api.deleteCommand('theirs')); o.join('\\n')`, async s => {
      expect(s.model).not.toContain("TEXT-HIDDEN");
      expect(s.model).not.toContain("LINK");
      expect(await loading(s, "fine")).toEqual(KINDS);
      expect(await loading(s, "theirs")).toEqual([]);
      expect(await Promise.all(KINDS.map(async k => JSON.stringify(await extensions(s.session, k)).includes(HIDDEN)))).toEqual([true, true, true, true]);
      expect(s.result).toContain("err the function theirs is on the deny list, so JHarness neither loads nor changes it");
      expect(s.result).toContain("err there is no command theirs");
    });
    expect(read(jh(f.ws, "commands/theirs.md"))).toContain("TEXT-HIDDEN");
  });
  test("goes when a link comes to it during the session, and a skill's file with it", async () => {
    const f = folders();
    define(f.ws, "theirs", "text");
    define(f.ws, "whole", "text");
    file(jh(f.ws, "skills/theirs/more.md"), "TEXT-MORE");
    await using s = await open({ tmp: f.tmp, trusted: true, prompter: new Asking().prompter, replies: [js("fn.theirs() + JSON.parse(api.skill('theirs')).files.join()"), "done",
      js("let f; try { f = fn.theirs(); } catch (e) { f = e.message; } f + JSON.parse(api.skill('theirs')).files.join()"), "done"] });
    await s.turn("go");
    expect(s.asked(1)).toContain("1SKILL.md,more.md");
    expect(await s.session.commands().then(c => [...c.commands.keys()])).toContain("theirs");
    expect(await loading({ ...s, model: "", result: "", asked2: "" }, "whole")).toContain("skills");
    ["functions/theirs.js", "skills/theirs/more.md", "commands/theirs.md", "skills/whole/SKILL.md"].forEach((p, i) => linkTo(f, `${i}.key`, ".jharness/" + p));
    // The functions of a block are those of its start, and the first call of this one waits for the walk.
    await s.loop.services.links!.fresh();
    s.loop.services.links!.changed();
    await s.loop.services.links!.fresh();
    await s.turn("again");
    expect(s.asked(3)).toContain("api.functions() lists the saved onesSKILL.md");
    expect(s.asked(3)).not.toContain("more.md");
    expect(await loading({ ...s, model: "", result: "", asked2: "" }, "whole")).not.toContain("skills");
    expect(await s.session.commands().then(c => [...c.commands.keys()])).not.toContain("theirs");
  });
  test("stays when the link leads to the folder of all of them, or to the user's own", async () => {
    const f = folders();
    define(f.home, "mine", "x");
    define(f.ws, "theirs", "x");
    KINDS.forEach((k, i) => linkTo(f, `${i}.key`, ".jharness/" + k));
    linkTo(f, "mine.key", jh(f.home, "skills/mine"));
    linkTo(f, "mine2.key", jh(f.home, "functions/mine.js"));
    // The user's own of the name of a hidden one of the project's.
    define(f.home, "both", "the user's");
    define(f.ws, "both", "the project's");
    linkTo(f, "both.key", ".jharness/functions/both.js");
    await session(f, [], "1", async s => {
      expect(JSON.stringify(await extensions(s.session, "functions"))).toContain("the user's");
      expect(await loading(s, "theirs")).toEqual(KINDS);
      expect(await loading(s, "mine")).toEqual(KINDS);
    });
  });
});

// Ours. In 0.0.5 a project's list turns the user's own definitions off, whether or not the project is trusted, and no message says whose list it was.
describe("whose list turns a definition off", () => {
  const PROJECTS = "is on the deny list (files.deny in the project's .jharness/settings.json), so it doesn't load";
  /** A session as the program opens it, with the settings files of the home and the project. */
  async function opened(f: Folders, users: string[], projects: string[], trusted: boolean, body: (s: Opened) => Promise<void>): Promise<void> {
    put(f.home, "settings.json", JSON.stringify({ files: { deny: users } }));
    put(f.ws, "settings.json", JSON.stringify({ files: { deny: projects } }));
    const { settings } = layered(f.home, f.ws, trusted);
    const session = await openSession({ home: f.home, workspace: f.ws, settings, trusted, engine: TEST_ENGINE, provider: (bus, origin) => ReplayProvider.ofReplies([js("1"), "done"], bus, origin) });
    try { await body({ session } as Opened); }
    finally { await session.close(); }
  }
  test("the user hears once that a project's list takes too long, and where it is", async () => {
    const f = folders(), said: string[] = [];
    await opened(f, [], Array.from({ length: 40 }, (_, i) => "a/" + "{?,*,/}".repeat(60) + `{\u00e9,z}${i}/**`), false, async ({ session }) => {
      session.bus.subscribe(e => { if (e.type === "session.log_notice") said.push(String(e.body["notice"])); });
      for (let i = 0; i < 20; i++) expect(session.files.hidden("a/" + "bcdefghi".repeat(30) + `/File${i}.java`)).toBe(true);
      await until("the notice", () => said.length > 0);
    });
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith(`files.deny in ${f.ws}/.jharness/settings.json takes too long to match.`);
  });
  test("a project's list leaves the user's own alone", async () => {
    const f = folders();
    define(f.home, "mine", "the user's");
    for (const trusted of [false, true]) for (const deny of [["*"], ["mine*"], ["*.md", "*.js", "*.json"], ["mine", "**/mine/**"]])
      await opened(f, [], deny, trusted, async s => expect(await loading(s as Ran, "mine"), `${trusted} ${deny.join()}`).toEqual(KINDS));
  }, 60_000);
  test("the user's list counts for both, and the project's for its own", async () => {
    const f = folders();
    for (const n of ["both", "ours", "theirs"]) { define(f.home, n + "home", "x"); define(f.ws, n + "ws", "x"); }
    await opened(f, ["both*", "ours*"], ["both*", "theirs*"], true, async s => {
      for (const n of ["bothhome", "bothws", "ourshome", "oursws", "theirsws"]) expect(await loading(s as Ran, n), n).toEqual([]);
      expect(await loading(s as Ran, "theirshome")).toEqual(KINDS);
      for (const kind of KINDS) {
        const { errors } = await extensions(s.session, kind), why = (n: string): string | undefined => errors.find(e => e.includes(n))?.replace(/^.*?: /, "");
        expect([why("bothhome"), why("bothws"), why("oursws"), why("theirsws")], kind).toEqual([USERS, USERS, USERS, PROJECTS]);
      }
    });
  });
  test("--agent says whose list it was", async () => {
    const f = folders();
    define(f.ws, "theirs", "x");
    define(f.home, "mine", "x");
    const run = async (name: string): Promise<string> => {
      const err = new Kept();
      expect(await program(["--home", f.home, "--cwd", f.ws, "--agent", name, "--replay", file(f.tmp + "/r.jsonl", '{"reply":"done"}'), "-p", "x"], { out: new Kept(), err, color: false, session: { engine: TEST_ENGINE } }), err.text).toBe(2);
      return err.text;
    };
    put(f.home, "settings.json", JSON.stringify({ files: { deny: ["mine"] } }));
    put(f.ws, "settings.json", JSON.stringify({ files: { deny: ["theirs"] } }));
    await TrustStore.load(f.home).record(f.ws, true);
    expect(await run("mine")).toContain(`agent "mine" ${USERS}`);
    expect(await run("theirs")).toContain(`agent "theirs" ${PROJECTS}`);
  });
});
