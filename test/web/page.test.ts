// The page's own functions, taken from its script and called without a browser, and what its files say where only a browser would show it.
// scripts/viewer-check.mjs drives real ones.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { finishedLine } from "../../src/cli/finishedline.ts";
import { lookupsLine, programFailed } from "../../src/cli/gitlookups.ts";
import { MainWaits, waitsRow, type MainNow } from "../../src/cli/mainwaits.ts";
import { nameOf } from "../../src/cli/talking.ts";
import { GROUPED } from "../../src/cli/width.ts";
import { kinds } from "../../src/host/diffs.ts";
import type { Fields } from "../../src/events/json.ts";
import { letGoLine } from "../../src/agent/oldresults.ts";
import { LEVELS, levelOf, shows } from "../../src/events/eventlevel.ts";
import { words } from "../../src/events/pieces.ts";
import { event, Ui } from "../cli/ui.ts";

const asset = (name: string): string => readFileSync(join(import.meta.dir, "../../assets/web", name), "utf8");
const app = asset("app.js"), css = asset("app.css"), html = asset("index.html"), worklet = asset("dictation-worklet.js");
/** The functions that stand at the top level of the page's script. */
const page = ((): Record<string, (...args: unknown[]) => any> => {
  const all = [...app.matchAll(/\nfunction (jharness\w+)\([^]*?\n}\n/g)];
  return new Function(`${all.map(m => m[0]).join("")}return { ${all.map(m => m[1]).join(", ")} };`)() as never;
})();
const has = (text: string, ...parts: string[]): void => { for (const p of parts) if (!text.includes(p)) throw new Error("not there: " + p); };
const hasNot = (text: string, ...parts: string[]): void => { for (const p of parts) if (text.includes(p)) throw new Error("there: " + p); };
function between(text: string, from: string, to: string): string {
  const a = text.indexOf(from), b = text.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`no ${from} … ${to}`);
  return text.slice(a, b);
}
const after = (text: string, from: string): string => { has(text, from); return text.slice(text.indexOf(from)); };
const count = (text: string, part: string): number => text.split(part).length - 1;
/** The page's whole script on a stand-in for a browser, which gets events as from the stream. */
function loaded(): { run: (code: string) => unknown; tell: (agent: string, type: string, b?: Fields) => void } {
  const js = createContext({ console: { log() {}, error() {}, warn() {} } }), run = (code: string): unknown => runInContext(code, js);
  run(readFileSync(join(import.meta.dir, "../cli/golden/viewer-dom.js"), "utf8"));
  js["html"] = html.replace("__TOKEN__", "test").replace("__CONTROL__", "");
  run("jharnessTestLoad(html)");
  for (const n of ["highlight.js", "markdown.js", "app.js"]) run(asset(n));
  return { run, tell: (agent, type, b = {}) => {
    const { body, ...envelope } = event(agent, type, b);
    js["line"] = JSON.stringify({ ...envelope, ...body });
    run("jharnessTestFeed(line)");
  } };
}
/** Text never becomes markup or an attribute, and colors come from the theme. */
const onlyText = (): void => hasNot(app, "innerHTML", "insertAdjacentHTML", "outerHTML", "setAttribute", ".style.cssText");
const COLOR = /#[0-9a-fA-F]{3,8}\b|rgb\(/;

/** Spec 269: whose replies main got, in the words of the terminal's line. */
describe("the line that names the finished", () => {
  const line = page["jharnessFinishedLine"]!, text = (parts: { text: string }[]): string => "▸ " + parts.map(p => p.text).join("");
  const one = (label: string, status: string, steps: number): { label: string; status: string; steps: number } => ({ label, status, steps });
  const all = ["done", "error", "max_steps", "no_action", "stopped", "interrupted", "odd_end", ""].map((s, i) => one(`sub-${i + 1}`, s, i));
  test("the page says what the terminal says, but for what only the terminal has", () => {
    for (const auto of [true, false]) for (let from = 0; from < all.length; from++) for (let to = from + 1; to <= all.length; to++) {
      const some = all.slice(from, to), theirs = finishedLine(some, auto), parts = line(some, auto);
      expect(text(parts)).toBe(words(theirs).replace(" (Esc stops it)", "").replace(" (/agents)", ""));
      expect(parts.filter((p: any) => p.bad).map((p: any) => p.text), "what is red").toEqual(theirs.flatMap(p => typeof p !== "string" && p[0] === "error" ? [p[1]] : []));
    }
    expect(text(line([one("sub-2", "done", 14), one("jack", "error", 0)], true))).toBe("▸ sub-2 (done, 14 steps) and jack (failed) finished; the main agent goes on with their replies");
  });
  test("an agent goes by the terminal's name", () => {
    const s = new MainWaits(), labels = page["jharnessFinishedLabels"]!, working = new Set<string>(), tags = new Map<string, string>();
    const same = (names: string[], want: string[]): void => { expect(s.labels(names)).toEqual(want); expect(labels(names, working, tags)).toEqual(want); };
    const start = (n: number, customAgent: string): void => {
      s.onEvent(event(`sub-${n}`, "subagent.started", { task: "t", customAgent, background: true }));
      working.add(`sub-${n}`);
      if (customAgent !== "default") tags.set(`sub-${n}`, customAgent);
    };
    const ends = (n: number): void => { s.onEvent(event(`sub-${n}`, "subagent.completed")); working.delete(`sub-${n}`); };
    start(1, "jack");
    start(2, "default");
    ends(1);
    ends(2);
    same(["sub-1", "sub-2"], ["jack", "sub-2"]);
    start(3, "jack");
    same(["sub-1"], ["sub-1"]);
    ends(3);
    same(["sub-3"], ["jack"]);
    same(["sub-1", "sub-3"], ["sub-1", "sub-3"]);
  });
  test("the page makes it from the events, as the terminal does", () => {
    const { run, tell } = loaded(), u = new Ui({ input: "" }), ends = new Map<string, Fields>();
    const on = (agent: string, type: string, b: Fields = {}): void => { tell(agent, type, b); u.event(agent, type, b); };
    const start = (n: number, customAgent: string): void => on(`sub-${n}`, "subagent.started", { task: "t", customAgent, maxSteps: 9, background: true });
    const end = (n: number, status = "done", steps = 2): void => {
      on(`sub-${n}`, "subagent.completed", { stopReason: status, steps, durationMs: 5 });
      ends.set(`sub-${n}`, { agent: `sub-${n}`, status, steps });
    };
    /** Main's turn with these replies: the page's line, after both said the same. */
    const handed = (auto: boolean, ...agents: string[]): string => {
      on("main", "turn.started", { prompt: "p", ...auto && { auto } });
      // A subagent's turn that begins meanwhile isn't main's.
      on("sub-9", "turn.started", { prompt: "p", ...!auto && { auto: true } });
      const from = u.screen.length;
      on("main", "subagent.delivered", { agents, ended: agents.map(a => ends.get(a)!) });
      const line = lines().at(-1)!;
      expect(line.text).toBe(u.screen.slice(from).trimEnd().replace(" (Esc stops it)", ""));
      expect(line.level).toBe("none");
      return line.text.replace(/ finished; .*/, "") + (line.red.length === 0 ? "" : " red: " + line.red.join());
    };
    const lines = (): { level: string; text: string; red: string[] }[] => JSON.parse(run(`(() => {
      const found = [], walk = e => { if (/^step/.test(e.className || "") && e.textContent.includes(" finished; the main agent ")) found.push(e); else (e.children || []).forEach(walk); };
      walk(document.getElementById("log"));
      return JSON.stringify(found.map(e => ({ level: e.dataset.level, text: e.textContent, red: e.children.filter(c => c.className === "bad").map(c => c.textContent) })));
    })()`) as string);
    start(1, "jack");
    start(2, "default");
    end(1, "error", 0);
    end(2);
    expect(handed(true, "sub-1", "sub-2")).toBe("▸ jack (failed) and sub-2 (done, 2 steps) red: jack (failed)");
    start(3, "jack");
    end(3);
    expect(handed(false, "sub-3"), "the first jack doesn't work any more").toBe("▸ jack (done, 2 steps)");
    on("sub-1", "subagent.continued", { message: "more", background: true });
    start(4, "jack");
    end(4);
    expect(handed(true, "sub-4"), "the first jack works again").toBe("▸ sub-4 (done, 2 steps)");
    end(1, "done", 1);
    expect(handed(true, "sub-1"), "and is the only one again").toBe("▸ jack (done, 1 step)");
    start(5, "jack");
    start(6, "jack");
    end(6);
    expect(handed(true, "sub-6"), "one that has only begun works too").toBe("▸ sub-6 (done, 2 steps)");
    expect(lines().map(l => /main agent (goes on|reads)/.exec(l.text)![1])).toEqual(["goes on", "reads", "goes on", "goes on", "goes on"]);
    end(5);
    tell("main", "turn.started", { prompt: "p" });
    tell("main", "subagent.delivered", { agents: ["sub-1"], level: "all" });
    expect(lines().at(-1), "a log of 0.0.9").toEqual({ level: "none", text: "▸ jack finished; the main agent reads its reply with your message", red: [] });
    has(css, ".step .bad { color: var(--del); }");
  });
});

