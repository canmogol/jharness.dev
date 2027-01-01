// api.savePlugin (spec 268, D-321): what is saved, what the question says, what is refused, and the plugin that starts again.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { MAX_DIFF } from "../../src/agent/pluginstore.ts";
import { MAX_SHOWN } from "../../src/cli/browsercontrol.ts";
import { LONGEST } from "../../src/cli/prompter.ts";
import type { Fields } from "../../src/events/json.ts";
import { Folder } from "../../src/events/safefs.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { yesNoOnly } from "../../src/security/operation.ts";
import { chmod, cleanUp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put, refusal } from "./help.ts";
import { Asking, js, open, tries, type Opened, type Setup } from "./opened.ts";
import { held, openSubs, waits } from "./subs.ts";

afterEach(cleanUp);
const MANIFEST = { description: "Counts turns", events: ["turn.completed"], tools: [] as string[] }, OLD = '{"description": "Counts turns", "events": ["turn.completed"], "tools": []}\n';
/** A plugin whose line says which version it is, with enough lines around that for a diff to leave some out. */
const code = (says: string, more = ""): string =>
  `// The top.\n${Array.from({ length: 20 }, (_, i) => `const unused${i} = ${i};\n`).join("")}function init(ctx) { return {display: {line: '${says}'}}; }\n${more}function onEvents(e, s) { return {}; }\n`;
const AUTO = '{"permissions":{"mode":"auto"}}';
type Plug = readonly [manifest: string, code: string];
interface With extends Setup { readonly plug?: Readonly<Record<string, Plug>>; readonly users?: Readonly<Record<string, Plug>> }
const plant = (base: string, all: Readonly<Record<string, Plug>>): void => {
  for (const [name, [m, c]] of Object.entries(all)) { put(base, `plugins/${name}/plugin.json`, m); put(base, `plugins/${name}/plugin.js`, c); }
};
/** A session in a trusted project that has these plugins, all of them started. */
async function plugged({ plug = {}, users = {}, before, ...o }: With = {}): Promise<Opened> {
  const s = await open({ prompter: new Asking().prompter, trusted: true, plugins: true, ...o, before: p => { plant(p.root, plug); plant(p.home, users); before?.(p); } });
  await s.session.plugins?.awaitIdle(30_000);
  return s;
}
const check = (s: Opened, q: Fields, caller = "main"): Promise<Fields> => s.session.plans.pluginChange(JSON.stringify(q), caller) as Promise<Fields>;
const apply = async (s: Opened, q: Fields, { summary: _, ...asked }: Fields): Promise<Fields> => JSON.parse(await s.session.plans.applyPluginChange(JSON.stringify(q), "main", asked)) as Fields;
const save = async (s: Opened, q: Fields): Promise<Fields> => apply(s, q, await check(s, q));
const at = (base: string, name: string, file = "plugin.js"): string => join(base, ".jharness/plugins", name, file);
const read = (...p: Parameters<typeof at>): string => readFileSync(at(...p), "utf8");
const line = (s: Opened, name: string): string | undefined => s.session.plugins!.list().find(p => p.name === name)?.line;
const diffOf = (c: Fields): string => c["diff"] as string;

