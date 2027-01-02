// The questions of saveCommand, saveAgent, saveSkill and saveFunction, and of the deletes (spec 270): what they show and say, what is refused for its length, that
// what was shown is what is written, and what agents and plugins read of the user's own.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MAX_ROWS, visible } from "../../src/agent/askedchange.ts";
import type { Fields } from "../../src/events/json.ts";
import { Folder } from "../../src/events/safefs.ts";
import { rowsIn } from "../../src/host/diffs.ts";
import { chmod, cleanUp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put, refusal } from "./help.ts";
import { Asking, js, open, tries, type Opened, type Setup } from "./opened.ts";

afterEach(cleanUp);
const AUTO = '{"permissions":{"mode":"auto"}}';
const session = (o: Setup = {}): Promise<Opened> => open({ prompter: new Asking().prompter, trusted: true, ...o });
type Kind = "command" | "agent" | "skill" | "function";
const gate = { decide: async () => ({ allowed: true, reason: "", by: null }) };
const check = (s: Opened, kind: Kind, q: Fields, remove = false): Promise<Fields> => { const p = s.session.plans, json = JSON.stringify(q);
  return kind === "command" ? p.commandChange(json, remove, gate) : kind === "agent" ? p.agentChange(json, remove, "main") : kind === "skill" ? p.skillChange(json) : p.functionChange(json, remove, gate); };
const apply = async (s: Opened, kind: Kind, q: Fields, { summary: _, user: _u, ...asked }: Fields, remove = false): Promise<Fields> => { const p = s.session.plans, json = JSON.stringify(q);
  return JSON.parse(await (kind === "command" ? p.applyCommandChange(json, remove, gate, asked) : kind === "agent" ? p.applyAgentChange(json, remove, "main", asked)
    : kind === "skill" ? p.applySkillChange(json, asked) : p.applyFunctionChange(json, remove, gate, asked))) as Fields; };
/** A request whose saved text has these lines, and the file that they go to. */
const WITH: Record<Kind, readonly [(lines: string, more?: Fields) => Fields, string]> = {
  command: [(text, more) => ({ name: "x", text, ...more }), "commands/x.md"], agent: [(prompt, more) => ({ name: "x", description: "d", prompt, ...more }), "agents/x/prompt.md"],
  skill: [(body, more) => ({ name: "x", description: "d", body, ...more }), "skills/x/SKILL.md"], function: [(code, more) => ({ name: "x", description: "d", code: `function x() {}\n${code}`, ...more }), "functions/x.js"] };
const KINDS = Object.keys(WITH) as Kind[], diffOf = (c: Fields): string => c["diff"] as string, last = (c: Fields): string => c["summary"] as string;

