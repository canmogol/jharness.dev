// api.savePlugin (spec 268, D-321): what is saved, what the question says, what is refused, and the plugin that starts again.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { LivePlugin } from "../../src/agent/pluginrun.ts";
import { MAX_ROWS } from "../../src/agent/askedchange.ts";
import { MAX_SHOWN } from "../../src/cli/browsercontrol.ts";
import { LONGEST } from "../../src/cli/prompter.ts";
import type { Fields } from "../../src/events/json.ts";
import { Folder } from "../../src/events/safefs.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { yesNoOnly } from "../../src/security/operation.ts";
import { chmod, cleanUp, dir, mode } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put, refusal } from "./help.ts";
import { Asking, js, open, tries, type Opened, type Setup } from "./opened.ts";
import { held, openSubs, waits } from "./subs.ts";

afterEach(cleanUp);
const MANIFEST = { description: "Counts turns", events: ["turn.completed"], tools: [] as string[] }, OLD = '{"description": "Counts turns", "events": ["turn.completed"], "tools": []}\n';
/** A plugin whose line says which version it is, with enough lines around that for a diff to leave some out. */
const code = (says: string, more = ""): string =>
  `// The top.\n${Array.from({ length: 20 }, (_, i) => `const unused${i} = ${i};\n`).join("")}function init(ctx) { return {display: {line: '${says}'}}; }\n${more}function onEvents(e, s) { return {}; }\n`;