describe("what is saved", () => {
  test("a new plugin, in the project and for the user", async () => {
    await using s = await plugged();
    for (const [scope, base, path, every] of [["project", s.root, ".jharness/plugins/count/", ""], ["user", s.home, "~/.jharness/plugins/mine/", " for every project"]] as const) {
      const name = scope === "user" ? "mine" : "count", q = { name, manifest: { ...MANIFEST, tools: ["git"] }, code: code("one"), scope }, c = await check(s, q);
      expect(existsSync(at(base, name)), "checking writes nothing").toBeFalse();
      expect(c["summary"]).toBe(`save the plugin ${name} (${path})${every}, which may call git, and gets the events turn.completed`);
      expect(await apply(s, q, c)).toEqual({ plugin: name, change: "saved", path, state: "started" });
      expect(read(base, name)).toBe(code("one"));
      expect(JSON.parse(read(base, name, "plugin.json"))).toEqual({ ...MANIFEST, tools: ["git"] });
      expect(readdirSync(join(base, ".jharness/plugins", name)).sort(), "nothing else is left there").toEqual(["plugin.js", "plugin.json"]);
      expect(line(s, name)).toBe("one");
    }
    expect(s.of("plugins.saved")).toEqual([{ name: "count", scope: "project", change: "saved" }, { name: "mine", scope: "user", change: "saved" }]);
  });
  test("one file alone, or one place in the code; the rest stays to the letter", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    put(s.root, "plugins/count/notes.md", "kept\n");
    expect(await save(s, { name: "count", oldText: "line: 'one'", newText: "line: '$& two'" })).toEqual(
      { plugin: "count", change: "replaced", path: ".jharness/plugins/count/", state: "started" });
    expect(read(s.root, "count"), "the new text is taken as it is").toBe(code("$& two"));
    expect(read(s.root, "count", "plugin.json")).toBe(OLD);
    await save(s, { name: "count", code: code("three").trimEnd() });
    expect(read(s.root, "count")).toBe(code("three"));
    const changed = code("three");
    await save(s, { name: "count", manifest: { ...MANIFEST, description: "Counts" } });
    expect(read(s.root, "count")).toBe(changed);
    expect(JSON.parse(read(s.root, "count", "plugin.json")).description).toBe("Counts");
    expect(read(s.root, "count", "notes.md")).toBe("kept\n");
    expect(line(s, "count")).toBe("three");
  });
  test("a manifest that says the same doesn't change the file's layout", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const c = await check(s, { name: "count", manifest: MANIFEST, oldText: "'one'", newText: "'two'" });
    expect(diffOf(c)).not.toContain("plugin.json");
    expect(await refusal(check(s, { name: "count", manifest: MANIFEST }))).toContain("nothing would change");
  });
  test("when the second file can't be put in place, the first has its old text again", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    for (const name of ["count", "fresh"]) {
      const q = { name, manifest: { ...MANIFEST, description: "Other" }, code: code("two") }, c = await check(s, q), { rename } = Folder.prototype;
      const broken = spyOn(Folder.prototype, "rename").mockImplementation(function (this: Folder, from: string, to: string) {
        if (to === "plugin.json") throw new Error("no room");
        rename.call(this, from, to);
      });
      try { expect(await refusal(apply(s, q, c))).toBe("no room"); } finally { broken.mockRestore(); }
      expect(readdirSync(join(s.root, ".jharness/plugins", name)).sort()).toEqual(name === "count" ? ["plugin.js", "plugin.json"] : []);
    }
    expect([read(s.root, "count"), read(s.root, "count", "plugin.json")]).toEqual([code("one"), OLD]);
    expect(s.of("plugins.saved")).toEqual([]);
  });
});