/** Spec 263: what main waits for, in the words of the terminal's row, and the filter of the menu's cards. */
test("a question's long lines wrap with their spaces, and read from left to right in any script", () => {
  expect(css).toMatch(/\.question pre \{[^}]*white-space: break-spaces;[^}]*overflow-wrap: anywhere;/);
  expect(css).toMatch(/\.question pre span \{[^}]*text-indent: -3ch;[^}]*direction: ltr; unicode-bidi: isolate;/);
  expect(css).toMatch(/\.question pre span\.code \{ unicode-bidi: bidi-override; \}/);
  expect(app).toContain('pre.appendChild(el("span", "", line + "\\n"))');
  expect(app).toContain("card.appendChild(diff(q.diff, true));");
  expect(app).toContain('(cls + (asked && code ? " code" : "")).trim()');
});
test("the page knows a diff's lines by their place, as the terminal does", () => {
  const names: Record<string, string> = { file: "", hunk: "hunk", added: "add", removed: "del", "": "" };
  for (const diff of ["--- a/f\n+++ b/f\n@@ -1,2 +1,5 @@\n a\n--- old\n+++x.y, evil(); // b/g\n+-- z\n+@@ -1 +1 @@\n+[3 more diff lines]\n--- /dev/null\n+++ b/g\n@@ -0,0 +1 @@\n+q\n",
    "@@ -1,42 +1,46 @@\n a\n[… 40 blank lines unchanged …]\n-b\n[… 1,004 blank lines added …]\n+++ c\n", "@@ -0,0 +1,300 @@\n+a\n[103 more diff lines]\n--- a/g\n+++ b/g\n", "@@ -1,9 +1,9 @@\n a\n[… 70 characters not shown …]\n--- a/f\n", "+a\n-b\n", "", "x"]) {
    const all = diff.split("\n");
    expect(page["jharnessDiffLines"]!(diff).map(({ line, cls }: { line: string; cls: string }) => [line, cls])).toEqual(kinds(all).map((k, i) => [all[i], names[k]]));
  }
});
test("only code stands in the order of its text in every script, and JHarness's own settings; all else reads as it is written", () => {
  const of = (path: string, other = path): boolean => page["jharnessDiffLines"]!(`--- a/${path}\n+++ b/${other}\n@@ -1 +1 @@\n-a\n+b\n`).at(-2).code as boolean;
  for (const p of ["README.he.md", "docs/a.txt", "README", "i18n/he.po", "i18n/he.json", "a.yaml", "a.yml", "messages_ar.properties", "he.strings", "a.xml", "a.html", "a.csv", "x.js.md", "js", "docs/jharness/a.json", ".jharness/commands/a.md", "~/.jharness/agents/a/prompt.md", ".jharness/skills/a/SKILL.md"]) expect(of(p), p).toBe(false);
  for (const p of ["a.js", "a.mjs", "a.tsx", "src/A.java", "a.py", "a.sh", "Makefile", "docker/Dockerfile", "CMakeLists.txt", "x.md.js", ".jharness/plugins/a/plugin.json", "app/.jharness/settings.json", "~/.jharness/agents/a/agent.json", ".jharness/commands/a.js"]) expect(of(p), p).toBe(true);
  expect([of("a.md", "a.js"), of("a.js", "a.md")]).toEqual([true, false]);
  const gone = page["jharnessDiffLines"]!("--- a/a.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n--- /dev/null\n+++ b/b.js\n@@ -0,0 +1 @@\n+--- a/c.md\n+x\n") as { line: string; code: boolean }[];
  expect(gone.map(l => l.code), "each file by itself, and no line of one changes it").toEqual([false, false, false, false, false, true, true, true, true, true]);
});

describe("the row and the filter of subagents", () => {
  test("the page says what the terminal says", () => {
    let now = 5_000_000;
    const s = new MainWaits(), on = (n: number, type: string, b: Fields = {}): unknown => s.onEvent(event(`sub-${n}`, type, b));
    s.clock = () => now;
    const start = (n: number, b: Fields = {}): unknown => on(n, "subagent.started", { task: `task ${n}`, customAgent: "default", background: true, ...b });
    const same = (main: MainNow, says: string): void => {
      const w = s.waits(main)!, row = waitsRow(w, { now, columns: 1000, unicode: true, grouping: GROUPED });
      // What the page gets is 5 seconds old.
      const r = page["jharnessWaitsRow"]!({ how: w.how, agents: w.agents.map(a => ({ ...a, ms: now - a.since - 5000 })) }, 5000);
      expect("⧗ " + r.text + (r.next === "" ? "" : " · " + r.next)).toBe(row.replace(/ {3}\/(?:follow|answer|agents).*$/, ""));
      expect(r.text).toStartWith(says);
      expect(r.show).toBe(w.agents.length === 1 ? w.agents[0]!.name : "");
    };
    start(1, { customAgent: "jack" });
    now += 3_725_000;
    same("itself", "main waits for jack · 1h 02m · task 1");
    on(1, "loop.code", { step: 3 });
    same("itself", "main waits for jack · 1h 02m · step 3 · task 1");
    same("written", "jack is still working · 1h 02m");
    start(2);
    now += 65_000;
    same("itself", "main waits for 2 subagents: jack (1h 03m) · sub-2 (1m 05s)");
    on(2, "subagent.waiting", { summary: "q" });
    for (const [main, says] of [["itself", "main waits for 2 subagents: sub-2 (1m 05s, waits for you) · jack"], ["written", "2 subagents are still working: sub-2 ("]] as const) same(main, says);
    on(1, "subagent.completed");
    same("itself", "main waits for sub-2 · 1m 05s · it waits for you");
    same("written", "sub-2 waits for you · 1m 05s");
    on(2, "subagent.completed");
    start(3, { by: "user" });
    now += 9000;
    same("itself", "sub-3 is still working · 9s");
    start(4, { by: "user" });
    same("itself", "2 subagents are still working: sub-3 (9s) · sub-4 (0s)");
    for (const none of [null, undefined, { how: "waits", agents: [] }]) expect(page["jharnessWaitsRow"]!(none, 0)).toBeNull();
  });
  test("the header says that main waits only when it goes on by itself", () => {
    const state = page["jharnessMainState"]!, w = (how: string, n: number): object => ({ how, agents: Array(n).fill({}) });
    expect([state(true, 0, w("waits", 1)), state(true, 2, null), state(false, 0, null), state(false, 0, undefined), state(false, 0, w("waits", 1)), state(false, 0, w("waits", 3)),
      state(false, 0, w("written", 1)), state(false, 0, w("user", 1))]).toEqual(["working", "working, 2 queued", "idle", "idle", "waiting for 1 subagent",
      "waiting for 3 subagents", "idle", "idle"]);
  });
  const some = (...all: string[]): object[] => all.map((status, i) => ({ name: `sub-${i + 1}`, status, task: `task ${i + 1}`, model: "opus", modelId: "claude-opus" }));
  const filter = (agents: object[], chosen: unknown, search = ""): any => page["jharnessAgentFilter"]!(agents, chosen, search);
  const names = (f: any): string => f.agents.map((a: any) => a.name).join(" "), buttons = (f: any): string => f.buttons.filter((b: any) => b.shown).map((b: any) => (b.on ? "*" : "") + b.text).join(" · ");
  test("the buttons count, and choose", () => {
    const all = some("running", "done", "error", "max_steps", "stopped", "interrupted", "no_action", "done");
    expect(buttons(filter(all, null))).toBe("*All 8 · Active 1 · Done 2 · Failed 5");
    expect([filter(all, "active"), filter(all, "done"), filter(all, "failed"), filter(all, "all"), filter(all, "nonsense"), filter(all, "constructor")].map(names))
      .toEqual(["sub-1", "sub-2 sub-8", "sub-3 sub-4 sub-5 sub-6 sub-7", ...Array(3).fill("sub-1 sub-2 sub-3 sub-4 sub-5 sub-6 sub-7 sub-8")]);
    expect(buttons(filter(some("done", "done", "done", "done"), "all"))).toBe("*All 4 · Done 4");
    const few = filter(some("done", "error", "done"), "failed");
    expect([few.row, names(few)], "with 3 there are no buttons, and so no choice").toEqual([false, "sub-1 sub-2 sub-3"]);
  });
  test("a chosen group that is empty says so", () => {
    const f = filter(some("done", "done", "error", "done"), "active");
    expect([buttons(f), names(f), f.none]).toEqual(["All 4 · *Active 0 · Done 3 · Failed 1", "", "No active subagents"]);
    expect(filter([], "active").none).toBe("");
  });
  test("one that waits for an answer always shows", () => {
    const f = filter(some("done", "waiting", "running", "done"), "failed");
    expect([names(f), f.none]).toEqual(["sub-2", "No failed subagents"]);
    const all = some(...Array(9).fill("done"), "waiting");
    expect(names(filter(all, "done", "task 3"))).toBe("sub-3 sub-10");
  });
  test("the search looks in name, task and model from 10 on", () => {
    const all = some(...Array(10).fill("done")) as Record<string, string>[];
    Object.assign(all[3]!, { customAgent: "Tester", model: "local", modelId: "qwen3" });
    expect(["  TESTER ", "QWEN", "local", "task 7", "sub-2"].map(s => names(filter(all, "all", s)))).toEqual(["sub-4", "sub-4", "sub-4", "sub-7", "sub-2"]);
    expect(filter(all, "all", "nowhere").none).toBe("No subagent found");
    expect([filter(all.slice(1), "all", "nowhere").find, filter(all.slice(1), "all", "nowhere").agents.length], "with 9 there is no field").toEqual([false, 9]);
  });
  test("the choice is kept, and Reset clears it", () => {
    has(app, 'agentChoice = stored("jharness.agents")', 'store("jharness.agents", id)', 'onReset.push(() => { agentChoice = null; agentSearch.value = ""; drawAgents(); });');
    has(html, 'id="agentFilter" class="filter hidden" role="group"', 'id="agentSearch" class="hidden" type="search"', 'id="waits" class="waits hidden"');
    expect(html.indexOf('id="questions"'), "under the questions").toBeLessThan(html.indexOf('id="waits"'));
    expect(html.indexOf('id="waits"'), "above the message box").toBeLessThan(html.indexOf('id="message"'));
    expect(between(css, "/* Spec 263: what", "/* Spec 145: dictation.") + between(css, "/* Spec 263: the filter", "/* Spec 133:")).not.toMatch(COLOR);
  });
});