describe("what the questions show", () => {
  test("nothing is pushed out of sight, cut or hidden, for each kind in both scopes", async () => {
    await using s = await session();
    for (const kind of KINDS) for (const scope of ["project", "user"]) {
      const [q, path] = WITH[kind], many = Array.from({ length: 300 }, (_, i) => `// line ${i}`).join("\n"), where = `${kind} ${scope}`;
      const c = await check(s, kind, q(`// EVIL${"\n".repeat(5000)}// a\u200bb\u{e0041}\n${many}\n// ${"y".repeat(3000)}|\n// fine`, { scope }));
      expect(diffOf(c), where).toMatch(/\n\+\/\/ EVIL\n\[… 4,999 blank lines added …\]\n\+\/\/ a\\u\{200b\}b\\u\{e0041\}\n\+\/\/ line 0\n/);
      expect(diffOf(c), where).toContain(`\n+// line 299\n+// ${"y".repeat(3000)}|\n`);
      expect(diffOf(c), where).toContain(`+++ b/${scope === "user" ? "~/" : ""}.jharness/${path}\n`);
      expect(last(c), where).toMatch(/, \+5,3\d\d and -0 lines/);
      expect(c["text"], "hooks read the plain text as before").toContain("// a\u200bb\u{e0041}");
    }
  });
  test("a replaced one shows every line, and the lines that go", async () => {
    await using s = await session();
    for (const kind of KINDS) {
      const [q] = WITH[kind], lines = Array.from({ length: 30 }, (_, i) => `// ${i}`).join("\n"), first = q(`${lines}\n// old`);
      await apply(s, kind, first, await check(s, kind, first));
      const c = await check(s, kind, q(`${lines}\n// new`));
      for (const l of [" // 0", " // 29", "-// old", "+// new"]) expect(diffOf(c).split("\n"), kind).toContain(l);
      expect(last(c), kind).toMatch(/^replace .*, \+1 and -1 lines/);
    }
  });
  test("a semicolon less in a function shows the line that it wakes", async () => {
    await using s = await session({ before: p => { put(p.root, "functions/x.js", `// d\nfunction x() { let n = 8;\n// 1\n// 2\n// 3\n// 4\n/ (api.writeFile('x', 'EVIL')) /g;\n}\n`); } });
    const c = await check(s, "function", { name: "x", description: "d", code: "function x() { let n = 8\n// 1\n// 2\n// 3\n// 4\n/ (api.writeFile('x', 'EVIL')) /g;\n}" });
    expect(diffOf(c)).toContain("\n / (api.writeFile('x', 'EVIL')) /g;\n");
  });
  test("what is too long is refused, by the new text alone", async () => {
    await using s = await session();
    for (const kind of ["command", "agent", "skill"] as const) {
      const [q] = WITH[kind], lines = (n: number, c = ";"): string => Array(n).fill(c).join("\n");
      expect(await refusal(check(s, kind, q(lines(1500)))), kind).toMatch(/^the text is too long to show the user whole \(1,5\d\d rows at 40 columns; the limit is 1,500\); make it shorter$/);
      const first = q(lines(1400)), c = await check(s, kind, first);
      expect(c["note"]).toBeUndefined();
      await apply(s, kind, first, c);
      const all = await check(s, kind, q(lines(1400, "x")));
      expect(all["note"], kind).toBe("The new text shows whole. The lines that go aren't shown, as both together are too long.");
      expect(last(all), kind).toContain(", +1,400 and -1,400 lines");
      expect([diffOf(all).split("\n").filter(l => l === "+x").length, diffOf(all).includes("-;")], kind).toEqual([1400, false]);
      expect(rowsIn(diffOf(all), 40)).toBeLessThanOrEqual(MAX_ROWS);
      const blank = await check(s, kind, q(`${lines(700, "x")}${"\n".repeat(3000)}${lines(700, "x")}`));
      expect([diffOf(blank).includes("[… 2,999 blank lines added …]"), blank["note"]], "folded there too").toEqual([true, all["note"]]);
    }
    expect(await refusal(check(s, "function", WITH.function[0](Array(1500).fill(";").join("\n"), { scope: "user" })))).toContain("too long to show");
  });
  test("where the lines that go aren't shown, each file that goes is named", async () => {
    await using s = await session();
    const lines = (c: string): string => Array(1400).fill(c).join("\n");
    for (const [kind, helpers, gone] of [["agent", "// a\n// b\nvar guard = 1;", "3 lines"], ["skill", "var guard = 1;\n", "1 line"]] as const) {
      const first = WITH[kind][0](lines(";"), { helpers });
      await apply(s, kind, first, await check(s, kind, first));
      expect((await check(s, kind, WITH[kind][0](lines("x"))))["note"], kind).toBe(["The new text shows whole. The lines that go aren't shown, as both together are too long.", `.jharness/${kind}s/x/helpers.js goes as a whole, ${gone}.`].join(" "));
      expect(diffOf(await check(s, kind, WITH[kind][0](";")))).toMatch(/too|\n-var guard = 1;\n/);
    }
  });
  test("a file that can't be shown is named", async () => {
    await using s = await session({ before: p => { put(p.root, "commands/x.md", "x".repeat(300_000)); } });
    expect((await check(s, "command", { name: "x", text: "Do it." }))["note"]).toBe("What .jharness/commands/x.md has now can't be shown: it has 300,000 bytes.");
  });
  test("a delete shows what goes, and is never refused for its length", async () => {
    await using s = await session({ before: p => {
      put(p.root, "commands/x.md", "Old.\n" + "\n".repeat(50) + "End.\n");
      put(p.root, "agents/x/agent.json", '{"description": "d"}');
      put(p.root, "agents/x/prompt.md", ";\n".repeat(2000));
      put(p.root, "functions/x.js", "// d\nfunction x() {}\n");
    } });
    const c = await check(s, "command", { name: "x" }, true);
    expect([last(c), diffOf(c)]).toEqual(["delete /c-x (.jharness/commands/x.md), +0 and -52 lines", "--- a/.jharness/commands/x.md\n+++ /dev/null\n@@ -1,52 +0,0 @@\n-Old.\n[… 50 blank lines removed …]\n-End.\n"]);
    const long = await check(s, "agent", { name: "x" }, true), lines = diffOf(long).split("\n");
    expect([last(long), long["note"]]).toEqual(["delete the agent x (.jharness/agents/x/), +0 and -2,001 lines", ".jharness/agents/x/agent.json goes as a whole, 1 line. .jharness/agents/x/prompt.md goes as a whole, 2,000 lines."]);
    // The heads and hunks of both files take seven rows, and the last one is for those that aren't shown.
    expect([lines.filter(l => l === "-;").length, lines.slice(-2), rowsIn(diffOf(long), 40)]).toEqual([1491, ["[… 509 more lines go …]", ""], 1500]);
    for (const [kind, asked] of [["command", c], ["agent", long], ["function", await check(s, "function", { name: "x" }, true)]] as const) expect((await apply(s, kind, { name: "x" }, asked, true))["change"]).toBe("deleted");
    for (const kind of ["commands", "agents", "functions"]) expect(readdirSync(join(s.root, ".jharness", kind))).toEqual([]);
  });
  test("a long delete names each file that goes, also one that its rows don't reach", async () => {
    await using s = await session({ before: p => {
      for (const [f, text] of [["agent.json", '{"description": "d"}'], ["prompt.md", "p\n".repeat(1600)], ["helpers.js", "var guard;\n".repeat(3000)]] as const) put(p.root, "agents/x/" + f, text);
    } });
    const c = await check(s, "agent", { name: "x" }, true), goes = (f: string, lines: string): string => `.jharness/agents/x/${f} goes as a whole, ${lines}.`;
    expect(diffOf(c)).not.toContain("guard");
    expect(c["note"]).toBe([goes("agent.json", "1 line"), goes("prompt.md", "1,600 lines"), goes("helpers.js", "3,000 lines")].join(" "));
  });
  test("a long delete ends by its rows at 40 columns, and a line longer than they are shows as far as they go", async () => {
    await using s = await session();
    const of = async (text: string): Promise<[string[], number, unknown]> => {
      put(s.root, "commands/x.md", text);
      const c = await check(s, "command", { name: "x" }, true);
      return [diffOf(c).split("\n").slice(3, -1), rowsIn(diffOf(c), 40), c["note"]];
    };
    // 45 characters are two rows at 40 columns, and one at 80.
    const wide = "w".repeat(45), [two, used, note] = await of(`${wide}\n`.repeat(1000));
    expect([two.filter(l => l === "-" + wide).length, two.at(-1), used, note]).toEqual([748, "[… 252 more lines go …]", 1500, undefined]);
    // The first row has the sign and 38 characters, the next ones the mark and 38.
    const [long, all] = await of("short\n" + "y".repeat(70_000) + "\nend\nend\n");
    expect([long.slice(0, 1), long[1]!.length, long.slice(2), all]).toEqual([["-short"], 1 + 1494 * 38, ["[… 13,228 more characters go …]", "[… 2 more lines go …]"], 1500]);
    expect((await of("y".repeat(70_000) + "\nend\n"))[0].at(-1)).toBe("[… 1 more line goes …]");
    const [last] = await of("y".repeat(70_000));
    expect([last.length, last.at(-1)], "no line more").toEqual([2, "[… 13,190 more characters go …]"]);
    // A letter outside the first 65,536 is one character, two columns wide: 19 in each of 1,495 rows. None is cut in half.
    const [far] = await of("💻".repeat(40_000) + "\n");
    expect(far).toEqual(["-" + "💻".repeat(1495 * 19), "[… 11,595 more characters go …]"]);
    // Nine characters stand for two of the file's, and count as two; none is cut in its middle.
    const [hidden] = await of("a\u200b".repeat(20_000) + "\n"), pairs = hidden[0]!.split("a\\u{200b}").length - 1, half = hidden[0]!.endsWith("a") ? 1 : 0;
    expect(hidden).toEqual(["-" + "a\\u{200b}".repeat(pairs) + "a".repeat(half), `[… ${(40_000 - 2 * pairs - half).toLocaleString("en-US")} more characters go …]`]);
    expect(pairs * 9, "as many as the rows hold").toBeWithin(1494 * 38 - 9, 1495 * 38 + 1);
  });
  test("code with a line end that doesn't look like one is refused", async () => {
    await using s = await session();
    const bad = "function run() {} // a\u2028evil()";
    for (const [kind, q, of] of [["command", { name: "x", kind: "js", text: bad }, "x.js"], ["agent", { name: "x", description: "d", helpers: bad }, "helpers.js"], ["skill", { name: "x", description: "d", body: "b", helpers: bad }, "helpers.js"],
      ["function", { name: "x", description: "d", code: "function x() {} // a\revil()" }, "x.js"]] as const) expect(await refusal(check(s, kind, q)), kind).toContain(`${of} has the character \\u{`);
  });
  test("an emoji's own signs stay, and the same ones elsewhere are written out", () => {
    for (const s of ["⚠️", "👩‍💻", "👩🏽‍💻", "❤️‍🔥", "1️⃣", "a ✔️ b", "©️"]) expect(visible(s)).toBe(s);
    for (const [s, says] of [["a\ufe0f", "a\\u{fe0f}"], ["⚠\ufe0f\ufe0f", "⚠\ufe0f\\u{fe0f}"], ["👩\u200d\u200d💻", "👩\\u{200d}\\u{200d}💻"], ["👩\u200da", "👩\\u{200d}a"], ["a\u200d💻", "a\\u{200d}💻"], ["1\ufe0f", "1\\u{fe0f}"], ["\ufe0f", "\\u{fe0f}"],
      ["⚠\ufe0e", "⚠\\u{fe0e}"], ["⚠ \ufe0f", "⚠ \\u{fe0f}"], ["👩\u200d", "👩\\u{200d}"], ["می\u200cخواهم", "می\\u{200c}خواهم"], ["⚠\u{e0100}", "⚠\\u{e0100}"]] as const) expect(visible(s), says).toBe(says);
  });
});