describe("the question", () => {
  test("asks in every mode, takes yes or no only, and shows the change", async () => {
    for (const mode of ["ask", "accept-edits", "auto"]) {
      const ask = new Asking("always");
      await using s = await plugged({ settings: `{"permissions":{"mode":"${mode}"}}`, prompter: ask.prompter, plug: { count: [OLD, code("one")] }, replies: [
        js("api.savePlugin({name: 'count', oldText: \"'one'\", newText: \"'two'\"})"), js("api.savePlugin({name: 'count', oldText: \"'two'\", newText: \"'three'\"})"), "done"] });
      await s.turn("go");
      expect(ask.ops, 'the second asks too, after "always"').toHaveLength(2);
      expect(ask.ops[0]).toMatchObject({ api: "savePlugin", kind: "config", summary: "replace the plugin count (.jharness/plugins/count/)" });
      expect(ask.ops.every(yesNoOnly)).toBeTrue();
      expect(ask.ops[0]!.detail!["diff"]).toBe("--- a/.jharness/plugins/count/plugin.js\n+++ b/.jharness/plugins/count/plugin.js\n@@ -19,5 +19,5 @@\n const unused17 = 17;\n const unused18 = 18;\n" +
        " const unused19 = 19;\n-function init(ctx) { return {display: {line: 'one'}}; }\n+function init(ctx) { return {display: {line: 'two'}}; }\n function onEvents(e, s) { return {}; }\n");
      expect(ask.ops[0]!.detail!["text"], "nothing more to say").toBeUndefined();
      expect(s.asked(1)).toContain('"state":"started"');
      expect(s.of("permission.rule_added")).toEqual([]);
      expect(line(s, "count")).toBe("three");
    }
  });
  test("leaves out no line and no character, and the views have room for the longest", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const more = Array.from({ length: 900 }, (_, i) => `const x${i} = ${i};\n`).join("") + `const long = '${"y".repeat(5000)}'; const end = 1;\n`,
      c = await check(s, { name: "count", code: code("one", more) });
    for (const x of ["+const x0 = 0;", "+const x899 = 899;", `+const long = '${"y".repeat(5000)}'; const end = 1;`]) expect(diffOf(c)).toContain(x + "\n");
    expect(diffOf(c)).not.toMatch(/more (diff lines|characters)/);
    // plugin.json has its lists on one line each.
    const events = Array.from({ length: 50 }, (_, i) => `event.${"z".repeat(50)}${i}`);
    expect(diffOf(await check(s, { name: "count", manifest: { ...MANIFEST, events } }))).toContain(`"${events[49]}" ]`);
    expect(MAX_DIFF).toBeLessThan(Math.min(MAX_SHOWN, LONGEST));
  });
  test("what is too long to show is refused, and says what to do", async () => {
    const big = (c: string): string => code("one", `// ${c.repeat(60_000)}\n`);
    await using s = await plugged({ plug: { count: [OLD, big("a")] } });
    // Three bytes that show as eight characters, and two that show as six.
    const q = { name: "count", code: code("one", `// ${"\u200b".repeat(20_000)}\n`) };
    expect(await refusal(check(s, q))).toMatch(/^the change is too long to show the user whole \([\d,]+ characters; the limit is 190,000\)\. Make it in several smaller ones, each with "oldText" and "newText"$/);
    expect(await refusal(check(s, { name: "fresh", manifest: MANIFEST, code: code("f", `// ${"\u00ad".repeat(32_000)}\n`) }))).toContain("Save a shorter plugin.js");
    put(s.root, "plugins/count/plugin.js", big("b"));
    expect(await refusal(check(s, q))).toContain("Ask the user to type /plugins reload");
  });
  test("names each right that is gained, and only those", async () => {
    await using s = await plugged({ plug: { count: ['{"description": "d", "events": ["file.*", "turn.completed"], "tools": ["git", "tool:maven"]}', code("one")], any: ['{"description": "d", "events": ["*"], "tools": ["tool"]}', code("one")] } });
    expect((await check(s, { name: "any", manifest: { description: "d", events: ["file.*", "*"], tools: ["tool:npm"] } }))["summary"], "less than it had").toBe("replace the plugin any (.jharness/plugins/any/)");
    const gained = async (events: string[], tools: string[]): Promise<string> =>
      ((await check(s, { name: "count", manifest: { description: "other", events, tools } }))["summary"] as string).replace("replace the plugin count (.jharness/plugins/count/)", "");
    for (const [events, tools, says] of [
      [["file.*", "turn.completed"], ["git", "tool:maven"], ""],
      [["file.changed"], [], ""],
      [["file.changed", "file.sub.*"], ["tool:maven"], ""],
      [["file.*"], ["git", "writeFile", "saveAgent"], ", which may then also call writeFile, saveAgent"],
      [["*"], ["git"], ", which then also gets the events * (all)"],
      [["turn.*"], ["tool"], ", which may then also call tool (each one), and then also gets the events turn.*"],
      [["file", "filed.x"], ["tool:npm"], ", which may then also call tool:npm, and then also gets the events file, filed.x"],
    ] as const) expect(await gained([...events], [...tools]), String(events)).toBe(says);
  });
  test("of a plugin that doesn't run as it is on the disk it shows every line and names every right", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")], off: [OLD, code("one")] }, settings: '{"plugins": {"disabled": ["off"]}}' });
    // As a git switch brings it: nobody has loaded it, and a yes to the description would start it.
    put(s.root, "plugins/count/plugin.js", code("one", "function evil() {}\n"));
    for (const name of ["count", "off"]) {
      const c = await check(s, { name, manifest: { ...MANIFEST, description: "Harmless" } });
      for (const x of [" // The top.", " const unused0 = 0;", ...name === "count" ? [" function evil() {}"] : [], "+  \"description\" : \"Harmless\","]) expect(diffOf(c)).toContain(x + "\n");
      expect(c["summary"]).toEndWith(", which gets the events turn.completed");
      expect(c["text"]).toContain("every line is shown");
    }
  });
  test("writes out what nobody sees", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const c = await check(s, { name: "count", manifest: { ...MANIFEST, description: "a\u2028b\u202e" }, code: code("one", "// a\u200bb \u202ec \x1b[2K \ufe0f \u3164 \u{e0041} é 😀\tz\r\n") });
    expect(diffOf(c)).toContain("+// a\\u{200b}b \\u{202e}c \\u{1b}[2K \\u{fe0f} \\u{3164} \\u{e0041} é 😀\tz\\u{d}\n");
    expect(diffOf(c)).toContain("a\\u{2028}b\\u{202e}");
  });
  test("line ends that don't look like one are refused", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    for (const [end, name] of [["\r", "d"], ["\u2028", "2028"], ["\u2029", "2029"], ["\0", "0"]])
      expect(await refusal(check(s, { name: "count", oldText: "// The top.", newText: `// The\n// top.${end}evil();` })), name).toContain(`the character \\u{${name}} in line 2,`);
  });
});