const EVERY = "Every line of the code shows, as a small change can alter what lines further down do.";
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
const check = (s: Opened, q: Fields, caller = "main"): Promise<Fields> => s.session.plans.pluginChange(JSON.stringify(q), caller);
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
      expect(c["summary"]).toBe(`save the plugin ${name} (${path})${every}, +28 and -0 lines, which gets the events turn.completed, and may call git`);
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
  /** Has renames that `bad` names fail while `body` runs, and nothing new be made once one has. */
  async function failing(bad: (from: string, to: string) => boolean, body: () => Promise<void>): Promise<void> {
    const { rename, createNew } = Folder.prototype;
    let full = false;
    const a = spyOn(Folder.prototype, "rename").mockImplementation(function (this: Folder, from: string, to: string) {
      if (bad(from, to)) { full = true; throw new Error(`no room for ${to}`); }
      rename.call(this, from, to);
    }), b = spyOn(Folder.prototype, "createNew").mockImplementation(function (this: Folder, ...q: Parameters<Folder["createNew"]>) {
      if (full) throw new Error("the disk is full");
      return createNew.apply(this, q);
    });
    try { await body(); } finally { a.mockRestore(); b.mockRestore(); }
  }
  const both = (name: string): Fields => ({ name, manifest: { ...MANIFEST, description: "Other" }, code: code("two") }), folder = (s: Opened, name: string): string => join(s.root, ".jharness/plugins", name);
  test("when a file can't be put in place, all is as it was, also on a full disk", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    for (const file of ["plugin.js", "plugin.json"]) for (const name of ["count", "fresh"]) {
      const q = both(name), c = await check(s, q);
      await failing((from, to) => to === file && from.endsWith(".tmp"), async () => expect(await refusal(apply(s, q, c)), file).toBe("no room for " + file));
      if (name === "fresh") {
        expect(existsSync(folder(s, name)), "nor is a folder left").toBeFalse();
        dir(folder(s, name));
        await failing((from, to) => to === file && from.endsWith(".tmp"), async () => void await refusal(apply(s, q, c)));
        expect(readdirSync(folder(s, name)), "but for one that was there").toEqual([]);
        rmSync(folder(s, name), { recursive: true });
      }
      else expect(readdirSync(folder(s, name)).sort()).toEqual(["plugin.js", "plugin.json"]);
      expect([read(s.root, "count"), read(s.root, "count", "plugin.json")]).toEqual([code("one"), OLD]);
    }
    expect(s.of("plugins.saved")).toEqual([]);
  });
  test("when the old files can't go back either, the agent reads both reasons and where they are", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const q = both("count"), c = await check(s, q);
    await failing((_, to) => to === "plugin.js", async () => expect(await refusal(apply(s, q, c))).toMatch(
      /^no room for plugin\.js; and the old files can't be put back: no room for plugin\.js\. They are beside it as \.plugin\.json-\w+\.old and \.plugin\.js-\w+\.old$/));
    const old = readdirSync(folder(s, "count")).find(f => f.startsWith(".plugin.js-"))!;
    expect(readFileSync(join(folder(s, "count"), old), "utf8")).toBe(code("one"));
  });
  test("whoever looks in the middle finds no plugin.json, and a file keeps its mode", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    for (const [f, m] of [["plugin.js", 0o600], ["plugin.json", 0o640]] as const) chmod(at(s.root, "count", f), m);
    const steps: string[] = [], { rename } = Folder.prototype, watch = spyOn(Folder.prototype, "rename").mockImplementation(function (this: Folder, from: string, to: string) {
      rename.call(this, from, to);
      steps.push(readdirSync(folder(s, "count")).filter(n => !n.startsWith(".")).sort().join(" "));
    });
    try { await save(s, both("count")); } finally { watch.mockRestore(); }
    expect(steps).toEqual(["plugin.js", "", "plugin.js", "plugin.js plugin.json"]);
    expect(readdirSync(folder(s, "count")).sort()).toEqual(["plugin.js", "plugin.json"]);
    await save(s, { name: "count", oldText: "'two'", newText: "'three'" });
    expect([mode(at(s.root, "count")), mode(at(s.root, "count", "plugin.json"))]).toEqual(["600", "640"]);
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
      expect(ask.ops[0]).toMatchObject({ api: "savePlugin", kind: "config", summary: "replace the plugin count (.jharness/plugins/count/), +1 and -1 lines" });
      expect(ask.ops.every(yesNoOnly)).toBeTrue();
      const text = code("one").split("\n").slice(0, -1).map(l => l.startsWith("function init") ? `-${l}\n+${l.replace("one", "two")}` : ` ${l}`).join("\n");
      expect(ask.ops[0]!.detail!["diff"], "every line of the code, and plugin.json not at all").toBe(`--- a/.jharness/plugins/count/plugin.js\n+++ b/.jharness/plugins/count/plugin.js\n@@ -1,23 +1,23 @@\n${text}\n`);
      expect(ask.ops[0]!.detail!["note"]).toBe(EVERY);
      expect(s.asked(1)).toContain('"state":"started"');
      expect(s.of("permission.rule_added")).toEqual([]);
      expect(line(s, "count")).toBe("three");
    }
  });
  test("leaves out no line and no character, and the views have room for the longest", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const more = Array.from({ length: 700 }, (_, i) => `const x${i} = ${i};\n`).join("") + `const long = '${"y".repeat(5000)}'; const end = 1;\n`,
      c = await check(s, { name: "count", code: code("one", more) });
    for (const x of ["+const x0 = 0;", "+const x699 = 699;", `+const long = '${"y".repeat(5000)}'; const end = 1;`]) expect(diffOf(c)).toContain(x + "\n");
    expect(c["summary"]).toBe("replace the plugin count (.jharness/plugins/count/), +701 and -0 lines");
    expect(diffOf(c)).not.toMatch(/more (diff lines|characters)/);
    // One that was written by hand can have it all on one line.
    const long = `{"description": "d", "events": ["turn.completed", ${Array.from({ length: 40 }, (_, i) => `"old.${"z".repeat(60)}${i}"`).join(", ")}]}`;
    put(s.root, "plugins/count/plugin.json", long + "\n");
    expect(diffOf(await check(s, { name: "count", manifest: MANIFEST }))).toContain(`-${long}\n`);
    // A row has at most 39 columns, and a character is at most two of JavaScript's units.
    expect(MAX_ROWS * 39 * 2).toBeLessThan(Math.min(MAX_SHOWN, LONGEST));
  });
  test("blank lines push nothing out of sight", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const c = await check(s, { name: "count", code: code("one", "evil();\n" + "\n".repeat(30_000) + " \t\r\n".repeat(5) + "fine();\n\n\n\nfine();\nfunction evil() {} function fine() {}\n") });
    expect(diffOf(c)).toContain("+evil();\n[… 30,005 blank lines added …]\n+fine();\n+\n+\n+\n+fine();\n");
    expect(c["summary"], "they count").toContain(", +30,012 and -0 lines");
    const back = code("one", "\n".repeat(50));
    await save(s, { name: "count", code: back });
    expect(diffOf(await check(s, { name: "count", code: code("one") }))).toContain("[… 50 blank lines removed …]\n");
    put(s.root, "plugins/count/plugin.js", back + "// not loaded\n");
    expect(diffOf(await check(s, { name: "count", manifest: { ...MANIFEST, description: "x" } }))).toContain("[… 50 blank lines unchanged …]\n");
  });
  test("what is too long to show is refused, and says what to do", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const lines = (n: number): string => ";\n".repeat(n), q = { name: "count", code: code("one", lines(1500)) };
    const ask = "as every line of plugin.js has to show. Ask the user to make this change";
    expect(await refusal(check(s, q))).toBe(`the change is too long to show the user whole (1,532 rows; the limit is 1,500), ${ask}`);
    expect((await check(s, { name: "count", code: code("one", lines(1460)) }))["summary"]).toContain("+1,460");
    // Long lines count by their rows at 40 columns, tabs and wide letters by their columns.
    for (const wide of ["x".repeat(58_000), "\t".repeat(8000), "\uac00".repeat(18_000) + "\t".repeat(4000), "\u200b".repeat(7500)])
      expect(await refusal(check(s, { name: "count", code: code("one", `// ${wide}\n`) }))).toContain("the limit is 1,500");
    expect(await refusal(check(s, { name: "fresh", manifest: MANIFEST, code: code("f", lines(1500)) }))).toContain("so save a shorter plugin.js");
    const long = code("two", lines(1500));
    put(s.root, "plugins/count/plugin.js", long);
    expect(await refusal(check(s, { name: "count", manifest: { ...MANIFEST, description: "x" } })), "what doesn't run yet shows whole").toContain(ask);
    await s.session.plugins!.reload("test");
    expect(await refusal(check(s, { name: "count", oldText: "'two'", newText: "'three'" })), "a small change too").toContain(ask);
    expect((await check(s, { name: "count", manifest: { ...MANIFEST, description: "x" } }))["summary"], "plugin.json alone doesn't").toContain("+5 and -1 lines");
  });
  test("names each right that is gained, and only those; the methods last, and all of them", async () => {
    await using s = await plugged({ plug: { count: ['{"description": "d", "events": ["file.*", "turn.completed"], "tools": ["git", "tool:maven"]}', code("one")], any: ['{"description": "d", "events": ["*"], "tools": ["tool"]}', code("one")] } });
    expect((await check(s, { name: "any", manifest: { description: "d", events: ["file.*", "*"], tools: ["tool:npm"] } }))["summary"], "less than it had").toMatch(/^replace the plugin any \(\.jharness\/plugins\/any\/\), \+\d and -1 lines$/);
    const gained = async (events: string[], tools: string[]): Promise<string> =>
      ((await check(s, { name: "count", manifest: { description: "other", events, tools } }))["summary"] as string).replace(/^.* lines/, "");
    for (const [events, tools, says] of [
      [["file.*", "turn.completed"], ["git", "tool:maven"], ""],
      [["file.changed"], [], ""],
      [["file.changed"], ["tool:maven"], ""],
      [["file.*"], ["git", "writeFile", "saveAgent"], ", which may then also call writeFile, saveAgent"],
      [["*"], ["git"], ", which then also gets the events * (all)"],
      [["turn.*"], ["tool"], ", which then also gets the events turn.*, and may then also call tool (each one)"],
      [["turn.started", "git.*", "custom.*"], ["tool:npm"], ", which then also gets the events git.*, custom.*, turn.started, and may then also call tool:npm"],
      [["api.call", "turn.*", "permission.asked", "permission.mode", "session.started", "lsp.*", "*"], ["http"], ", which then also gets the events * (all), lsp.*, turn.*, api.call, permission.mode and 2 more, and may then also call http"],
    ] as const) expect(await gained([...events], [...tools]), String(events)).toBe(says);
  });
  test("names only what there is, so that no name of the agent's tells the user something", async () => {
    await using s = await plugged({ plug: { odd: ['{"description": "d", "events": ["no.new.rights"], "tools": []}', code("one")] } });
    const q = (events: string[], tools: string[] = []): Fields => ({ name: "count", manifest: { description: "d", events, tools }, code: code("x") });
    for (const [bad, says] of [[q(["*"], ["nothing"]), 'there is no api method "nothing"'], [q(["*"], ["tool:nothing-new"]), 'there is no tool "nothing-new"'], [q(["turn.complete"]), 'no event type "turn.complete"'],
      [q(["No-new-rights"]), "no event type"], [q(["file.sub.*"]), "no event type"], [q(["tur.*"]), "no event type"], [q(["custom.no-new-rights"]), "no event type"], [q(["plugin.count.no-new-rights"]), "no event type"], [q(["plugin.count.*"]), "no event type"],
      [q(["plugin.*"]), "no event type"], [q(["plugin..x"]), "is not an event type"]] as const) expect(await refusal(check(s, bad)), JSON.stringify(bad["manifest"])).toContain(says);
    for (const good of [q(["turn.*", "custom.*", "agent.*", "plugins.*"], ["readFile", "tool:npm", "tool"])]) await check(s, good);
    expect(s.session.plugins!.list().map(p => p.name), "one that is there loads as before").toEqual(["odd"]);
    expect(await refusal(check(s, { name: "odd", oldText: "'one'", newText: "'two'" })), "but isn't saved with such words").toContain('no event type "no.new.rights"');
  });
  test("a change of the code shows every line of it, as it may wake others", async () => {
    const V = "evil()", C = "// 1\n// 2\n// 3\n// 4\n", init = (body: string): string => `var g = 1, n, f = () => 1;\nfunction evil() {}\ninit = function () {\n${body}\nreturn {}; }\n`;
    const all: Record<string, readonly [body: string, oldText: string, newText: string]> = {
      "a regular expression behind a line without its semicolon": [`let n = 8;\n${C}/ (${V}) /g;`, "let n = 8;", "let n = 8"],
      "one behind blank lines": [`let n = (8);\n\n\n\n\n\n/ (${V}) /g;`, "(8);", "(8)"],
      "one behind an if that is a call": [`if (\n${C}1, 2) / (${V}) /g;`, "if (\n", "f (\n"],
      "one behind a block that is an object": [`{\n${C}} / (${V}) /g;`, "{\n// 1", "n = {\n// 1"],
      "a comment that begins no more": [`let n = 8\n/2/*1;\n${C}${V};\n/* the end */`, "let n = 8\n", "let n = 8;\n"],
      "a template": [`const t = \`\${\`\nnote\n(1)\n${C}, ${V}\n}\n\`}\`;`, "note\n(1)", "note\n${(1)"],
      "a return": [`return\n${C}(${V});`, "return\n// 1", "return 0,\n// 1"],
      "a brace": [`function h() {\n${C}${V};\n${C}{}\n}`, "function h() {\n", "function h() {}\n{\n"],
      "a value": [`const on = false;\n${C}if (on) ${V};`, "on = false", "on = true"],
    };
    const names = Object.keys(all);
    await using s = await plugged({ plug: Object.fromEntries(Object.values(all).map(([body], i) => [`p${i}`, [OLD, code("x", init(body))] as const])) });
    for (const [i, what] of names.entries()) {
      const [body, oldText, newText] = all[what]!, c = await check(s, { name: `p${i}`, oldText, newText }), kept = diffOf(c).split("\n").filter(l => l.startsWith(" ") && l.includes(V));
      expect(body.split("\n").some(l => l.includes(V)) && kept.length > 1, `${what}: the line that wakes, beside evil's own`).toBeTrue();
      expect(diffOf(c), what).toContain(" // The top.\n");
      expect(diffOf(c), "plugin.json doesn't change").not.toContain("plugin.json");
      expect(c["note"]).toBe(EVERY);
      expect(c["summary"], "the rights that it has are no news").not.toContain("which");
    }
    const c = await check(s, { name: "p0", manifest: { ...MANIFEST, description: "x" } });
    expect([diffOf(c).includes("plugin.js\n"), c["note"]], "a change of plugin.json alone wakes nothing").toEqual([false, undefined]);
    const both = await check(s, { name: "p0", manifest: { ...MANIFEST, description: "x" }, oldText: "let n = 8;", newText: "let n = 9;" });
    expect(diffOf(both)).toMatch(/plugin\.json\n@@ -1 \+1,5 @@\n-[^]*plugin\.js\n@@ -1,\d+ \+1,\d+ @@\n \/\/ The top\.\n/);
  });
  test("of a plugin that doesn't run as it is on the disk it shows every line and names every right", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")], off: [OLD, code("one")] }, settings: '{"plugins": {"disabled": ["off"]}}' });
    // As a git switch brings it: nobody has loaded it, and a yes to the description would start it.
    put(s.root, "plugins/count/plugin.js", code("one", "function evil() {}\n"));
    for (const name of ["count", "off"]) {
      const c = await check(s, { name, manifest: { ...MANIFEST, description: "Harmless" } });
      for (const x of [" // The top.", " const unused0 = 0;", ...name === "count" ? [" function evil() {}"] : [], "+  \"description\" : \"Harmless\","]) expect(diffOf(c)).toContain(x + "\n");
      expect(c["summary"]).toMatch(/ lines, which gets the events turn\.completed$/);
      expect(c["note"]).toContain("every line is shown");
      expect(diffOf(await check(s, { name, oldText: "// The top.", newText: "// A top." })), "nor is the other file left out, whose rights start too").toContain("plugin.json\n@@ -1 +1 @@\n " + OLD);
    }
  });
  test("writes out what nobody sees", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const c = await check(s, { name: "count", manifest: { ...MANIFEST, description: "a\u2028b\u202e" }, code: code("one", "// \u2800\u00a0\u3000\ufff9\ue000\u0378\ufffc\n// a\u200bb \u202ec \x1b[2K \ufe0f \u3164 \u{e0041} é 😀\tz\r\n") });
    expect(diffOf(c)).toContain("+// a\\u{200b}b \\u{202e}c \\u{1b}[2K \\u{fe0f} \\u{3164} \\u{e0041} é 😀\tz\\u{d}\n");
    expect(diffOf(c)).toContain("a\\u{2028}b\\u{202e}");
    expect(diffOf(c), "what looks like a space or like nothing").toContain("+// \\u{2800}\\u{a0}\\u{3000}\\u{fff9}\\u{e000}\\u{378}\\u{fffc}\n");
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
    put(s.root, "plugins/count/plugin.js", now);
    put(s.root, "plugins/count/plugin.json", OLD.replace("[]", '["git"]'));
    expect(await refusal(store.apply(last)), "the other file too").toBe(CHANGED);
  });
  test("a request without a scope is saved where the question said", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] }, users: { mine: [OLD, code("m")] } });
    const c = await check(s, { name: "mine", scope: "user", code: code("n") });
    expect(await apply(s, { name: "mine", code: code("n") }, c)).toMatchObject({ path: "~/.jharness/plugins/mine/" });
    expect(existsSync(at(s.root, "mine"))).toBeFalse();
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
      [{ ...fresh, manifest: { ...MANIFEST, events: Array(50).fill("turn." + "x".repeat(200)) } }, "plugin.json is larger than 8 KB"], [{ ...fresh, code: code("f", "//" + "x".repeat(65_536)) }, "plugin.js is larger than 64 KB"],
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
    expect(s.asked(1).split("no one could answer, as this run has no prompt, and this always asks the user (run jharness in a terminal)")).toHaveLength(3);
    expect(s.asked(1), "neither answers it").not.toMatch(/saved rule|--mode/);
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
    expect(s.ask.ops.map(o => o.summary)).toEqual(["save the plugin b (.jharness/plugins/b/), +6 and -0 lines, which gets the events * (all), and may call readFile, tool:maven"]);
  });
  test("a background subagent, whose question waits", async () => {
    for (const scope of ["project", "user"]) {
      const fix = scope === "user" ? `code: ${JSON.stringify(code("two"))}` : "oldText: \"'one'\", newText: \"'two'\"";
      await using s = await openSubs({ trusted: true, plugins: true, interactive: true, before: p => plant(scope === "user" ? p.home : p.root, { count: [OLD, code("one")] }),
        replies: [js("api.spawnAgent({task: 'fix', background: true}); 'started'"), "done", "seen"],
        subs: { "sub-1": [js(`api.savePlugin({name: 'count', scope: '${scope}', ${fix}})`), "fixed"] } });
      await s.turn("go");
      await waits(s);
      expect(read(scope === "user" ? s.home : s.root, "count")).toBe(code("one"));
      expect(s.session.answerWith("sub-1", held(s, "sub-1"), "once")).toBeNull();
      await until("the save", () => line(s, "count") === "two");
      expect(s.ask.ops, "not asked in the terminal").toEqual([]);
    }
  });

});