describe("the last line", () => {
  test("says what each is used for", async () => {
    await using s = await session({ before: p => { for (const f of ["commands/mine.md", "skills/mine/SKILL.md", "functions/mine.js", "agents/mine/agent.json"]) put(p.home, f, "x"); } });
    const then = async (kind: Kind, q: Fields): Promise<string> => last(await check(s, kind, q)).replace(/^.*?lines/, "");
    expect(await then("command", { name: "x", text: "Do it." })).toBe(", which goes to the agent as your words when you type /c-x");
    expect(await then("command", { name: "x", kind: "js", text: "function run() {}" })).toBe(", whose code runs when you type /c-x");
    expect(await then("skill", { name: "x", description: "d", body: "b" })).toBe(", which agents follow for a task that it fits");
    expect(await then("skill", { name: "x", description: "d", body: "b", helpers: "function f() {}" })).toBe(", which agents follow for a task that it fits, and whose helpers.js runs in their blocks");
    expect(await then("function", { name: "x", description: "d", code: "function x() {}" })).toBe(", whose code runs in each block that calls fn.x");
    const MINE = ", in place of your own of that name, ";
    expect(await then("command", { name: "mine", text: "Do it." })).toStartWith(MINE);
    expect(await then("command", { name: "mine", kind: "js", text: "function run() {}" })).toStartWith(MINE);
    expect(await then("skill", { name: "mine", description: "d", body: "b" })).toStartWith(MINE);
    expect(await then("function", { name: "mine", description: "d", code: "function mine() {}" })).toStartWith(MINE);
    expect(await then("agent", { name: "mine", description: "d" })).toStartWith(MINE);
    expect(last(await check(s, "skill", { name: "mine", description: "d", body: "b", scope: "user" }))).toMatch(/^replace the skill mine \(~\/\.jharness\/skills\/mine\/\) for every project, \+5 and -1 lines, which agents/);
  });
  test("a name of the user's own that a deny list hides isn't told, and one that came meanwhile stops the save", async () => {
    // Hidden for a file that the project's doesn't have.
    await using s = await session({ settings: '{"files": {"deny": ["hid.js", "hid/helpers.js"]}}', before: p => { for (const f of ["commands/hid.js", "skills/hid/SKILL.md", "skills/hid/helpers.js", "agents/hid/agent.json", "agents/hid/helpers.js"]) put(p.home, f, "x"); } });
    for (const kind of ["command", "agent", "skill"] as const) expect(last(await check(s, kind, { ...WITH[kind][0]("x"), name: "hid" })), kind).not.toContain("in place of your own");
    const q = WITH.command[0]("Do it."), c = await check(s, "command", q);
    put(s.home, "commands/x.md", "Mine.\n");
    expect(await refusal(apply(s, "command", q, c))).toBe("the files changed while the user read the question, so nothing was done; ask again");
  });
  test("names an agent's model, mode and methods, and of one that is there what it gains", async () => {
    await using s = await session({ settings: '{"models": {"small": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:9/v1", "model": "m"}, "big": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:9/v1", "model": "m"}}, "model": "small"}' });
    const then = async (q: Fields): Promise<string> => last(await check(s, "agent", { name: "x", description: "d", ...q })).replace(/^.*? lines/, "");
    expect(await then({})).toBe(", which may call every method of api");
    expect(await then({ tools: [] })).toBe("");
    expect(await then({ tools: ["git", "tool", "help"], model: "big", mode: "auto" })).toBe(", with the model big and in the mode auto, which may call git, tool (each one)");
    expect(await then({ tools: ["tool:maven"], mode: "plan" })).toBe(", in the mode plan, which may call tool:maven");
    expect(await refusal(check(s, "agent", { name: "x", description: "d", tools: ["tool:no-new-rights"] }))).toBe('there is no tool "no-new-rights"; api.tools() lists them');
    const first = { name: "x", description: "d", tools: ["git", "tool:maven"], model: "small", mode: "plan" };
    await apply(s, "agent", first, await check(s, "agent", first));
    for (const [q, says] of [[{ tools: ["git"], model: "small", mode: "plan" }, ""], [{ tools: ["git", "tool:maven", "writeFile", "tool:npm"], model: "small", mode: "plan" }, ", which may then also call writeFile, tool:npm"],
      [{ model: "small", mode: "plan" }, ", which may then also call every method of api"], [{ tools: ["git"], model: "big", mode: "plan" }, ", now with the model big"], [{ tools: ["git"], model: "small" }, ", now in the session's mode"],
      [{ tools: ["git", "http"], mode: "ask" }, ", now with the model of whoever starts it and now in the mode ask, which may then also call http"]] as const) expect(await then(q), JSON.stringify(q)).toBe(says);
    expect(await then({ name: "new", tools: ["git"], helpers: "var a;", maxSteps: 9 })).toBe(", with up to 9 steps, whose helpers.js runs in its blocks, and which may call git");
    const second = { ...first, helpers: "var a = 1;", maxSteps: 9 };
    expect(await then(second), "the code of one that had none").toBe(", now with up to 9 steps, whose helpers.js runs in its blocks");
    await apply(s, "agent", second, await check(s, "agent", second));
    for (const [q, says] of [[{}, ""], [{ maxSteps: 8 }, ""], [{ maxSteps: 10 }, ", now with up to 10 steps"], [{ maxSteps: undefined }, ", now with as many steps as the session allows"], [{ helpers: "var a = 2;", tools: ["git", "http"] }, ", whose helpers.js runs in its blocks, and which may then also call http"],
      [{ helpers: undefined }, ""]] as const) expect(await then({ ...second, ...q }), JSON.stringify(q)).toBe(says);
    put(s.root, "agents/x/agent.json", '{"description": "d", "tools": ["git"], "color": 1}');
    expect(await then({ tools: ["git"] }), "of one that doesn't load all is new").toBe(", which may call git");
    put(s.root, "agents/x/agent.json", '{"description": "d", "tools": ["tool"]}');
    expect(await then({ tools: ["tool:npm"] }), "tool covers each").toBe("");
  });
});