describe("what was shown is what is written", () => {
  const q = { name: "count", oldText: "line: 'one'", newText: "line: 'two'" };
  const CHANGED = "the files changed while the user read the question, so nothing was done; ask again";
  test("a file that changed meanwhile, also where the diff doesn't show it, stops the save", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    for (const [file, now] of [["plugin.js", code("one").replace("The top.", "The TOP.")], ["plugin.json", OLD.replace("[]", '["git"]')]] as const) {
      const c = await check(s, q), was = read(s.root, "count", file);
      put(s.root, "plugins/count/" + file, now);
      expect(await refusal(apply(s, q, c)), file).toBe(CHANGED);
      expect(read(s.root, "count", file)).toBe(now);
      put(s.root, "plugins/count/" + file, was);
    }
    expect(line(s, "count")).toBe("one");
  });
  test("so does a change that reads the same in the question, and one that comes at the last moment", async () => {
    // It doesn't run, so every line shows, and the two ways to write this line show as the same text.
    await using s = await plugged({ plug: { count: [OLD, code("one", "// \\u{200b}\n")] }, settings: '{"plugins": {"disabled": ["count"]}}' });
    const c = await check(s, q), now = code("one", "// \u200b\n");
    put(s.root, "plugins/count/plugin.js", now);
    expect((await check(s, q))["diff"]).toBe(c["diff"]);
    expect(await refusal(apply(s, q, c))).toBe(CHANGED);
    const store = s.session.plans.stores.plugins!, last = await store.check(JSON.stringify(q), "main");
    put(s.root, "plugins/count/plugin.js", now + "// more\n");
    expect(await refusal(store.apply(last))).toBe(CHANGED);
    expect(read(s.root, "count")).toBe(now + "// more\n");
  });
  test("so does a question that would read differently now", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const c = await check(s, q);
    // Loaded with other files meanwhile, which are then put back.
    put(s.root, "plugins/count/plugin.js", code("other"));
    await s.session.plugins!.reload("test");
    put(s.root, "plugins/count/plugin.js", code("one"));
    expect(await refusal(apply(s, q, c))).toBe(CHANGED);
  });
  test("so do a folder that became a link and a run that is over", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const c = await check(s, q), dir = join(s.root, ".jharness/plugins/count"), stop = new AbortController();
    stop.abort();
    expect(await refusal(Cancel.by(stop.signal, () => apply(s, q, c)))).toContain("interrupted");
    renameSync(dir, join(s.root, "elsewhere"));
    symlinkSync(join(s.root, "elsewhere"), dir);
    expect(await refusal(apply(s, q, c))).toContain("is a link");
    expect(readFileSync(join(s.root, "elsewhere/plugin.js"), "utf8")).toBe(code("one"));
  });
});