describe("ViewerAgentCardsTest", () => {
  const card = (a: object): any => page["jharnessAgentCard"]!(a), meta = (a: object): string => card(a).meta.join("|");
  test("elapsedTimeReads", () => {
    expect([undefined, 999, 45000, 59999, 60000, 150000, 3599000, 3600000, 3900000, 90060000].map(ms => page["jharnessElapsed"]!(ms)))
      .toEqual(["0s", "0s", "45s", "59s", "1m", "2m", "59m", "1h", "1h 5m", "25h 1m"]);
  });
  test("liveAgentsComeFirstThenNewest", () => {
    const all = ["done", "running", "error", "waiting", "stopped"].map((status, i) => ({ name: `sub-${i + 1}`, status }));
    expect(page["jharnessAgentOrder"]!(all).map((a: { name: string }) => a.name)).toEqual(["sub-4", "sub-2", "sub-5", "sub-3", "sub-1"]);
  });
  test("aCardHasItsRows", () => {
    const runs = { name: "sub-3", customAgent: "jack", status: "running", steps: 1, durationMs: 125000, task: "Write the CSS",
      current: "write css/style.css (40 bytes)", reply: "" };
    expect(card(runs)).toMatchObject({ name: "sub-3", pill: { cls: "running", icon: "●" }, elapsed: "2m", task: "Write the CSS", live: true,
      now: "Now: write css/style.css (40 bytes)", reply: "" });
    expect(meta(runs)).toBe("jack|1 step");
    const done = { name: "sub-1", customAgent: "default", status: "done", steps: 3, durationMs: 45000, task: "t", current: "", reply: "Found three notes." };
    expect(meta(done)).toBe("3 steps");
    expect(card(done)).toMatchObject({ reply: "Found three notes.", now: "", live: false });
  });
  test("aCardNamesItsModel", () => {
    const opus = { name: "sub-1", status: "done", steps: 8, durationMs: 23000, model: "opus", modelId: "claude-opus-4" },
      long = "a-very-long-profile-name-for-tests";
    expect(card(opus).model).toEqual({ label: "opus", title: "opus (claude-opus-4)" });
    expect(meta(opus)).toBe("8 steps");
    for (const [profile, id, label, title] of [["qwen", "qwen", "qwen", "qwen"], ["replay", "", "replay", "replay"], ["session", undefined, "", ""],
      [undefined, "m-1", "m-1", "m-1"],
      [long, "x", "a-very-long-profile-nam…", long + " (x)"]]) expect(page["jharnessModelName"]!(profile, id), String(profile)).toEqual({ label, title });
    has(app, 'm.title = "model: " + c.model.title;', '(m ? " on " + m : "")');
  });
  test("finishedOpenAgentsCanBeClosed", () => {
    for (const [a, closable, says] of [[{ status: "done", steps: 2, open: true, talkedTo: false }, true, "2 steps"],
      [{ status: "done", steps: 2, open: false }, false, "2 steps|closed"],
      [{ status: "running", steps: 1, open: true }, false, "1 step"], [{ status: "done", steps: 1, open: true, talkedTo: true }, false, "1 step"],
        [{ status: "stopped", steps: 1 }, false, "1 step"]] as const) {
      expect(card({ name: "sub-1", ...a }).closable, JSON.stringify(a)).toBe(closable);
      expect(meta({ name: "sub-1", ...a })).toBe(says);
    }
    has(app, 'act("agent.close", { name: a.name })', 'case "subagent.closed":');
  });
  test("a stop is no error of the model's: the turn's own line says it", () => {
    const steps: unknown[][] = [], show = new Function("ev", "step", between(app, 'case "model.error":', "break;").slice('case "model.error":'.length));
    for (const message of ["interrupted", "gave up"]) show({ message }, (_: unknown, ...a: unknown[]) => steps.push(a));
    expect(steps).toEqual([["model error: gave up", "bad"]]);
  });
  test("everyStatusHasAPill", () => {
    for (const [status, cls, label] of [["running", "running", "running"], ["waiting", "waiting", "waiting"], ["done", "done", "done"],
      ["stopped", "stopped", "stopped"], ["interrupted", "stopped", "interrupted"],
      ["error", "failed", "failed"], ["max_steps", "failed", "out of steps"], ["no_action", "failed", "no result"], ["odd_one", "stopped", "odd one"]]) {
      const { pill } = card({ name: "sub-1", status, steps: 0 });
      expect(pill).toMatchObject({ cls, label });
      expect(pill.icon).not.toBe("");
    }
    expect(card({ name: "sub-2", status: "waiting", steps: 2, current: "write a.txt (1 bytes)" }).now).toBe("Asks: write a.txt (1 bytes)");
  });
  test("cardsAreSafeAndThemed", () => {
    onlyText();
    has(app, "jharnessAgentOrder(f.agents).map(agentCard)", "setInterval(tick, 1000)", "clocks.took(st.agents);", 'expanded.has(c.name) ? "less" : "more"');
    has(css, ".card-task.clamped { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;");
    const cards = after(css, "/* Spec 131");
    expect(cards).not.toMatch(COLOR);
    has(cards, ...["accent", "warn", "add", "del", "dim"].map(r => `var(--${r})`));
  });
  /** An observer that changes sizes in its callback makes WebKit report a loop; the pin only scrolls, before the paint. */
  test("resizeObserversDeferTheirWork", () => {
    const at = [...app.matchAll(/new ResizeObserver\([^]{0,100}/g)].map(m => m[0]);
    expect(at.length).toBeGreaterThanOrEqual(2);
    for (const o of at) if (o.startsWith("new ResizeObserver(pin)")) expect(between(app, "  function pin() {", "\n  }\n")).not.toMatch(
      /style|classList|textContent|innerHTML|appendChild|setProperty/);
      else has(o, "requestAnimationFrame");
  });
});

describe("ViewerBranchTest", () => {
  const where = page["jharnessWhere"]!;
  test("theHeaderNamesTheBranch", () => {
    for (const [w, says] of [[{ workspace: "/src/menu.stream", branch: "master", trusted: true }, "/src/menu.stream (master) · trusted"],
      [{ workspace: "/src/menu.stream", branch: "3714d5d", trusted: false, offline: true }, "/src/menu.stream (3714d5d) · not trusted · offline"],
        [{ workspace: "/src/plain", branch: null, trusted: true }, "/src/plain · trusted"],
      [{ workspace: "/w", trusted: true }, "/w · trusted"], [{ workspace: "/w", branch: "b".repeat(40), trusted: true },
        `/w (${"b".repeat(31)}…) · trusted`]] as const) expect(where(w)).toBe(says);
  });
  test("controlsInTheNameAreReplaced",
    () => { expect(where({ workspace: "/w", branch: "x\x1b]0;p\x07\x1b[2J\x9b\u202eabc", trusted: true })).toBe("/w (x?]0;p??[2J??abc) · trusted"); });
  test("thePageSetsItWithTextContent", () => { has(app, "where.title = jharnessWhere(placed);", "put(whereRest, narrow.matches ? where.title.slice(path.length) : \"\");", 'case "git.branch":', "st.branch !== undefined");
    onlyText(); });
});

describe("ViewerEventsTest", () => {
  test("theFilterMatchesTheTerminals", () => {
    for (const c of LEVELS) for (const l of [...LEVELS, "bogus", "", undefined]) expect(page["jharnessShows"]!(c, l), `${c} ${l}`).toBe(l === undefined
      ? c === "all" : shows(c, l));
  });
  test("codeWithoutItsOpeningLine", () => {
    for (const [e, says] of [[{ step: 1, lines: 1 }, "step 1: running 1 line"],
      [{ step: 2, lines: 3, fence: "missing" }, "step 2: running 3 lines (the js line before them was missing)"],
      [{ step: 3, lines: 1, fence: "missing" }, "step 3: running 1 line (the js line before it was missing)"]] as const) expect(page["jharnessCodeStep"]!(e)).toBe(says);
    const reason = "code outside a code block", first = `that code didn't run (${reason}); asking for it in a js block`;
    expect(page["jharnessNudgeLine"]!({ reason }), "a log from before the attempts").toBe(first);
    expect(page["jharnessNudgeLine"]!({ reason, attempt: 1 })).toBe(first);
    expect(page["jharnessNudgeLine"]!({ reason, attempt: 2 })).toBe(`that code didn't run (${reason}); asking again for it in a js block`);
    has(app, "step(ev, jharnessCodeStep(ev));", "step(ev, jharnessNudgeLine(ev));");
  });
  test("theStoredChoice", () => {
    for (const [now, before, choice] of [["all", null, "all"], ["none", "on", "none"], [null, "on", "details"], [null, "off", "steps"],
      ["loud", null, "steps"]]) expect(page["jharnessEventsChoice"]!(now, before)).toBe(choice);
  });
  test("theAgentChoicesAreFollows", () => {
    expect(page["jharnessAgentChoices"]!([{ name: "sub-1", customAgent: "jack" }, { name: "sub-2", customAgent: "default" }, { name: "sub-1" },
      { name: "plugin-x" }, { name: "dictation" }]))
      .toEqual([{ value: "main", label: "main" }, { value: "sub-1", label: "jack (sub-1)" }, { value: "sub-2", label: "sub-2" }, { value: "", label: "all" }]);
    expect(page["jharnessAgentChoices"]!(null).map((c: { label: string }) => c.label)).toEqual(["main", "all"]);
  });
  test("theViewHasAnEventsSelect", () => {
    const view = between(html, '<details id="pView"', "</details>"), select = between(view, '<select id="events"', "</select>");
    expect([...select.matchAll(/<option value="(\w+)"/g)].map(m => m[1]!)).toEqual([...LEVELS]);
    has(select, '<option value="steps" selected>');
    hasNot(view, 'id="details"', 'id="raw"', "every event");
    has(view, '<input type="checkbox" id="thinking"> thinking',
      '<select id="agent"><option value="main">main</option><option value="" selected>all</option></select>');
  });
  test("thePageFiltersByTheLevelOnly", () => {
    has(app, 'node.dataset.level = level || ev.level || "all";', "!jharnessShows(eventsSel.value, node.dataset.level)",
      'eventsSel.value = jharnessEventsChoice(stored("jharness.events"), stored("jharness.details"));',
      'store("jharness.events", eventsSel.value); filterAll();', 'add(ev, raw, "all");');
    hasNot(app, "jharnessDetail", 'classList.contains("detail")');
  });
  // Spec 262, AC-03.
  test("aCallsLookupsAreOneLineThatOpens", () => {
    for (const [l, says] of [[{ checks: 1, ms: 4, failed: 1 }, "git add: 1 check, 4 ms, 1 failed"], [{ checks: 15, ms: 190, failed: 0 }, "git add: 15 checks, 190 ms"]] as const)
      expect([page["jharnessLookupsLine"]!({ what: "git add", ...l }), lookupsLine({ what: "git add", ...l })]).toEqual([says, says]);
    for (const b of [{ exitCode: 0 }, { exitCode: 1, output: " \n" }, { exitCode: 1, output: "x" }, { exitCode: 128, output: "" }, { exitCode: -1, timedOut: true }, { exitCode: -1, cancelled: true }])
      expect(page["jharnessProgramFailed"]!(b), JSON.stringify(b)).toBe(programFailed(b));

    const { run, tell } = loaded();
    const git = (agent: string, args: string[], b: Fields = {}): void => {
      const about = b["lookup"] === undefined ? {} : { lookup: b["lookup"] };
      tell(agent, "process.started", { executable: "git", args: ["-c", "core.x=y", "--no-pager", ...args], ...about });
      tell(agent, "process.completed", { executable: "git", exitCode: 0, durationMs: 10, timedOut: false, output: "", ...b });
    };
    const groups = (): { agent: string; level: string; open: boolean; line: string; each: string[] }[] => JSON.parse(run(`(() => {
      const found = [], walk = e => { if (e.classList && e.classList.contains("lookups")) found.push(e); (e.children || []).forEach(walk); };
      walk(document.getElementById("log"));
      return JSON.stringify(found.map(d => ({ agent: d.dataset.agent, level: d.dataset.level, open: d.open, line: d.children[0].textContent,
        each: d.children.slice(1).map(c => c.className + ": " + c.textContent) })));
    })()`) as string);
    git("main", ["rev-parse", "--git-dir"], { lookup: "git add" });
    git("main", ["config", "--list"], { lookup: "git add", exitCode: 128, output: "fatal: x" });
    git("sub-1", ["ls-files"], { lookup: "git log" });
    git("main", ["ls-files", "-o"], { lookup: "git add" });
    git("main", ["update-index", "a.txt"]);
    tell("main", "api.call", { api: "readFile", status: "ok", summary: "a.txt" });
    git("main", ["ls-files", "-k", "\u202egnp.\u001b[31m\u0085"], { lookup: "git add" });
    tell("main", "api.call", { api: "git", status: "ok", summary: "git add a.txt", lookup: "git add" });
    git("main", ["rev-parse", "--git-dir"], { lookup: "git add" });
    expect(groups()).toEqual([
      { agent: "main", level: "details", open: false, line: "git add: 4 checks, 40 ms, 1 failed",
        each: ["step: git rev-parse --git-dir exited 0 in 10 ms", "step bad: git config --list exited 128 in 10 ms", "step: git ls-files -o exited 0 in 10 ms",
          // A name can't turn the line around.
          "step: git ls-files -k ?gnp.?[31m? exited 0 in 10 ms"] },
      { agent: "sub-1", level: "details", open: false, line: "[sub-1]git log: 1 check, 10 ms", each: ["step: git ls-files exited 0 in 10 ms"] },
      { agent: "main", level: "details", open: false, line: "git add: 1 check, 10 ms", each: ["step: git rev-parse --git-dir exited 0 in 10 ms"] },
    ]);
    // The git that does the work has its own line, and the lookups have no others.
    const text = String(run('document.getElementById("log").textContent'));
    expect([count(text, "▸ git exited 0"), count(text, "process.completed"), count(text, "api.call")]).toEqual([1, 1, 2]);
  });
  test("old results that went", () => {
    for (const [results, says] of [[14, "let go of 14 old results: about 82,000 → 31,000 tokens"], [1, "let go of 1 old result: about 82,000 → 31,000 tokens"]] as const) {
      expect(page["jharnessLetGoLine"]!({ results, tokensBefore: 82000, tokensAfter: 31000 })).toBe(says);
      expect(letGoLine({ results, tokensBefore: 82000, tokensAfter: 31000 }), "as the terminal says it").toBe(says);
    }
    has(app, 'case "context.let_go":\n        step(ev, jharnessLetGoLine(ev));');
  });
  test("/reviewer on and off", () => {
    const says = page["jharnessReviewerLine"]!;
    expect([says({ on: true, checks: true }), says({ on: true, checks: false })]).toEqual(["reviewer on", "reviewer on"]);
    expect(says({ on: false, checks: true })).toBe("reviewer's scores off for this session; the rule checks still ask");
    expect(says({ on: false, checks: false })).toBe("reviewer's scores off for this session; no rule checks run either");
    has(app, 'case "reviewer.toggled":\n        onMain(step(ev, jharnessReviewerLine(ev)));');
  });
  test("checkLines", () => {
    for (const [e, says] of [[{ check: "maven test", outcome: "failed", exitCode: 1, durationMs: 2100, summary: "[ERROR] boom" },
      "check maven test: failed (exit 1, 2.1 s) — [ERROR] boom"],
      [{ check: "lint", outcome: "passed", durationMs: 300, summary: "" }, "check lint: passed (0.3 s)"],
        [{ check: "lint", outcome: "failed", timedOut: true, exitCode: -1, durationMs: 120000 }, "check lint: failed (timed out, 120.0 s)"],
      [{ check: "x", outcome: "error", summary: "no tool x" }, "check x: could not run — no tool x"]] as const) expect(page["jharnessCheckLine"]!(e)).toBe(
        says);
    has(app, 'case "check.finished":\n        step(ev, jharnessCheckLine(ev), ev.outcome === "passed" ? "" : "bad");');
  });
});

describe("ViewerFollowTest", () => {
  const all = (want: boolean, ...cases: [before: boolean, moved: number, gap: number, up?: "no" | "asked" | "went", pulled?: boolean][]): void =>
    { for (const [before, moved, gap, up = "no", pulled = false] of cases) expect(page["jharnessFollowing"]!(before, moved, gap, up, pulled), [before, moved, gap, up, pulled].join(" ")).toBe(want); };
  test("growthAndOwnScrollsKeepFollowing", () => {
    // The late event of its own scroll, a way down, and a page that got shorter.
    all(true, [true, 0, 600], [true, -0.9, 55], [true, 600, 0], [true, 600, 300], [true, -400, 0], [true, -2, 0.4]);
    all(false, [false, 0, 0], [false, 0.9, 0, "went"], [false, -400, 0]);
  });
  test("movingUpStops", () => all(false, [true, -100, 100], [true, -20, 20], [true, -2, 2], [true, -1, 1], [false, -100, 600], [false, 100, 500]));
  test("theBottomResumes", () => {
    all(true, [false, 600, 0], [false, 590, 30], [false, 600, 2, "went"]);
    // After a way up only the end itself counts, and before the move that a sign asks for nothing does.
    all(false, [false, 20, 30, "went"], [false, 590, 41], [false, 22, 0, "asked"]);
  });
  test("aPageThatBouncesBackIsStillFollowed", () => { all(true, [true, -30, 33, "no", true]); all(false, [true, -30, 33], [false, -30, 33, "no", true]); });
  test("oneMechanismPinsTheView", () => {
    has(app, 'new ResizeObserver(pin).observe(document.querySelector(".content"));', 'if (taller && up !== "asked" && gap() < 1) follow(); else pin();',
      'window.scrollTo({ top: pageEl.scrollHeight, behavior: "auto" });', "if (!following) return;",
      'if (!node.classList.contains("hidden")) arrived();', "JHarnessMarkdown.render(body, body.raw);\n    });\n    arrived();");
    expect(count(app, "scrollTo(")).toBe(1);
    hasNot(app, "atBottom");
  });
  test("theReadersIntentCounts", () => {
    has(app, 'window.addEventListener("wheel", e => { if (e.deltaY && !e.ctrlKey && !e.shiftKey) sign(e.target, e.deltaY < 0); }, { passive: true });', 'window.addEventListener("touchmove"',
      'e.key === "PageUp" || e.key === "ArrowUp" || e.key === "Home"', 'else if (e.key === "End") follow();', "/^(TEXTAREA|SELECT)$/.test(t.tagName)", "if (e.defaultPrevented",
      "if (upwards) following = pulled = false;");
    // Nothing takes a sign back.
    hasNot(between(app, "// Spec 133: the view follows", "// Spec 115: the menu on the left"), "setTimeout", "performance.now");
    has(css, "overscroll-behavior: contain; border-right");
  });
  test("theJumpButton", () => {
    has(html, '<div id="jump" class="jump hidden">', '<button id="jumpBtn" type="button"', "Jump to latest");
    has(app, 'document.getElementById("jumpBtn").addEventListener("click", follow);',
      "function follow() { following = true; up = \"no\"; pulled = false; showJump(false); pin(); }", "if (!following) showJump(true);",
      'document.documentElement.style.setProperty("--footer", footer.offsetHeight + "px")');
    has(css, ".jump.hidden { display: none; }", ".jump { position: sticky; bottom: var(--footer, 0px);");
    const rules = after(css, "/* Spec 133");
    expect(rules).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    has(rules, "var(--card)", "var(--fg)", "var(--accent)");
    onlyText();
    hasNot(html, "style=");
  });
});

describe("ViewerHookStepsTest", () => {
  test("eachStepHasALine", () => {
    for (const [type, e, cls, text] of [
      ["proposed", { rule: "Never edit package-lock.json.", hookable: true, name: "no-lock-edits", cases: 4, path: "~/.jharness/hooks/no-lock-edits.js" }, "",
        "hook no-lock-edits drafted for: Never edit package-lock.json. (4 cases, ~/.jharness/hooks/no-lock-edits.js)"],
      ["proposed", { rule: "Use clear names.", hookable: false, reason: "taste" }, "ask", "no hook for: Use clear names. — taste"],
        ["tested", { name: "no-lock-edits", passed: 4, failed: 0 }, "", "hook no-lock-edits tested: 4 of 4 cases passed"],
      ["tested", { name: "x", passed: 1, failed: 1 }, "bad", "hook x tested: 1 of 2 cases passed"], ["saved", { name: "x", path: ".jharness/hooks/x.js" }, "",
        "hook x saved to .jharness/hooks/x.js; it loads at the next start"],
      ["declined", { by: "user", reason: "the user said no" }, "ask", "hook not saved (user): the user said no"],
        ["declined", { by: "trust", reason: "untrusted" }, "bad", "hook not saved (trust): untrusted"],
    ] as const) expect(page["jharnessHookStep"]!({ type: "hook." + type, ...e })).toMatchObject({ cls, text });
  });
  test("thePageUsesItForTheFourEvents", () => has(app, ...["proposed", "tested", "saved", "declined"].map(t => `case "hook.${t}"`),
    "const h = jharnessHookStep(ev);\n        step(ev, h.text, h.cls);"));
});

describe("ViewerMarkdownTest", () => {
  const md = new Function(readFileSync(join(import.meta.dir, "../cli/golden/fake-dom.js"), "utf8") + asset("markdown.js")
    + "\nreturn md;")() as (text: string) => string;
  const all = (...cases: [text: string, shows: string][]): void => { for (const [text, shown] of cases) expect(md(text), text).toBe(shown); };
  test("inlineMarks", () => all(["This is **JHarness**, *really* an `api` object, ~~not~~ _so_.",
    "<p>This is <strong>JHarness</strong>, <em>really</em> an <code>api</code> object, <del>not</del> <em>so</em>.</p>"],
    ["snake_case_name and 2 * 3 * 4", "<p>snake_case_name and 2 * 3 * 4</p>"], ["`a **b**`", "<p><code>a **b**</code></p>"]));
  test("blocks", () => all(["# Title\none\ntwo\n\nthree", '<h3 class="md-h">Title</h3><p>one<br>two</p><p>three</p>'],
    ["```js\nconst a = 1;\n**not bold**\n```\nafter", '<pre class="code" lang="js"><code>const a = 1;\n**not bold**</code></pre><p>after</p>'],
    ["```\nstill streaming", '<pre class="code"><code>still streaming</code></pre>'], ["> quoted\n\n---", "<blockquote><p>quoted</p></blockquote><hr>"]));
  test("lists", () => all(["- **What**: it runs\n- two\n  - nested", "<ul><li><strong>What</strong>: it runs</li><li>two<ul><li>nested</li></ul></li></ul>"],
    ["3. three\n4. four", '<ol start="3"><li>three</li><li>four</li></ol>']));
  test("tables", () => all(["| A | B |\n| --- | --- |\n| `x` | y |",
    '<div class="table"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><code>x</code></td><td>y</td></tr></tbody></table></div>']));
  test("linksOnlyForWebAddresses",
    () => all(["a [GraalJS](https://graalvm.github.io/graal-js/) sandbox",
      '<p>a <a href="https://graalvm.github.io/graal-js/" rel="noopener noreferrer">GraalJS</a> sandbox</p>'],
    ["see https://example.com/x.", '<p>see <a href="https://example.com/x" rel="noopener noreferrer">https://example.com/x</a>.</p>'],
      ["[click](javascript:alert`1`)", "<p>click</p>"], ["[x](data:text/html,hi)", "<p>x</p>"]));
  test("emptyCodeBlocksInARowAreOneLine", () => all(["a\n\n```js\n```\n\n```js\n```\n```\n\n```\nb", '<p>a</p><p class="empties">3 empty code blocks</p><p>b</p>'],
    ["```js\n1\n```" + "\n\n```js\n```".repeat(400), '<pre class="code" lang="js"><code>1</code></pre><p class="empties">400 empty code blocks</p>'],
    ["```js\n```\nb", '<pre class="code" lang="js"><code></code></pre><p>b</p>'],
    ["```\n```\n~~~\n~~~\n```js\n1\n```", '<p class="empties">2 empty code blocks</p><pre class="code" lang="js"><code>1</code></pre>'],
    ["```\n```\n```\n```\n```", '<p class="empties">2 empty code blocks</p><pre class="code"><code></code></pre>']));
  test("markupStaysText", () => all(["<img src=x onerror=alert(1)> **<b>**", "<p>&lt;img src=x onerror=alert(1)&gt; <strong>&lt;b&gt;</strong></p>"]));
});

describe("ViewerMenuSectionsTest", () => {
  const menu = between(html, '<aside id="menu"', "</aside>"), header = between(html, "<header>", "</header>");
  test("everySectionCollapses", () => {
    hasNot(menu, "<section", "<h2");
    expect(menu).not.toMatch(/<details[^>]* open/);
    const found = [...menu.matchAll(
      /<details id="(\w+)"(?: class="ctl hidden")? data-section="(\w+)"><summary>([^<]*)(?:<span id="\w+" class="status"><\/span>)?<\/summary>/g)].map(m =>
        `${m[1]}=${m[2]}:${m[3]!.trim()}`);
    expect(found).toEqual(["pView=view:View", "pSession=session:Session", "pAgents=agents:Agents", "pTodos=todos:Todos", "pCmds=commands:Commands",
      "pProcs=processes:Processes"]);
    expect(count(menu, "<details ")).toBe(found.length);
    has(css, "#menu > details:first-child { border-top: 0; margin-top: 0; padding-top: 0; }");
  });
  test("storedSectionsAreChecked", () => {
    const x = "x".repeat(73);
    for (const [stored, wanted] of [[null, []], [undefined, []], ["", []], ["not json", []], ['{"view":true}', []], ['"view"', []],
      ['["view","agents","view","plugin:changes"]', ["view", "agents", "plugin:changes"]],
      ['["session",1,null,{},"View","menu","plugin:","todos "]', ["session"]], ['["todos","commands","processes"]', ["todos", "commands", "processes"]],
        ['["todo:sub-1","-todo:main","-view","todo:"]', ["todo:sub-1", "-todo:main"]],
      ['["plugin:a\\u0007b","plugin:a\\nb"]', []], [JSON.stringify(["plugin:" + x, "plugin:x" + x]), ["plugin:" + x]]] as const) expect(
        page["jharnessSections"]!(stored), String(stored)).toEqual(wanted as unknown);
    expect(page["jharnessSections"]!(JSON.stringify(Array.from({ length: 100 }, (_, i) => "plugin:p" + i)))).toHaveLength(64);
  });
  test("openStateIsRememberedAndReset", () => {
    has(app, 'const openSections = new Set(jharnessSections(stored("jharness.sections")));', 'store("jharness.sections", JSON.stringify([...openSections]));',
      'document.querySelectorAll("#menu > details[data-section]").forEach(d => section(d, d.dataset.section));', 'section(sec, "plugin:" + name);',
        'nAgents.classList.toggle("warn", waiting > 0);');
    hasNot(app, "pluginOpen");
    has(between(app, 'document.getElementById("resetPrefs").addEventListener("click"', "});"), "closeSections();", "onReset.forEach(f => f());");
    expect(app, "no section opens from the script").not.toMatch(
      /\.open = (?!atDefault\(\) \? byDefault : !byDefault;|d\.dataset\.openDefault === "1"|opened\.has)/);
    has(css, "aside summary .status.warn { color: var(--warn); }");
    has(html, "the line that says which link this is comes back, and the menu&rsquo;s sections close.");
  });
  test("busyIsInTheHeader", () => {
    has(header, '<span id="whereRest"></span></span></span><span id="statusLine"></span><span id="busy"></span></div>');
    expect(count(html, 'id="busy"')).toBe(1);
    has(css, '#busy:not(:empty)::before { content: " · "; }');
  });
  test("dictationKeyInSettings", () => {
    const dialog = between(html, '<dialog id="settings"', "</dialog>");
    has(dialog, '<section class="set-section hidden" id="setDictation" aria-labelledby="setDictationTitle">');
    expect(dialog.indexOf('id="setDictation"')).toBeLessThan(dialog.indexOf('id="setReset"'));
    expect(app.indexOf("dictationKeyField(setDictation);"), "on the control link only").toBeGreaterThan(app.indexOf("if (control) {"));
    has(app, 'setDictation.classList.remove("hidden");');
    hasNot(app, "#menu section");
    hasNot(css, "aside .dict-key");
    has(css, ".dict-key { display: flex;");
  });
  test("gearIcon", () => {
    const gear = between(header, '<button id="settingsBtn"', "</button>");
    has(gear, 'aria-label="Settings"', '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">', 'fill="currentColor" fill-rule="evenodd"');
    expect(count(gear, " L") + 1, "eight teeth of four corners").toBe(32);
    hasNot(gear, "href", "url(", "<image", "<use");
  });
  test("todoGroups", () => {
    const agents = [{ name: "sub-1", customAgent: "tester", status: "running" }, { name: "sub-2", customAgent: "default", status: "waiting" },
      { name: "sub-3", status: "done" }, { name: "sub-4", status: "done" }];
    const items = (...s: string[]): object[] => s.map(status => ({ status, text: "x" }));
    const todos = { main: items("done", "pending"), "sub-1": items("done", "done", "in_progress", "pending", "pending"), "sub-4": items("pending") };
    const groups = (a: unknown, t: unknown, only: string): string[] => page["jharnessTodoGroups"]!(a, t,
      only).map((g: { agent: string; title: string; rows: unknown[] }) => `${g.agent}|${g.title}|${g.rows.length}`);
    expect(groups(agents, todos, ""), "a finished one without items is left out").toEqual(["main|main · 1/2|2", "sub-1|tester (sub-1) · 2/5|5",
      "sub-2|sub-2 · no todo items|0", "sub-4|sub-4 · 0/1|1"]);
    expect(groups(agents, todos, "sub-1")).toEqual(["sub-1|tester (sub-1) · 2/5|5"]);
    expect(groups(agents, todos, "main")).toEqual(["main|main · 1/2|2"]);
    expect(groups(agents, todos, "sub-3")).toEqual(["sub-3|sub-3 · no todo items|0"]);
    for (const none of [[[], {}], [null, null]]) expect(groups(none[0], none[1], "")).toEqual(["main|main · no todo items|0"]);
    expect(groups([{ name: "constructor", status: "running" }, { name: 3, status: "running" }, null], {}, "")).toEqual(["main|main · no todo items|0",
      "constructor|constructor · no todo items|0"]);
  });
  test("todoPanelWiring", () => {
    has(app, 'section(box, "todo:" + g.agent, g.agent === "main");', "jharnessTodoGroups(st.agents, st.todos, agentSel.value)",
      'agentSel.addEventListener("change", drawTodos);',
      'iconButton("iconCheck", "Mark item " + at + " done"', 'iconButton("iconTrash", "Remove item " + at, ', "b.ariaLabel = name;", "b.title = name;");
    hasNot(app, 'button("Done"', 'button("Remove"');
    for (const id of ["iconCheck", "iconTrash"]) { const t = between(html, `<template id="${id}"><svg `, "</template>");
      has(t, 'stroke="currentColor"', 'aria-hidden="true"'); hasNot(t, "href", "url("); }
    has(html, '<button id="todoBtn" type="button" class="icon-btn" aria-label="Add the item" title="Add the item">');
    has(css, "aside button.icon-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }", "aside button.icon-btn { display: inline-flex;",
      "aside button.deny, footer button.deny { color: var(--del); }");
  });
});

describe("ViewerPluginsTest", () => {
  const draw = between(app, "function drawPlugins()", "\n  }\n");
  type Plugins = Record<string, any>;
  const apply = (ps: Plugins, type: string, more: object): boolean => page["jharnessPluginApply"]!(ps, { type, ...more });
  const loaded = (...names: string[]): Plugins => { const ps: Plugins = {};
    apply(ps, "plugins.loaded", { plugins: names.map(name => ({ name, description: "d" })) }); return ps; };
  test("eventsBuildEachPluginsSection", () => {
    const ps = loaded("changes", "p"), shown = { line: "main · 2 files", badge: "2", rows: ["a", { text: "b", tone: "warn" }],
      actions: [{ id: "review", kind: "send" }] };
    apply(ps, "plugins.display", { plugin: "changes", ...shown });
    expect(ps["changes"]).toEqual({ ...shown, calls: [], status: "on", asking: "", error: "", description: "d" });
    for (const [on, status] of [[false, "off"], [true, "on"]]) { apply(ps, "plugins.toggled", { plugin: "p", on, by: "browser" });
      expect(ps["p"].status).toBe(status); }
    for (let i = 1; i <= 6; i++) apply(ps, "api.call", { agent: "plugin-p", api: "c" + i, status: "ok" });
    apply(ps, "api.call", { agent: "main", api: "x", status: "ok" });
    expect(ps["p"].calls.map((c: { api: string }) => c.api), "the last five").toEqual(["c2", "c3", "c4", "c5", "c6"]);
    apply(ps, "subagent.waiting", { agent: "plugin-p", api: "git", summary: "status" });
    expect(ps["p"].asking).toBe("git: status");
    apply(ps, "subagent.wait_ended", { agent: "plugin-p", outcome: "answered" });
    expect(ps["p"].asking).toBe("");
    apply(ps, "plugins.failed", { plugin: "p", error: "boom" });
    apply(ps, "plugins.toggled", { plugin: "p", on: false, by: "host" });
    expect(ps["p"]).toMatchObject({ status: "failed", error: "boom" });
    expect(apply({}, "api.call", { agent: "plugin-p" }), "unknown").toBe(false);
  });
  test("aReloadDropsStoppedPluginsAndAddsStartedOnes", () => {
    const ps = loaded("a");
    apply(ps, "plugins.unloaded", { plugin: "a", reason: "removed", by: "terminal" });
    apply(ps, "plugins.reloaded", { plugins: [{ name: "b", description: "d2" }], errors: {}, changes: [], by: "browser" });
    expect(apply(ps, "plugins.unloaded", { plugin: "nope" })).toBe(false);
    expect(Object.keys(ps)).toEqual(["b"]);
    expect(ps["b"].description).toBe("d2");
    has(draw, "if (pluginActs) {\n      // Spec 175");
    has(app, 'reload: () => act("plugins.reload", {}),');
  });
  test("reloadShowsWithNoPluginOnTheControlLink", () => {
    for (const [n, control, on, shown] of [[0, true, true, true], [0, false, true, false], [0, true, false, false], [0, true, undefined, false],
      [1, false, false, true]]) expect(page["jharnessPluginsShown"]!(n, control, on)).toBe(shown);
    has(draw, "if (pluginActs && !sections.length) {", '"No plugins loaded. Add one to .jharness/plugins/ or ~/.jharness/plugins/, then reload."');
    has(app, "const any = jharnessPluginsShown(Object.keys(pluginData).length, pluginActs !== null, pluginsOn);",
      "if ((st.pluginsOn === true) !== pluginsOn) {");
    has(css, "#plugins .none {");
  });
  test("tonesAreClassesNeverStyles", () => {
    for (const [tone, cls] of [["warn", "tone-warn"], ["x; color: red", "tone-normal"], [undefined, "tone-normal"]]) expect(
      page["jharnessPluginTone"]!(tone)).toBe(cls);
    has(css, ...["dim", "accent", "ok", "warn", "error"].map(t => `.tone-${t} {`));
  });
  test("thePaneIsTextOnlyResizableAndActsOnlyOnTheControlLink", () => {
    has(html, '<aside id="plugins" class="hidden" aria-label="Plugins">', 'id="pluginsBtn"');
    onlyText();
    has(draw, "if (pluginActs) {", 'el("details", "plugin"');
    hasNot(draw, 'post("send"');
    expect(app.indexOf("pluginActs = {")).toBeGreaterThan(app.indexOf("if (control) {"));
    has(app, 'resizable(pluginPane, "left", "jharness.pluginsWidth", { width: 280, min: 160, label: "Plugins width" });',
      'post("act", { action: "plugin.action", plugin, id: a.id }', "message.value = r.message;",
      'String(ev.agent || "").startsWith("plugin-")');
    has(css, "body.menu-closed #menu { display: none; }", "#plugins.hidden, #pluginsBtn.hidden, .resizer.hidden { display: none; }");
  });
  /**
   * Leaving ends the poll under way and pauses them; a page that stays after all goes on a second later, one that went stops, and one that comes back goes on.
   */
  test("pollsPauseOnLeavingAndResumeWhenThePageStays", () => {
    const log: string[] = [], timers: { ms: number; fn: () => void; on: boolean }[] = [];
    const controller = (): object => { const c = { signal: { aborted: false }, abort: () => { c.signal.aborted = true; log.push("abort"); } }; return c; };
    const p = page["jharnessPolls"]!(() => log.push("poll"), controller, (ms: number, fn: () => void) => { const t = { ms, fn, on: true }; timers.push(t);
      return () => { t.on = false; }; });
    const fire = (): void => timers.filter(t => t.on).forEach(t => { t.on = false; t.fn(); }), did = (): string[] => log.splice(0);
    p.refresh(); p.leaving(); p.refresh();
    expect(did()).toEqual(["poll", "abort"]);
    fire(); p.refresh();
    expect(did()).toEqual(["poll", "poll"]);
    p.leaving(); p.gone(); fire(); p.refresh();
    expect(did()).toEqual(["abort", "abort"]);
    p.restored(); p.refresh();
    expect(did()).toEqual(["poll", "poll"]);
    expect(timers.map(t => t.ms)).toEqual([1000, 1000]);
    has(app, 'addEventListener("beforeunload", polls.leaving)', 'addEventListener("pagehide", polls.gone)', "if (e.persisted) polls.restored();");
  });
});

/** Spec 261: the line that says which link this is, and its label in the header. */
describe("the line of the link", () => {
  test("each link has its sentence, its label and its key", () => {
    const line = page["jharnessLinkLine"]!;
    expect([true, false].map(c => line(c))).toEqual([
      { key: "jharness.line.control", label: "Control link", text: "Control link: this page can message the agent and answer its questions. Share the watch link instead." },
      { key: "jharness.line.watch", label: "Read-only", text: "Read-only: this page shows the session and can't change it." }]);
    const { remove } = page["jharnessResetKeys"]!("prefs");
    for (const c of [true, false]) expect(remove, "Reset brings both back").toContain(line(c).key);
  });
  test("a path that is too long loses its beginning, never the folder's name", () => {
    const forms = page["jharnessPathForms"]!;
    expect(forms("/home/dev/shop/portal")).toEqual(["/home/dev/shop/portal", "…/dev/shop/portal", "…/shop/portal", "…/portal"]);
    expect([forms("/"), forms("/shop"), forms("")]).toEqual([["/"], ["/shop"], [""]]);
    expect(forms("/a/" + "😀".repeat(30)).slice(1), "of a very long name the end, and no half character").toEqual(["…/" + "😀".repeat(30), "…" + "😀".repeat(24), "…" + "😀".repeat(12)]);
  });
  test("it is a button, and the label stays", () => {
    has(html, '<button id="noteClose" type="button" class="note-close" aria-label="Close this line" title="Close this line">', '<span id="linkKind" class="link-kind">');
    has(app, 'noteLine.classList.toggle("hidden", closed)', 'stored(line.key) === "closed"', "onReset.push(drawLine);");
    expect(html.indexOf('id="linkKind"'), "first in the header's second line").toBeLessThan(html.indexOf('id="where"'));
    expect(between(css, "/* Spec 261", "/* Spec 263: what")).not.toMatch(COLOR);
  });
});

/** Spec 263: what the page still says once the session is gone. */
describe("a poll that fails, and the clocks", () => {
  test("a poll that fails is told, one that the page ended isn't", async () => {
    const did: unknown[] = [], signal = { aborted: false }, state = (answer: Promise<unknown>): Promise<void> =>
      page["jharnessState"]!(answer, signal, (s: unknown) => did.push(s), () => did.push("lost"));
    const says = async (answer: Promise<unknown>, ...want: unknown[]): Promise<void> => { await state(answer); expect(did.splice(0)).toEqual(want); };
    await says(Promise.resolve({ ok: true, json: async () => ({ busy: false }) }), { busy: false });
    await says(Promise.reject(new Error("refused")), "lost");
    await says(Promise.resolve({ ok: false, json: async () => ({}) }), "lost");
    await says(Promise.resolve({ ok: true, json: () => Promise.reject(new Error("cut off")) }), "lost");
    signal.aborted = true;
    await says(Promise.reject(new Error("aborted")));
    await says(Promise.resolve({ ok: true, json: () => Promise.reject(new Error("aborted")) }));
  });
  test("the clocks go on from the host's last word, and stand still once it is lost", () => {
    let now = 1000;
    const c = page["jharnessClocks"]!(() => now), at = (...names: string[]): number[] => names.map(n => c.ms(n, n !== "sub-2"));
    c.took([{ name: "sub-1", durationMs: 58_000 }, { name: "sub-2", durationMs: 5000 }]);
    now += 1500;
    expect(at("sub-1", "sub-2", "sub-9"), "one that ended has its time").toEqual([59_500, 5000, 0]);
    c.lost();
    now += 60_000;
    c.lost();
    expect(at("sub-1", "sub-2")).toEqual([59_500, 5000]);
    c.took([{ name: "sub-1", durationMs: 120_000 }]);
    now += 1000;
    expect(at("sub-1", "sub-2")).toEqual([121_000, 0]);
    // The event stream says it before the next poll does.
    has(app, "if (streamLost) streamLost(); };", "streamLost = () => { lost(); refresh(); };");
  });
});

describe("ViewerReconnectTest", () => {
  test("aResentBacklogShowsEachEventOnce", () => {
    const seen = new Set(), first = [{ id: "a" }, { id: "b" }], fresh = page["jharnessFresh"]!;
    expect([...first, ...first, { id: "c" }].filter(e => fresh(seen, e)).map(e => e.id)).toEqual(["a", "b", "c"]);
    for (const old of [{ type: "old" }, null]) expect(fresh(new Set(), old), "one without an id always shows").toBe(true);
  });
  test("thePageSkipsShownEventsAndSaysItCaughtUp", () => has(app, "if (!jharnessFresh(shownIds, ev)) return;",
    "live (reconnected; caught up from the backlog)"));
});

describe("ViewerResizeTest", () => {
  const widths = (...cases: [given: unknown, usual: number, min: number, max: number, width: number][]): void =>
    { for (const [w, u, a, b, is] of cases) expect(page["jharnessPaneWidth"]!(w, u, a, b), String(w)).toBe(is); };
  test("widthIsClamped", () => widths([300, 280, 160, 600, 300], [40, 280, 160, 600, 160], [900, 280, 160, 600, 600], [300, 280, 160, 120, 160],
    [250.6, 280, 160, 600, 251]));
  test("storedWidthOrDefault", () => widths(["320", 280, 160, 600, 320], ["5000", 280, 160, 600, 600], [null, 280, 160, 600, 280], ["", 280, 160, 600, 280],
    ["wide", 280, 160, 600, 280], ["Infinity", 280, 160, 600, 280]));
  test("theMenuEdgeIsWired", () =>
    has(app, 'resizable(document.getElementById("menu"), "right", "jharness.menuWidth", { width: 280, min: 160, label: "Menu width" });',
      'handle.role = "separator";', 'handle.ariaOrientation = "vertical";',
    "handle.ariaValueNow = String(shown);", "handle.tabIndex = 0;", "handle.setPointerCapture(e.pointerId);", "Math.floor(window.innerWidth * 0.5)",
      'window.addEventListener("resize", apply);', "let wanted = stored(key);",
    "window.localStorage.removeItem(key);", ...["ArrowRight", "ArrowLeft", "Home", "End"].map(k => `e.key === "${k}"`)));
  test("stylesKeepTheCspAndTheNarrowLayout", () => {
    has(app, 'pane.style.setProperty("--pane-width", shown + "px");');
    onlyText();
    has(css, "flex: 0 0 var(--pane-width, 280px); width: var(--pane-width, 280px);", "body.menu-closed #menu + .resizer { display: none; }",
      "body.resizing { cursor: col-resize; user-select: none;");
    has(between(css, "@media (max-width: 860px)", "\n}"), ".resizer { display: none; }", "width: 280px;");
  });
});

describe("ViewerSettingsTest", () => {
  const menu = between(html, '<aside id="menu"', "</aside>"), dialog = between(html, '<dialog id="settings"', "</dialog>"),
    header = between(html, "<header>", "</header>");
  test("menuKeepsTheWorkingControls", () => {
    has(menu, ...["agent", "events", "thinking", "mode", "model", "diffBtn", "undoBtn", "compactBtn", "clearBtn", "pAgents", "pTodos", "pCmds",
      "pProcs"].map(id => `id="${id}"`));
    for (const id of ["theme", "font", "size", "spacing"]) { hasNot(menu, `id="${id}"`); has(dialog, `<select id="${id}" aria-describedby="${id}Note">`);
      expect(count(html, `id="${id}"`)).toBe(1); }
    has(header, 'id="pluginsBtn"');
  });
  test("gearAndDialogMarkup", () => {
    has(header, '<button id="settingsBtn" type="button" class="icon" aria-label="Settings" aria-controls="settings" aria-haspopup="dialog" title="Settings">');
    has(html, '<dialog id="settings" aria-labelledby="settingsTitle" aria-modal="true">', '<h2 id="settingsTitle">Settings</h2>',
      '<button id="settingsClose" type="button">Close</button>');
    has(app, "settings.showModal();", "themeSel.focus();", 'settings.addEventListener("close", () => settingsBtn.focus());',
      "if (e.target === settings && downOnBackdrop) settings.close();",
      'if (!settings.open || e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;',
        'document.getElementById("settingsClose").addEventListener("click", () => settings.close());');
  });
  test("notesAndSections", () => {
    expect([count(dialog, '<div class="setting">'), count(dialog, '<p class="set-note" id="')],
      "five selects and two reset buttons, a note under each").toEqual([7, 7]);
    has(dialog, ...["theme", "font", "size", "spacing", "width", "resetPrefs", "resetWidths"].map(id => `aria-describedby="${id}Note"`),
      '<section class="set-section" id="setLook"', '<section class="set-section" id="setReset"');
    has(html, "A new setting goes in a section");
  });
  test("resetKeysArePure", () => {
    const keys = page["jharnessResetKeys"]!, { remove, values } = keys("prefs"), { font, size, spacing, width } = page["jharnessTextStyle"]!();
    expect(remove).toEqual(["theme", "font", "size", "spacing", "width", "dictationKey", "sections", "agents", "line.control", "line.watch"].map(k => "jharness." + k));
    expect(keys("widths").remove).toEqual(["jharness.menuWidth", "jharness.pluginsWidth"]);
    for (const none of [keys("everything"), keys()]) expect(none.remove).toEqual([]);
    expect(values).toMatchObject({ theme: "", font: "system", size: "medium", spacing: "normal" });
    expect(values).toMatchObject({ font, size, spacing, width });
    for (const kept of ["jharness.events", "jharness.menu", "jharness.pluginsHidden"]) expect([...remove, ...keys("widths").remove]).not.toContain(kept);
    expect(keys("prefs"), "a new one each time").not.toBe(keys("prefs"));
    has(app, 'store("jharness.theme", themeSel.value)', 'store("jharness." + k, applyText()[k])', '"jharness.menuWidth"', '"jharness.pluginsWidth"',
      "widthResets[key] = reset;");
  });
  test("stylesAndSafety", () => {
    has(between(css, "#settings { ", "}"), "background: var(--bg); color: var(--fg);", "width: min(30rem, calc(100vw - 16px));", "padding: 0;");
    has(css, ".settings-box { padding: 14px 16px 18px; max-height: calc(100dvh - 18px); overflow-y: auto;",
      ".set-note { flex: 1 0 100%; margin: 0; color: var(--dim);");
    expect(after(css, "/* Spec 146").replaceAll("#settings", "")).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    onlyText();
  });
});

describe("ViewerTargetTest", () => {
  const AGENTS = [{ name: "sub-1", customAgent: "adversarial-reviewer", open: true }, { name: "sub-2", customAgent: "default", open: true },
    { name: "sub-3", open: true }, { name: "sub-4", customAgent: "x", open: false },
    { name: "sub-5", customAgent: "tester", open: true }];
  const choices = page["jharnessTargetChoices"]!, labels = (all: { label: string; value: string }[]): string[] => all.map(c => `${c.label}=${c.value}`),
    FIRST = ["main=main", "adversarial-reviewer (sub-1)=sub-1", "sub-2=sub-2", "sub-3=sub-3"];
  test("targetOptionsNameCustomAgentsAndKeepTheirValues", () => {
    expect(labels(choices(AGENTS, "sub-5"))).toEqual(FIRST);
    expect(labels(choices(AGENTS, null))).toEqual([...FIRST, "tester (sub-5)=sub-5"]);
    for (const none of [undefined, [null, { open: true }]]) expect(labels(choices(none, null))).toEqual(["main=main"]);
  });
  test("placeholderNamesTheTargetByItsLabel", () => {
    for (const [to, says] of [["sub-1", "adversarial-reviewer (sub-1)"], ["sub-2", "sub-2"], ["main", "the main agent"], ["", "the main agent"],
      ["sub-9", "sub-9"]])
      expect(page["jharnessMessageHint"]!(choices(AGENTS, null), to, "⌘+Enter")).toBe(`Message ${says} (⌘+Enter sends)`);
  });
  test("targetAndAgentSelectsAgree", () => {
    expect(labels(page["jharnessAgentChoices"]!(AGENTS)).filter(l => !/=(main)?$/.test(l))).toEqual(labels(choices(AGENTS.map(a => ({ ...a, open: true })),
      null)).slice(1));
  });
  test("thePageUsesTheSharedLabel", () => {
    has(app, "targets = jharnessTargetChoices(st.agents, st.talking);", "options(toSel, targets);",
      "message.placeholder = jharnessMessageHint(targets, toSel.value, keys);", "o.value = v.value;", 'const to = toSel.value || "main";');
    hasNot(app, 'customAgent !== "default" ? ');
    expect(count(app, "label: jharnessAgentLabel(a)")).toBe(3);
  });
  test("theLabelFollowsTheTerminalsRule", () => {
    const label = page["jharnessAgentLabel"]!;
    for (const n of ["tester", "default", "main", "all", "sub-3", "", "evil\x1b[2J\nname\u202e", "a b", "a-very-long-agent-name-for-tests",
      "adversarial-reviewer", "\u2028", "sub-x", "main2"]) {
      const named = nameOf(n);
      expect(label({ name: "sub-1", customAgent: n }), n).toBe(named === null ? "sub-1" : named + " (sub-1)");
    }
    expect(label({ name: "sub-1", customAgent: 7 })).toBe("sub-1");
    expect(label(null)).toBe("");
  });
});

describe("ViewerTextStyleTest", () => {
  const style = page["jharnessTextStyle"]!, vars = (...a: unknown[]): string => { const { vars: v } = style(...a);
    return [v["--font"], v["--size"], v["--lh"], v["--lh-code"]].join("|"); };
  const TODAY = 'system-ui, -apple-system, "Segoe UI", sans-serif|15px|1.5|1.45', options = (id: string): string[] =>
    [...between(html, `<select id="${id}"`, "</select>").matchAll(/<option value="(\w+)"/g)].map(m => m[1]!);
  test("defaultsAreTodaysLook", () => {
    expect([vars("system", "medium", "normal"), vars()]).toEqual([TODAY, TODAY]);
    expect(style()).toMatchObject({ font: "system", size: "medium", spacing: "normal" });
    has(css, "html { font-size: var(--size, 15px); }", 'font-family: var(--font, system-ui, -apple-system, "Segoe UI", sans-serif);',
      "line-height: var(--lh, 1.5);", "line-height: var(--lh-code, 1.45);");
  });
  test("optionsMapToValues", () => {
    expect(vars("georgia", "largest", "relaxed")).toBe('Georgia, "Times New Roman", serif|21px|1.75|1.6');
    expect(vars("helvetica", "small", "compact")).toBe('"Helvetica Neue", Helvetica, Arial, sans-serif|13px|1.3|1.3');
    expect(vars("mono")).toEndWith("monospace|15px|1.5|1.45");
    expect(vars("verdana")).toStartWith("Verdana, ");
    const sizes = ["small", "medium", "large", "larger", "largest"].map(s => parseInt(style("", s).vars["--size"]));
    expect(sizes).toEqual([...new Set(sizes)].sort((a, b) => a - b));
    for (const s of ["compact", "normal", "relaxed"]) { const v = style("", "", s).vars, code = Number(v["--lh-code"]);
      expect(code).toBeLessThanOrEqual(Number(v["--lh"])); expect(code).toBeGreaterThanOrEqual(1.3); }
  });
  test("invalidValuesFallBack", () => {
    for (const bad of ["comic", null, 42, "constructor", "__proto__", "toString", "Large", "<b>"]) expect(vars(bad, bad, bad), String(bad)).toBe(TODAY);
    expect(style("mono", "hasOwnProperty").size).toBe("medium");
  });
  test("menuOffersTheOptions", () => {
    const all = { font: ["system", "helvetica", "georgia", "verdana", "mono"], size: ["small", "medium", "large", "larger", "largest"],
      spacing: ["compact", "normal", "relaxed"] };
    for (const [i, [id, values]] of Object.entries(all).entries()) {
      expect(options(id)).toEqual(values);
      for (const v of values) expect(style(...Array(i).fill(""), v)[id]).toBe(v);
    }
    has(html, '<option value="medium" selected>Medium</option>', '<option value="normal" selected>Normal</option>');
  });
  test("stylesFollowTheRoot", () => {
    expect(css).not.toMatch(/font(-size)?: [0-9.]+px/);
    has(between(css, "pre { background: var(--card);", "}"), "font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: calc(12.5rem / 15);");
    has(css, ".md code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: calc(13rem / 15);");
  });
  test("storedAndSetSafely", () => {
    has(app, 'jharnessTextStyle(stored("jharness.font"), stored("jharness.size"), stored("jharness.spacing"), stored("jharness.width"))',
      'store("jharness." + k, applyText()[k])', "document.documentElement.style.setProperty(k, v)");
    onlyText();
  });
  test("textWidth", () => {
    const width = (...a: unknown[]): string[] => { const t = style(...a); return [t.width, t.vars["--text-width"]]; };
    expect(width()).toEqual(["normal", "980px"]);
    for (const [w, px] of [["narrow", "760px"], ["normal", "980px"], ["wide", "1280px"], ["full", "none"]]) expect(width("", "", "", w)).toEqual([w!, px!]);
    for (const bad of ["huge", "Full", "toString", "__proto__", 1, null, {}]) expect(width("", "", "", bad), String(bad)).toEqual(["normal", "980px"]);
    has(css, "main, .control { width: 100%; max-width: var(--text-width, 980px);");
  });
});

describe("ViewerTodoListTest", () => {
  const rows = page["jharnessTodoRows"]!;
  test("rowsHaveTheTerminalsMarks", () => {
    const t = rows([{ text: "Read context", status: "done" }, { text: "Create branch", status: "in_progress" }, { text: "Write spec.md", status: "pending" },
      { text: "Review", status: "odd" }]);
    expect(t.header).toBe("todos (1/4 done)");
    expect(t.rows).toMatchObject([{ mark: "✓", cls: "done", text: "Read context" }, { mark: "▸", cls: "doing", text: "Create branch" },
      { mark: "☐", cls: "pending", text: "Write spec.md" }, { mark: "☐", cls: "pending", text: "Review" }]);
  });
  test("oddInputIsSafe", () => {
    for (const odd of [undefined, "x"]) expect(rows(odd)).toMatchObject({ header: "todos (0/0 done)", rows: [] });
    expect(rows([{ text: "<b>x</b>", status: "pending" }, { status: "done" }]).rows.map((r: { text: string }) => r.text)).toEqual(["<b>x</b>", ""]);
    expect(rows([null, { status: "done" }]).header).toBe("todos (1/2 done)");
  });
  test("streamAndPanelShareTheRows", () => {
    onlyText();
    has(app, 'case "todo.updated":\n        todoList(ev);', "const t = jharnessTodoRows(items(w.name));", 'who(ev, el("div", "todo-head", "▸ " + t.header))',
      'const node = el("div", "step todos");');
    hasNot(app, '"todos: "');
  });
  test("rowsAreIndentedAndThemed", () => {
    const todo = after(css, "/* Spec 139");
    has(todo, ".todo-rows .todo { display: grid; grid-template-columns: 1.3em minmax(0, 1fr);", ".todo.done { color: var(--dim); }",
      ".todo.doing { color: var(--accent); }", ".todo.pending { color: var(--fg); }");
    expect(todo).not.toMatch(COLOR);
  });
});

describe("ViewerDictationTest", () => {
  const check = page["jharnessKeyCheck"]!;
  test("combinations", () => {
    for (const [code, mods, is] of [["Space", "cs", "Ctrl+Shift+Space"], ["Space", "a", "Alt+Space"], ["KeyD", "msac", "Ctrl+Alt+Shift+Cmd+D"],
      ["Digit5", "a", "Alt+5"], ["ArrowUp", "c", "Ctrl+Up"], ["Escape", "", "Esc"], ["F9", "c", "Ctrl+F9"],
      ["ShiftLeft", "s", null], ["ControlRight", "c", null], ["MetaLeft", "m", null], ["", "", null]] as const)
      expect(page["jharnessKeyCombo"]!({ code, ctrlKey: mods.includes("c"), altKey: mods.includes("a"), shiftKey: mods.includes("s"),
        metaKey: mods.includes("m") }), code).toBe(is);
  });
  test("defaults", () => {
    for (const [platform, key] of [["Linux x86_64", "Alt+Space"], ["MacIntel", "Ctrl+Shift+Space"], ["Win32", "Ctrl+Shift+Space"],
      ["Linux armv8l Android", "Ctrl+Shift+Space"]]) expect(page["jharnessDefaultDictationKey"]!(platform)).toBe(key);
    for (const good of ["Ctrl+Shift+Space", "Alt+Space", "Ctrl+Alt+D", "Alt+M", "Cmd+Shift+Space", "Ctrl+Shift+F8", "Alt+Shift+K", "Ctrl+Backquote"]) expect(
      check(good), good).toBe("");
  });
  test("refusedCombinations", () => {
    for (const bare of ["D", "Space", "Shift+D", "Shift+Space", "F8", "Enter", ""]) expect(check(bare), bare).toContain("Ctrl, Alt or Cmd");
    // The browser's, the message box's, and those that macOS's text fields take from Emacs.
    const taken = "Ctrl+W Cmd+W Ctrl+T Cmd+T Ctrl+N Ctrl+Shift+N Ctrl+L Cmd+L Ctrl+R Cmd+R Cmd+Q Ctrl+Q Ctrl+Tab Ctrl+Shift+Tab Alt+Tab Ctrl+1 Cmd+9 Ctrl+F Cmd+P Ctrl+S Ctrl+Equal Ctrl+Minus Alt+F4 Ctrl+F5 Cmd+Space Ctrl+Space " +
      "Ctrl+Shift+T Ctrl+Shift+I Ctrl+Enter Cmd+Enter Alt+Enter Ctrl+Up Alt+Left Cmd+Right Ctrl+Shift+Down Ctrl+A Cmd+A Ctrl+C Cmd+C Ctrl+V Cmd+V Ctrl+X Cmd+X Ctrl+Z Cmd+Z Cmd+Shift+Z Ctrl+Y Ctrl+Backspace Alt+Delete Ctrl+Home Cmd+End " +
      "Ctrl+E Ctrl+K Ctrl+B Ctrl+Shift+K Ctrl+Shift+E";
    for (const c of taken.split(" ")) expect(check(c), c).not.toBe("");
    expect(check("Ctrl+Esc")).toBe("Esc cancels dictation.");
    expect(check("Ctrl+Enter")).toContain("send");
  });
  test("insertsAtTheCursor", () => {
    for (const [value, start, end, text, after, caret] of [["", 0, 0, "hello world", "hello world", 11], ["fix please", 3, 4, "the bug", "fix the bug please",
      11], ["fix", 3, 3, " the bug ", "fix the bug", 11], ["fix", 0, 0, "the bug", "the bug fix", 7],
      ["a X c", 2, 3, "b", "a b c", 3], ["a\n", 2, 2, "b", "a\nb", 3], ["same", 2, 2, "  ", "same", 2], ["ab", 99, 99, "x", "ab x", 4]] as const) expect(
        page["jharnessInsertDictated"]!(value, start, end, text)).toEqual({ value: after, caret });
  });
  test("clock", () => { expect([0, 4.7, 90, 300, -3].map(s => page["jharnessClock"]!(s))).toEqual(["0:00", "0:04", "1:30", "5:00", "0:00"]); });
  test("theButtonAndTheStrip", () => {
    const mic = html.indexOf('id="micBtn"'), strip = html.indexOf('id="dictation"');
    expect(mic).toBeGreaterThan(html.indexOf('class="composer-buttons"'));
    expect(mic).toBeGreaterThan(html.indexOf('<footer id="control" class="control hidden">'));
    expect(mic).toBeLessThan(html.indexOf('id="sendBtn"'));
    has(html.slice(mic, html.indexOf(">", mic)), 'aria-label="Dictate"', 'aria-pressed="false"');
    expect(strip).toBeGreaterThan(0);
    expect(strip).toBeLessThan(html.indexOf('<div class="composer">'));
    has(html.slice(strip, html.indexOf(">", strip)), 'aria-live="polite"');
    has(app, 'micBtn.ariaLabel = what + " (" + k + ")"');
  });
  test("stripStyles", () => has(css, ".dictation .dict-final { color: var(--fg); }", ".dictation .dict-draft { color: var(--dim);",
    ".control .composer-buttons button.mic.recording { color: var(--del); border-color: var(--del); }",
    "padding: 10px 128px 10px 12px;"));
  test("recordingAndKeyWiring", () => {
    has(app, 'audioWorklet.addModule("dictation-worklet.js?t=" + encodeURIComponent(token))', 'store("jharness.dictationKey", combo)',
      "if (dict.capturing) { if (dict.capture) dict.capture(e); return; }", "window.isSecureContext",
      '"Content-Type": "application/octet-stream"', "dictationKeyField(setDictation);");
    hasNot(app, 'keycap.addEventListener("keydown"');
    has(worklet, "sampleRate / 16000", "new Int16Array");
    // A stop only fills the message box.
    const stop = between(app, "async function stopDictation()", "\n    function cancelDictation()");
    hasNot(stop, "send(", 'post("send"');
    has(stop, "message.value = ins.value");
  });
  test("whisperRunsAreDetails", () => {
    for (const [agent, type, body] of [["dictation", "process.started", {}], ["dictation", "process.completed", { exitCode: 1 }],
      ["main", "process.started", {}]] as const) expect(levelOf(agent, type, body)).toBe("all");
    hasNot(app, "jharnessDetail");
  });
});

/** A card is drawn again when another question takes its place, and answers with the id of the one it shows. */
test("a question's card names whose it is and answers for that question", () => {
  has(app, '(q.agent || q.who ? (q.agent || q.who) + " asks: " : "")', 'act("agent.answer", { name: q.agent, id: q.id, choice: c })',
    "const key = JSON.stringify(st.questions.map(q => q.id));");
});