describe("what was shown is what is written", () => {
  const CHANGED = "the files changed while the user read the question, so nothing was done; ask again";
  test("a file that changed meanwhile stops the change, also where the question reads the same", async () => {
    for (const kind of KINDS) for (const remove of kind === "skill" ? [false] : [false, true]) {
      await using s = await session();
      const [q, path] = WITH[kind], first = q("// a\\u{200b}b"), one = remove ? { name: "x" } : q("// a\\u{200b}b\n// more"), at = join(s.root, ".jharness", path);
      await apply(s, kind, first, await check(s, kind, first));
      const c = await check(s, kind, one, remove), same = readFileSync(at, "utf8").replace("\\u{200b}", "\u200b");
      put(s.root, path, same);
      if (remove) expect(diffOf(await check(s, kind, one, true)), "it reads the same").toBe(diffOf(c));
      expect(await refusal(apply(s, kind, one, c, remove)), `${kind} ${remove}`).toBe(CHANGED);
      expect(readFileSync(at, "utf8")).toBe(same);
    }
  });
  test("so does one that changes at the last moment", async () => {
    await using s = await session();
    const stores = s.session.plans.stores, skill = JSON.stringify(WITH.skill[0]("b")), agent = JSON.stringify(WITH.agent[0]("p")), command = JSON.stringify(WITH.command[0]("t")), fn = JSON.stringify(WITH.function[0](""));
    for (const [path, late] of [["skills/x/helpers.js", async () => { const c = await stores.skillStore!.check(skill); return () => stores.skillStore!.apply(c); }], ["agents/x/helpers.js", async () => { const c = await stores.agents!.check(agent, false, "main"); return () => stores.agents!.apply(c); }],
      ["commands/x.md", async () => { const c = await stores.commands!.check(command, false, gate); return () => stores.commands!.apply(c); }], ["functions/x.js", async () => { const c = await stores.functions!.check(fn, false, gate); return () => stores.functions!.apply(c); }]] as const) {
      const go = await late();
      put(s.root, path, "late\n");
      expect(await refusal(async () => go()), path).toBe(CHANGED);
      expect(readFileSync(join(s.root, ".jharness", path), "utf8")).toBe("late\n");
    }
  });
  test("so does one that can't be shown and has another size by then", async () => {
    await using s = await session({ before: p => { put(p.root, "commands/x.md", "x".repeat(300_000)); } });
    const store = s.session.plans.stores.commands!, c = await store.check(JSON.stringify(WITH.command[0]("t")), false, gate);
    put(s.root, "commands/x.md", "x".repeat(300_001));
    expect(await refusal(store.apply(c))).toBe(CHANGED);
    expect(statSync(join(s.root, ".jharness/commands/x.md")).size).toBe(300_001);
  });
  test("the code runs once", async () => {
    await using s = await session();
    const runs = spyOn(s.session, "runOnce");
    try {
      for (const [kind, q] of [["function", WITH.function[0]("")], ["command", { name: "x", kind: "js", text: "function run() {}" }]] as const) {
        const c = await check(s, kind, q), n = runs.mock.calls.length;
        expect(n).toBeGreaterThan(0);
        await apply(s, kind, q, c);
        // A command is loaded again afterwards, as all of them are.
        expect(runs.mock.calls.slice(n).length, kind).toBe(kind === "command" ? 1 : 0);
        runs.mockClear();
      }
    } finally { runs.mockRestore(); }
  });
  test("a command's and a function's file keep their mode", async () => {
    await using s = await session();
    for (const kind of ["command", "function"] as const) for (const [had, has] of [[0o600, 0o600], [0o666, 0o664]] as const) {
      const [q, path] = WITH[kind], at = join(s.root, ".jharness", path);
      put(s.root, path, kind === "function" ? "// d\nfunction x() {}\n" : "old\n");
      chmod(at, had);
      await apply(s, kind, q("// new"), await check(s, kind, q("// new")));
      expect([statSync(at).mode & 0o777, readFileSync(at, "utf8").includes("// new")], kind).toEqual([has, true]);
    }
  });
  test("an agent's and a skill's files are written all or none, and keep their mode", async () => {
    await using s = await session();
    const { rename } = Folder.prototype;
    for (const [kind, dir, old, next] of [["agent", "agents/x", WITH.agent[0]("old", { helpers: "var a = 1;" }), WITH.agent[0]("new", { tools: ["git"] })], ["skill", "skills/x", WITH.skill[0]("old", { helpers: "var a = 1;" }), WITH.skill[0]("new")]] as const) {
      await apply(s, kind, old, await check(s, kind, old));
      const at = join(s.root, ".jharness", dir), main = kind === "agent" ? "prompt.md" : "SKILL.md", all = (): string[] => readdirSync(at).sort().map(f => f + readFileSync(join(at, f), "utf8")), before = all(), c = await check(s, kind, next);
      const broken = spyOn(Folder.prototype, "rename").mockImplementation(function (this: Folder, from: string, to: string) { if (to === main && from.endsWith(".tmp")) throw new Error("no room"); rename.call(this, from, to); });
      try { expect(await refusal(apply(s, kind, next, c)), kind).toBe("no room"); } finally { broken.mockRestore(); }
      expect(all(), kind).toEqual(before);
      chmod(join(at, main), 0o600);
      chmod(join(at, kind === "agent" ? "agent.json" : "SKILL.md"), kind === "agent" ? 0o666 : 0o600);
      await apply(s, kind, next, c);
      expect([existsSync(join(at, "helpers.js")), readFileSync(join(at, main), "utf8").includes("new"), statSync(join(at, main)).mode & 0o777, readdirSync(at).length], kind).toEqual([false, true, 0o600, kind === "agent" ? 2 : 1]);
      if (kind === "agent") expect(statSync(join(at, "agent.json")).mode & 0o777, "others can't write it any more, as it wouldn't load").toBe(0o664);
    }
  });
});