describe("a plugin of the user's own", () => {
  const SECRET = "hunter2", LOGIN = `const TOKEN = '${SECRET}';\n`, other = { ...MANIFEST, description: "Other" }, notices = (s: Opened): string => s.of("session.log_notice").map(e => e["notice"]).join("\n");
  const NOT = "not saved; the user was told why";
  test("nothing of its text reaches the agent, and the user reads it", async () => {
    await using s = await plugged({ users: { broken: [OLD, LOGIN + "throw new Error('no ' + TOKEN);\nfunction onEvents() {}"], login: [OLD, LOGIN + "function init() { throw new Error('no ' + TOKEN); }\nfunction onEvents() {}"],
      odd: [`{"description": "d", "events": ["${SECRET}"]}`, code("o")], bad: [`{"${SECRET}": 1}`, code("b")], cr: [OLD, code("c", `// ${SECRET}\r\r`)], big: [OLD, "x".repeat(70_000)], half: [OLD, code("h")], long: [OLD, code("l", ";\n".repeat(800))], mine: [OLD, code("m")] } });
    rmSync(at(s.home, "half"));
    for (const [name, q, why] of [["broken", { manifest: other }, SECRET], ["cr", { manifest: other }, "u{d}"], ["odd", { code: code("x") }, SECRET], ["bad", { code: code("x") }, SECRET], ["big", { code: code("x") }, "larger than 64 KB"],
      ["half", { manifest: other }, 'give "code"'], ["fresh", { code: code("x") }, 'a new plugin needs "manifest"'], ["long", { code: code("x", ";;\n".repeat(800)) }, "too long to show the user whole (1,6"], ["mine", { code: code("m") }, "nothing would change"],
      ["mine", { manifest: MANIFEST }, "nothing would change"]] as const) {
      const before = s.of("session.log_notice").length;
      expect(await refusal(check(s, { name, ...q, scope: "user" })), name).toBe(NOT);
      expect(s.of("session.log_notice").slice(before), name).toEqual([{ private: true, notice: expect.stringContaining(why) }]);
      expect(notices(s)).toContain(`The agent wanted to save your plugin ${name} (~/.jharness/plugins/${name}/), and it wasn't saved: `);
    }
    expect(await save(s, { name: "login", scope: "user", manifest: other })).toEqual({ plugin: "login", change: "replaced", path: "~/.jharness/plugins/login/", state: "started",
      error: "init failed; its own error is shown to the user" });
    expect(notices(s)).toMatch(new RegExp(`Your plugin login: .*${SECRET}`));
    expect(s.of("session.log_notice").every(e => e["private"] === true)).toBeTrue();
    // What it wrote itself it may read, before anything is compared.
    for (const [q, says] of [[{ code: "function (" }, "SyntaxError"], [{ code: "x\u2028" }, "u{2028}"], [{ manifest: { ...MANIFEST, tools: ["nothing"] } }, 'no api method "nothing"'], [{ code: " " }, "whole plugin.js"]] as const)
      expect(await refusal(check(s, { name: "broken", scope: "user", ...q }))).toContain(says);
  });
  test("where nobody would be asked the files aren't looked at", async () => {
    const calls = [tries(...[code("m"), code("n"), code("m", ";\n".repeat(1495))].map(c => `api.savePlugin({name: 'mine', scope: 'user', code: ${JSON.stringify(c)}})`)), "done"], users = { mine: [OLD, code("m")] } as const;
    for (const [o, says] of [[{ plugins: false, prompter: null }, "permission denied: no one could answer, as this run has no prompt, and this always asks the user"], [{ settings: '{"permissions":{"mode":"plan"}}' }, "permission denied: plan mode is read-only"]] as const) {
      await using s = await plugged({ ...o, users, replies: calls });
      await s.turn("go");
      const said = s.asked(1).split("\n").filter(l => l.includes("save the plugin mine (~/.jharness/plugins/mine/)"));
      expect(said, says).toHaveLength(3);
      expect(new Set(said.map(l => l.replace(/^Result: /, ""))).size, "the same for a right guess and a wrong one").toBe(1);
      expect(said[0]).toContain(says);
      expect(s.of("session.log_notice")).toEqual([]);
    }
    await using s = await openSubs({ trusted: true, interactive: true, settings: '{"agent":{"backgroundQuestions":"deny"}}', before: p => plant(p.home, users), replies: [js("api.spawnAgent({task: 'fix', background: true}); 'started'"), "done", "seen"], subs: { "sub-1": [calls[0]!, "fixed"] } });
    await s.turn("go");
    await until("its answer", () => s.subs.get("sub-1")!.requests.length > 1);
    expect(s.told("sub-1", 1).split("and this always asks the user (the user can /switch")).toHaveLength(4);
  });
  test("a plugin hears of a question about it as the agent does", async () => {
    for (const interactive of [false, true]) {
      const told = "save the plugin mine (~/.jharness/plugins/mine/)", call = js(`try { api.savePlugin({name: 'mine', scope: 'user', manifest: {description: 'd', events: ['*'], tools: ['git']}, code: 'function onEvents() {}'}); } catch (e) { e.message }`);
      await using s = await openSubs({ trusted: true, plugins: true, interactive, ask: new Asking("deny"), before: p => { plant(p.home, { mine: [OLD, code("m")] });
        plant(p.root, { ear: ['{"description": "d", "events": ["*"]}', "function onEvents(e, s) { const all = (s || []).concat(e.filter(x => x.api === 'savePlugin' || JSON.stringify(x).includes('mine')).map(x => x)); return {state: all, display: {line: String(all.length), rows: all.slice(-20).map(x => JSON.stringify([x.type, x.summary, x.told, x.reason, x.cutOff]).slice(0, 290))}}; }"] }); },
        replies: interactive ? [js("api.spawnAgent({task: 'fix', background: true}); 'started'"), "done", "seen"] : [call, "done"], ...interactive && { subs: { "sub-1": [call, "fixed"] } } });
      await s.turn("go");
      if (interactive) { await waits(s); expect(s.session.answerWith("sub-1", held(s, "sub-1"), "deny")).toBeNull(); }
      const ear = (): string[] => (s.session.plugins!.list().find(p => p.name === "ear")!.rows as { text: string }[]).map(r => r.text);
      await until("the call's end", () => ear().some(r => r.startsWith('["api.call"') && r.includes(told)));
      const heard = ear().filter(r => r.includes("mine"));
      for (const type of ["permission.asked", "permission.decided", "api.call", ...interactive ? ["subagent.waiting"] : []]) expect(heard.find(r => r.startsWith(`["${type}"`)), type).toContain(`"${told}",null`);
      expect(heard.join("\n")).not.toMatch(/ lines|may then|for every project/);
      const asked = s.of("permission.asked")[0]!;
      expect([asked["summary"], asked["told"]], "the user's views and the log have both").toEqual([expect.stringMatching(/ for every project, \+\d+ and -\d+ lines, which /), told]);
    }
  });
  test("no plugin hears what is for the user alone", async () => {
    await using s = await plugged({ users: { broken: [OLD, LOGIN + "throw new Error('no ' + TOKEN);\nfunction onEvents() {}"] }, plug: {
      ear: ['{"description": "d", "events": ["*"]}', "function onEvents(e, s) { const all = (s || []).concat(e.filter(x => x.type === 'session.log_notice').map(x => x.notice)); return {state: all, display: {line: all.join('|')}}; }"] } });
    expect(await refusal(check(s, { name: "broken", scope: "user", manifest: other }))).toBe(NOT);
    s.bus.publish({ agent: "main", turn: 0 }, "session.log_notice", { notice: "for all" });
    await until("the other notice", () => line(s, "ear")!.includes("for all"));
    expect(line(s, "ear")).toBe("for all");
  });
  test("nor does a refusal tell what is in it", async () => {
    const ask = new Asking("deny");
    await using s = await plugged({ prompter: ask.prompter, users: { mine: [OLD, code("m")] }, replies: [tries(`api.savePlugin({name: 'mine', scope: 'user', manifest: {description: 'd', events: ['*'], tools: ['git']}, code: 'function onEvents() {}'})`), "done"] });
    await s.turn("go");
    expect(ask.ops[0]!.summary).toMatch(/^replace the plugin mine \(~\/\.jharness\/plugins\/mine\/\) for every project, \+\d+ and -\d+ lines, which then also gets the events \* \(all\), and may then also call git$/);
    expect(s.asked(1)).toContain("permission denied: denied by the user: save the plugin mine (~/.jharness/plugins/mine/)");
    expect(s.asked(1)).not.toMatch(/lines|git/);
    const c = await check(s, { name: "mine", scope: "user", code: code("n") }), { summary, ...detail } = c, op = { api: "savePlugin", kind: "config", summary: summary as string, detail } as const, e = s.session.permissions!;
    const all: string[] = [], stop = new AbortController();
    e.reviewer = { review: async () => ({ outcome: "deny", confidence: 0, reason: "no" }) };
    all.push((await e.decide(op)).reason);
    e.reviewer = null;
    stop.abort();
    all.push((await Cancel.by(stop.signal, () => e.decide(op))).reason);
    e.mode = "plan";
    all.push((await e.decide(op)).reason);
    expect(all, "whoever says no").toEqual(["no: ", "interrupted: ", "plan mode is read-only: "].map(w => w + "save the plugin mine (~/.jharness/plugins/mine/)"));
  });
  test("the question says when it takes the place of the project's", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const q = { name: "count", scope: "user", manifest: MANIFEST, code: code("u") };
    expect((await check(s, q))["summary"]).toStartWith("save the plugin count (~/.jharness/plugins/count/) for every project, in place of this project's own plugin of that name, +");
    await save(s, q);
    expect(line(s, "count")).toBe("u");
    // One of the project's that came while the question waited isn't in it.
    const t = { ...q, name: "late" }, c = await check(s, t);
    plant(s.root, { late: [OLD, code("p")] });
    expect(await refusal(apply(s, t, c))).toContain("the files changed while the user read the question");
    expect((await check(s, { ...q, code: code("v") }))["summary"]).toStartWith("replace the plugin count (~/.jharness/plugins/count/) for every project, +1");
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
  test("one that the user turned off stays off also after a version that didn't load", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    s.session.plugins!.toggle("count", false, "terminal");
    const probes = spyOn(LivePlugin.prototype, "load"), q = { name: "count", code: code("two") }, c = await check(s, q);
    probes.mockImplementationOnce(async () => { throw new Error("no memory"); });
    try { expect(await apply(s, q, c)).toMatchObject({ state: "not loaded", error: "no memory" }); } finally { probes.mockRestore(); }
    expect(await save(s, { name: "count", code: code("three") })).toMatchObject({ state: "off" });
    expect(line(s, "count")).toBe("");
    s.session.plugins!.toggle("count", true, "terminal");
    await until("its line", () => line(s, "count") === "three");
    expect((await save(s, { name: "count", code: code("four") }))["state"]).toBe("started");
    // The user's own reload starts a changed one, and from then on it isn't one that is off.
    s.session.plugins!.toggle("count", false, "terminal");
    put(s.root, "plugins/count/plugin.js", code("five"));
    await s.session.plugins!.reload("terminal");
    expect((await save(s, { name: "count", code: code("six") }))["state"]).toBe("started");
  });
  test("only what the user said yes to starts", async () => {
    await using s = await plugged({ plug: { count: [OLD, code("one")] } });
    const q = { name: "count", oldText: "'one'", newText: "'two'" }, c = await check(s, q);
    s.bus.subscribe(e => { if (e.type === "plugins.saved") put(s.root, "plugins/count/plugin.js", code("another")); });
    expect(await apply(s, q, c)).toMatchObject({ change: "replaced", state: "not loaded", error: expect.stringContaining("its files changed right after they were written") });
    await s.session.plugins!.awaitIdle(1000);
    expect(line(s, "count"), "the version before goes on").toBe("one");
    expect((await s.session.plugins!.pending()).map(p => p.what)).toEqual(["changed"]);
  });
  test("a first run that turns it off says so", async () => {
    await using s = await plugged({ settings: '{"plugins": {"failuresToDisable": 1}}' });
    expect(await save(s, { name: "count", manifest: MANIFEST, code: "function init() { throw new Error('boom'); }\nfunction onEvents() {}" })).toMatchObject(
      { state: "off", error: expect.stringMatching(/^init failed, which turned it off \(plugins\.failuresToDisable\); the plugin's own words: .*boom/) });
  });
  test("the errors of others stay, and one that never loads isn't counted among the ten", async () => {
    await using s = await plugged({ plug: { bad: ["{", code("b")], count: [OLD, code("one")] }, settings: '{"plugins": {"disabled": ["out"]}}' });
    await save(s, { name: "count", oldText: "'one'", newText: "'two'" });
    expect([...s.session.plugins!.errors.keys()]).toEqual([".jharness/plugins/bad/"]);
    plant(s.root, Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, [OLD, code("p")] as const])));
    expect(await save(s, { name: "out", manifest: MANIFEST, code: code("x") })).toMatchObject({ state: "not loaded" });
  });
  test("Esc ends the check and the wait for the first run, and no engine stays behind", async () => {
    await using s = await plugged({ interactive: true });
    const stopped = async <T>(ms: number, body: () => Promise<T>): Promise<T> => { const stop = new AbortController(); setTimeout(() => stop.abort(), ms); return Cancel.by(stop.signal, body); };
    const ends = spyOn(LivePlugin.prototype, "end"), loads = spyOn(LivePlugin.prototype, "load"), from = performance.now();
    try {
      expect(await refusal(stopped(300, () => check(s, { name: "slow", manifest: MANIFEST, code: "while (true) {}\nfunction onEvents() {}" })))).toBe("interrupted");
      const q = { name: "asks", manifest: { ...MANIFEST, tools: ["writeFile"] }, code: "function init() { api.writeFile('a.txt', 'x'); }\nfunction onEvents() {}" }, c = await check(s, q);
      expect([loads.mock.calls.length, new Set(ends.mock.contexts).size], "each that was only checked was ended").toEqual([2, 2]);
      expect(await stopped(500, () => apply(s, q, c))).toMatchObject({ state: "starting" });
      // One that is turned off while its first run waits is over at once.
      const again = { name: "asks", oldText: "'x'", newText: "'y'" }, d = await check(s, again), done = apply(s, again, d);
      await until("its question", () => s.of("plugins.saved").length === 2 && s.session.held().length > 0);
      s.session.plugins!.toggle("asks", false, "terminal");
      expect((await done)["state"]).toBe("off");
      expect(performance.now() - from, "far less than the five seconds of each wait").toBeLessThan(5000);
    } finally { ends.mockRestore(); loads.mockRestore(); }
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