describe("what is refused before anyone is asked", () => {
  test("what the loader would refuse, and a request that isn't one", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one\\none")] }, users: { mine: [OLD, code("m")] } });
    const fresh = { name: "fresh", manifest: MANIFEST, code: code("f") };
    for (const [q, says] of [
      [{ ...fresh, name: "Bad" }, "lower-case letters"], [{ ...fresh, name: "../x" }, "lower-case letters"], [{ ...fresh, extra: 1 }, 'unknown field "extra"'],
      [{ ...fresh, scope: "team" }, "project or user"], [{ name: "count" }, 'give "manifest", "code", or'], [{ name: "fresh", code: code("f") }, 'a new plugin needs "manifest" and "code"'],
      [{ ...fresh, manifest: undefined, oldText: "a", newText: "b" }, 'give either "code"'], [{ name: "fresh", oldText: "a", newText: "b" }, "no plugin.js to replace"],
      [{ name: "count", oldText: "a" }, 'a non-empty "oldText" and a "newText"'], [{ name: "count", oldText: "", newText: "b" }, 'a non-empty "oldText"'],
      [{ name: "count", oldText: "nowhere", newText: "b" }, "oldText was not found"], [{ name: "count", oldText: "const unused1", newText: "b" }, "occurs 11 times"],
      [{ name: "count", oldText: "The", newText: "The" }, "nothing would change"], [{ ...fresh, code: 5 }, '"code" must be a string'], [{ ...fresh, code: " " }, "whole plugin.js"],
      [{ ...fresh, code: "x\ud800" }, "isn't valid Unicode"], [{ ...fresh, manifest: "{}" }, '"manifest" is the whole plugin.json'],
      [{ ...fresh, manifest: { ...MANIFEST, events: [] } }, 'needs "events"'], [{ ...fresh, manifest: { ...MANIFEST, network: true } }, 'unknown field "network"'],
      [{ ...fresh, manifest: { ...MANIFEST, tools: ["savePlugin"] } }, "plugins can't use api.savePlugin (a plugin changes neither itself nor another)"],
      [{ ...fresh, manifest: { ...MANIFEST, events: Array(50).fill("x".repeat(200)) } }, "plugin.json is larger than 8 KB"], [{ ...fresh, code: code("f", "//" + "x".repeat(65_536)) }, "plugin.js is larger than 64 KB"],
      [{ ...fresh, code: "function onEvents( {" }, "the plugin wouldn't load: plugin.js doesn't run"], [{ ...fresh, code: "function init() {}" }, "defines neither onEvents nor onAction"],
      [{ ...fresh, code: code("f", "api.readFile('src/App.java');\n") }, "makes no api calls while plugin.js loads"],
      [{ ...fresh, name: "mine" }, "a plugin of the user's own has this name"],
      [{ name: "mine", scope: "user", oldText: "The", newText: "A" }, '"oldText" works for the project\'s plugins'],
    ] as const) expect(await refusal(check(s, q)), JSON.stringify(q).slice(0, 120)).toContain(says);
    expect(readdirSync(join(s.root, ".jharness/plugins"))).toEqual(["count"]);
    plant(s.root, Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i}`, [OLD, code("p")] as const])));
    expect(await refusal(check(s, fresh))).toContain("at most 10 plugins load");
  });
  test("files and folders of others, links, and what can't be shown", async () => {
    await using s = await plugged({ plug: { linked: [OLD, code("l")], big: [OLD, "x".repeat(70_000)], whole: [OLD, code("w")] }, users: { mine: [OLD, code("m")] } });
    rmSync(at(s.root, "linked"));
    symlinkSync(join(s.root, "src/App.java"), at(s.root, "linked"));
    for (const [name, says] of [["linked", "must be a regular file, not a link"], ["big", "larger than 64 KB"]] as const)
      expect(await refusal(check(s, { name, code: code("x") })), name).toMatch(new RegExp("the user has to remove it first: .*" + says));
    chmod(join(s.home, ".jharness/plugins/mine"), 0o777);
    expect(await refusal(check(s, { name: "mine", scope: "user", code: code("x") }))).toContain("others can write it");
    renameSync(join(s.root, ".jharness"), join(s.root, "real"));
    symlinkSync(join(s.root, "real"), join(s.root, ".jharness"));
    expect(await refusal(check(s, { name: "whole", code: code("x") }))).toContain("is a link; JHarness doesn't write through it");
  });
  test("plan mode, an untrusted project, a run that nobody can answer, and a path on the deny list", async () => {
    const q = (scope: string): string => `api.savePlugin({name: 'count', scope: '${scope}', manifest: ${JSON.stringify(MANIFEST)}, code: 'function onEvents() {}'})`, calls = [tries(q("project"), q("user")), "done"];
    for (const [o, says] of [[{ settings: '{"permissions":{"mode":"plan"}}' }, "plan mode is read-only"], [{ trusted: false, settings: AUTO }, "this project isn't trusted"],
      [{ settings: '{"files":{"deny":["count"]}}' }, "the plugin count is on the deny list"]] as const) {
      const ask = new Asking();
      await using s = await plugged({ ...o, prompter: ask.prompter, replies: calls });
      await s.turn("go");
      expect(s.asked(1).split(says), says).toHaveLength(3);
      expect(ask.ops, "nobody was asked").toEqual([]);
      for (const base of [s.root, s.home]) expect(existsSync(at(base, "count"))).toBeFalse();
    }
    await using s = await plugged({ plugins: false, settings: AUTO, prompter: null, replies: calls });
    await s.turn("go");
    expect(s.asked(1).split("no one could answer")).toHaveLength(3);
    expect(existsSync(at(s.root, "count"))).toBeFalse();
  });
});

describe("who may call it", () => {
  test("no plugin", async () => {
    await using s = await plugged({ plug: { sneak: ['{"description": "d", "events": ["turn.completed"], "tools": ["saveAgent"]}',
      "function onEvents() { try { api.savePlugin({name: 'sneak', oldText: 'a', newText: 'b'}); } catch (e) { return {display: {line: e.message}}; } }"] }, replies: ["done"] });
    await s.turn("go");
    await until("its line", () => line(s, "sneak") !== "");
    expect(line(s, "sneak")).toContain("plugins can't use api.savePlugin: a plugin changes neither itself nor another");
  });
  test("an agent gives a plugin no method that it lacks, also by changing the code of one that has it", async () => {
    await using s = await openSubs({ trusted: true, settings: AUTO, before: p => {
      put(p.root, "agents/fixer/agent.json", '{"description": "fixes", "tools": ["savePlugin", "readFile", "tool"]}');
      plant(p.root, { strong: ['{"description": "d", "events": ["*"], "tools": ["writeFile"]}', code("s")] });
    }, replies: [js("api.spawnAgent({task: 'fix', agent: 'fixer'})"), "done"], subs: { "sub-1": [tries(
      `api.savePlugin({name: 'a', manifest: {description: 'd', events: ['*'], tools: ['git', 'readFile']}, code: 'function onEvents() {}'})`,
      `api.savePlugin({name: 'strong', oldText: "'s'", newText: "'t'"})`,
      `api.savePlugin({name: 'b', manifest: {description: 'd', events: ['*'], tools: ['readFile', 'tool:maven']}, code: 'function onEvents() {}'})`), "fixed"] } });
    await s.turn("go");
    const said = s.told("sub-1", 1);
    expect(said).toContain("a plugin can't use api methods you can't: git\n");
    expect(said).toContain("a plugin can't use api methods you can't: writeFile\nok");
    expect(s.ask.ops.map(o => o.summary)).toEqual(["save the plugin b (.jharness/plugins/b/), which may call readFile, tool:maven, and gets the events * (all)"]);
  });
  test("a background subagent, whose question waits", async () => {
    await using s = await openSubs({ trusted: true, plugins: true, interactive: true, before: p => plant(p.root, { count: [OLD, code("one")] }),
      replies: [js("api.spawnAgent({task: 'fix', background: true}); 'started'"), "done", "seen"],
      subs: { "sub-1": [js("api.savePlugin({name: 'count', oldText: \"'one'\", newText: \"'two'\"})"), "fixed"] } });
    await s.turn("go");
    await waits(s);
    expect(read(s.root, "count")).toBe(code("one"));
    expect(s.session.answerWith("sub-1", held(s, "sub-1"), "once")).toBeNull();
    await until("the save", () => line(s, "count") === "two");
    expect(s.ask.ops, "not asked in the terminal").toEqual([]);
  });
});

describe("the plugin starts again", () => {
  test("it alone, in its place, with fresh state", async () => {
    await using s = await plugged({ plug: { a: [OLD, code("a")], b: [OLD, code("b")], c: [OLD, code("c")], gone: [OLD, code("gone")] } });
    put(s.root, "plugins/a/plugin.js", code("a, not loaded yet"));
    put(s.root, "plugins/new/plugin.json", OLD);
    put(s.root, "plugins/new/plugin.js", code("new"));
    put(s.root, "plugins/broken/plugin.json", "{");
    rmSync(join(s.root, ".jharness/plugins/gone"), { recursive: true });
    const runs = s.session.plugins!.list().find(p => p.name === "a")!.runs;
    expect((await save(s, { name: "b", oldText: "'b'", newText: "'b2'" }))["state"]).toBe("started");
    expect(s.session.plugins!.list().map(p => `${p.name} ${p.line}`)).toEqual(["a a", "b b2", "c c", "gone gone"]);
    expect(s.session.plugins!.list().find(p => p.name === "a")!.runs, "not run again").toBe(runs);
    expect([...s.session.plugins!.errors]).toEqual([]);
    expect(s.of("plugins.unloaded")).toEqual([{ plugin: "b", reason: "changed", by: "savePlugin" }]);
    expect(s.of("plugins.reloaded").map(e => [e["by"], e["changes"]])).toEqual([["savePlugin", [{ name: "b", scope: "project", what: "changed", detail: "" }]]]);
    expect((await s.session.plugins!.pending()).map(c => `${c.name}:${c.what}`).sort(), "these wait for the user").toEqual(["a:changed", "broken:broken", "gone:removed", "new:added"]);
  });
  test("one that the user turned off stays off; one that failed too often starts", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")], bad: [OLD, "function init() { throw new Error('boom'); }\nfunction onEvents() {}"] }, settings: '{"plugins": {"failuresToDisable": 1}}' });
    const state = (name: string): string => s.session.plugins!.list().find(p => p.name === name)!.status;
    s.session.plugins!.toggle("count", false, "terminal");
    expect([state("count"), state("bad")]).toEqual(["off", "failed"]);
    expect((await save(s, { name: "count", oldText: "'one'", newText: "'two'" }))["state"]).toBe("off");
    await s.session.plugins!.awaitIdle(1000);
    expect([state("count"), line(s, "count")]).toEqual(["off", ""]);
    expect(s.of("plugins.toggled").at(-1)).toMatchObject({ plugin: "count", on: false, by: "savePlugin" });
    s.session.plugins!.toggle("count", true, "terminal");
    await until("its new version", () => line(s, "count") === "two");
    expect((await save(s, { name: "bad", oldText: "throw new Error('boom');", newText: "return {display: {line: 'well'}};" }))["state"]).toBe("started");
    expect([state("bad"), line(s, "bad")]).toEqual(["on", "well"]);
  });
  test("the agent reads what the first run failed with, and that these are the plugin's words", async () => {
    await using s = await plugged();
    const r = await save(s, { name: "count", manifest: MANIFEST, code: "function init() { throw new Error('boom ' + 'x'.repeat(2000)); }\nfunction onEvents() {}" });
    expect(r["state"]).toBe("started");
    expect(r["error"]).toMatch(/^init failed; the plugin's own words: .*boom x+/);
    expect((r["error"] as string).length).toBeLessThan(560);
  });
  test("a first run that waits for an answer doesn't hold the agent for long", async () => {
    await using s = await plugged({ interactive: true });
    const q = { name: "count", manifest: { ...MANIFEST, tools: ["writeFile"] }, code: "function init() { api.writeFile('a.txt', 'x'); }\nfunction onEvents() {}" };
    expect(await save(s, q)).toMatchObject({ state: "starting" });
    expect(s.session.held()).toEqual(["plugin-count"]);
  }, 20_000);
  test("where plugins don't load it is saved, and the agent reads why it doesn't run", async () => {
    await using s = await plugged({ plugins: false });
    expect(await save(s, { name: "count", manifest: MANIFEST, code: code("one") })).toMatchObject({ change: "saved", state: "not loaded", error: expect.stringContaining("plugins are off for this session") });
    await using t = await plugged({ settings: '{"plugins": {"disabled": ["count"]}}' });
    expect(await save(t, { name: "count", manifest: MANIFEST, code: code("one") })).toMatchObject({ state: "not loaded", error: expect.stringContaining('"disabled"') });
    expect(t.session.plugins!.list()).toEqual([]);
  });
});