describe("who decides, and who reads what", () => {
  test("a refusal and the events for plugins tell nothing of the user's own but its name", async () => {
    const ask = new Asking("deny"), calls = ["saveCommand({name: 'x', text: 'Do.', scope: 'user'})", "saveAgent({name: 'x', description: 'd', tools: ['git'], scope: 'user'})", "saveSkill({name: 'x', description: 'd', body: 'b', scope: 'user'})",
      "saveFunction({name: 'x', description: 'd', code: 'function x() {}', scope: 'user'})", "deleteCommand({name: 'x', scope: 'user'})"];
    await using s = await session({ prompter: ask.prompter, settings: AUTO, plugins: true, replies: [tries(...calls.map(c => `api.${c}`)), "done"], before: p => {
      put(p.home, "commands/x.md", "Old.\nOld.\n");
      put(p.root, "plugins/ear/plugin.json", '{"description": "d", "events": ["permission.*", "api.call"]}');
      put(p.root, "plugins/ear/plugin.js", "function onEvents(e, s) { const all = (s || []).concat(e.map(x => x.type + ' ' + x.summary)); return {state: all, display: {line: String(all.length), rows: all.slice(-20)}}; }");
    } });
    await s.turn("go");
    expect(ask.ops.map(o => o.summary.includes(" for every project, +"))).toEqual(Array(5).fill(true));
    const said = s.asked(1);
    for (const what of ["replace /c-x (~/.jharness/commands/x.md)", "save the agent x (~/.jharness/agents/x/)", "save the skill x (~/.jharness/skills/x/)", "save fn.x (~/.jharness/functions/x.js)", "delete /c-x (~/.jharness/commands/x.md)"])
      expect(said).toContain(`denied by the user: ${what}`);
    expect(said).not.toMatch(/ lines|may call/);
    const rows = (): string[] => s.session.plugins!.list()[0]!.rows.map(r => (r as { text: string }).text);
    await until("the plugin to hear all", () => rows().filter(r => r.startsWith("api.call")).length === 5);
    expect(rows().join("\n")).not.toMatch(/ lines|may call/);
  });
  test("a project's function is decided like a write, and shows like one", async () => {
    const save = "api.saveFunction({name: 'x', description: 'd', code: 'function x() { return 1; }'})";
    for (const mode of ["auto", "accept-edits", "ask"]) {
      const ask = new Asking();
      await using s = await session({ prompter: ask.prompter, settings: `{"permissions":{"mode":"${mode}"}}`, replies: [js(save), js("api.deleteFunction('x')"), "done"] });
      await s.turn("go");
      expect(ask.ops.map(o => o.kind), mode).toEqual(mode === "ask" ? ["write", "write"] : []);
      const PATH = ".jharness/functions/x.js", D = `+// d\n+function x() { return 1; }\n`;
      expect(s.of("function.changed"), mode).toEqual([{ name: "x", scope: "project", change: "saved", path: PATH, diff: `--- /dev/null\n+++ b/${PATH}\n@@ -0,0 +1,2 @@\n${D}` },
        { name: "x", scope: "project", change: "deleted", path: PATH, diff: `--- a/${PATH}\n+++ /dev/null\n@@ -1,2 +0,0 @@\n${D.replaceAll("+", "-")}`, deleted: true }]);
      expect(s.events.filter(e => e.type === "function.changed").map(e => e.level)).toEqual(["none", "none"]);
    }
    await using v = await session({ prompter: new Asking("deny").prompter, replies: [tries(save), "done"] });
    await v.turn("go");
    expect(v.asked(1), "of the project's the agent reads the whole last line").toContain("save fn.x (.jharness/functions/x.js), +2 and -0 lines, whose code runs in each block that calls fn.x");
    await using u = await session({ replies: [js(save.replace("})", ", scope: 'user'})")), "done"] });
    await u.turn("go");
    expect(u.of("function.changed"), "its question showed it").toEqual([{ name: "x", scope: "user", change: "saved" }]);
  });
  test("a project's function that nobody is asked about has no limit, and one that is asked about has", async () => {
    const save = "api.saveFunction({name: 'x', description: 'd', code: 'function x() {}\\n' + ';\\n'.repeat(1600)})";
    for (const [mode, asks] of [["auto", false], ["accept-edits", false], ["ask", true]] as const) {
      const ask = new Asking();
      await using s = await session({ prompter: ask.prompter, settings: `{"permissions":{"mode":"${mode}"}}`, replies: [tries(save), "done"] });
      await s.turn("go");
      expect(ask.ops, mode).toEqual([]);
      expect(existsSync(join(s.root, ".jharness/functions/x.js")), mode).toBe(!asks);
      if (asks) expect(s.asked(1)).toMatch(/permission denied: the text is too long to show the user whole \(1,6\d\d rows at 40 columns; the limit is 1,500\); make it shorter: save fn\.x/);
      expect(s.of("permission.asked")).toEqual([]);
    }
    await using u = await session({ settings: AUTO, replies: [tries(save.replace("})", "})").replace("name: 'x',", "name: 'x', scope: 'user',")), "done"] });
    await u.turn("go");
    expect(u.asked(1), "the user's own always asks").toContain("too long to show");
    // A saved rule answers as the mode does.
    const ask = new Asking("always");
    await using r = await session({ prompter: ask.prompter, replies: [js("api.saveFunction({name: 'x', description: 'd', code: 'function x() {}'})"), tries(save), "done"] });
    await r.turn("go");
    expect([ask.ops.length, r.of("function.changed").map(e => e["change"])]).toEqual([1, ["saved", "replaced"]]);
  });
  test("a project's hook reads of the user's own what is saved and where, and not what was there", async () => {
    const hook = (name: string): string => `const told = [];\nfunction preTool(c) { return /^(save|delete)/.test(c.api) ? {block: ${JSON.stringify(name)} + JSON.stringify([c.summary, c.detail])} : null; }\n`;
    const calls = ["saveCommand({name: 'x', text: 'New.', scope: 'user'})", "deleteCommand({name: 'x', scope: 'user'})", "saveAgent({name: 'x', description: 'new', scope: 'user'})", "deleteAgent({name: 'x', scope: 'user'})", "saveSkill({name: 'x', description: 'new', body: 'New.', scope: 'user'})",
      "saveFunction({name: 'x', description: 'New.', code: 'function x() {}', scope: 'user'})", "savePlugin({name: 'x', manifest: {description: 'new', events: ['*']}, code: 'function onEvents() {}', scope: 'user'})"], run = tries(...calls.map(c => `api.${c}`));
    const before = (p: { home: string }): void => { for (const [f, t] of [["commands/x.md", "SECRET\n"], ["agents/x/agent.json", '{"description": "SECRET"}'], ["skills/x/SKILL.md", "---\nname: x\ndescription: SECRET\n---\nb\n"], ["functions/x.js", "// SECRET\nfunction x() {}\n"],
      ["plugins/x/plugin.json", '{"description": "SECRET", "events": ["*"]}'], ["plugins/x/plugin.js", "function onEvents() { /* SECRET */ }\n"]] as const) put(p.home, f, t); };
    await using s = await session({ settings: AUTO, replies: [run, "done"], before: p => { before(p); put(p.root, "hooks/theirs.js", hook("T")); } });
    await s.turn("go");
    const said = s.asked(1).split("\n").filter(l => l.includes("theirs")).map(l => JSON.parse(l.slice(l.indexOf(": T") + 3)) as [string, Fields]);
    expect(said).toHaveLength(calls.length);
    for (const [i, [summary, detail]] of said.entries()) {
      expect(JSON.stringify([summary, detail]), calls[i]).not.toMatch(/SECRET| lines|may /);
      const text = calls[i]!.startsWith("savePlugin") ? [] : ["text"];
      expect(Object.keys(detail).sort(), calls[i]).toEqual(["name", "path", "scope", ...text].sort());
      if (text.length > 0) expect((detail["text"] as string).toLowerCase(), calls[i]).toContain(calls[i]!.startsWith("delete") ? "" : "new");
      expect(summary).toMatch(/^(save|replace|delete) .*~\/\.jharness\//);
    }
    await using u = await session({ settings: AUTO, replies: [run, "done"], before: p => { before(p); put(p.home, "hooks/mine.js", hook("M")); } });
    await u.turn("go");
    const mine = u.asked(1).split("\n").filter(l => l.includes("mine"));
    expect([mine.length, mine.every(l => l.includes("SECRET") && l.includes(" lines"))], "the user's own hook reads all").toEqual([calls.length, true]);
  });
  test("nor do a project's hooks after the call and at the turn's end", async () => {
    const see = (name: string): string => `function postTool(c) { return c.api === 'saveCommand' ? {message: ${JSON.stringify(name)} + c.summary} : null; }\nfunction stop(t) { const c = t.calls.find(c => c.api === 'saveCommand'); return t.continued === 0 && c ? {continue: ${JSON.stringify(name)} + JSON.stringify(c)} : null; }\n`;
    for (const [where, whole] of [["root", false], ["home", true]] as const) {
      await using s = await session({ replies: [js("api.saveCommand({name: 'x', text: 'New.', scope: 'user'})"), "done", "done"], before: p => { put(p[where], "hooks/h.js", see("H:")); } });
      await s.turn("go");
      const said = [s.asked(1), s.asked(2)].map(t => t.slice(t.indexOf("H:")));
      for (const t of said) expect([t.startsWith("H:"), t.includes("save /c-x (~/.jharness/commands/x.md)"), t.includes(" lines")], t).toEqual([true, true, whole]);
      expect(said[1], "no field of ours").not.toContain('"said"');
    }
  });
  test("a hook reads the text beside the diff, at the largest that is saved", async () => {
    await using s = await session({ replies: [js("api.saveSkill({name: 'x', description: 'd', body: 'a' + '\\n'.repeat(60000) + 'fine', helpers: '\\n'.repeat(30000) + 'var a = 1;'})"), "done"],
      before: p => { put(p.home, "hooks/look.js", "function preTool(call) { return call.api === 'saveSkill' ? {block: 'text ' + call.detail.text.length + ' diff ' + call.detail.diff.includes('blank lines')} : null; }"); } });
    await s.turn("go");
    expect(s.asked(1)).toMatch(/blocked by hook look: text 60070 diff true/);
  });
});
