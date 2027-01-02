// What comes beside a reply stands on lines of its own that fit the window: notices, the end of a subagent, code that somebody begins to follow in the middle.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Speaker } from "../../src/cli/abovewriter.ts";
import { Unseen } from "../../src/cli/styler.ts";
import { js } from "../agent/opened.ts";
import { cleanUp, file } from "../support/help.ts";
import { until } from "../support/until.ts";
import { Cli } from "./help.ts";
import { plain, times, Ui } from "./ui.ts";

afterEach(cleanUp);

const jack = ({ home }: { home: string }): void => { file(join(home, ".jharness/agents/jack/agent.json"), '{"description":"checks things"}'); };
const lines = (u: Ui): string[] => u.plain.split("\n");
/** What a terminal shows in the end, with what scrolled off. */
const shown = (u: Ui): string[] => { const { vt } = u; return [...vt.scrolledOff, ...vt.lines]; };

describe("a line of its own", () => {
  const REASON = "You changed files but didn't run the tests. Run them now, and say in one line what came out of it, please, before you end";
  test("a hook's notice after a reply without a line end, at words", () => {
    for (const live of [true, false]) {
      const u = new Ui({ columns: 60, ...live ? {} : { input: "", open: true } });
      Speaker.as("main", () => u.tui.stream("The end of the reply"));
      u.event("main", "model.completed");
      for (const outcome of ["continue", "block", "error"]) u.event("main", "hook.ran", { hook: "guard (project)", outcome, event: "turnEnd", reason: REASON });
      const all = lines(u), at = all.indexOf("The end of the reply");
      expect(all[at + 1], u.plain).toBe("▸ hook guard (project) asks to go on: You changed files but");
      expect(all.slice(at).join(" ")).toContain("didn't run the tests. Run them now, and say in one line");
      expect(Math.max(...all.map(l => l.length))).toBeLessThan(60);
      expect(all.filter(l => l === ""), "no empty line comes with it").toHaveLength(1);
    }
  });
  test("another speaker's line above a live prompt, where the reply's last line waits for its end", async () => {
    const u: Ui = new Ui({ keys: [() => u.tui.reader.reading, () => {
      Speaker.as("main", () => { u.tui.stream("The reply\nits last"); u.tui.flushPending(); });
      Speaker.as("sub-1", () => u.tui.ownLine("beside it"));
      Speaker.as("main", () => u.tui.ownLine("after it"));
      return true;
    }, "/exit\r"] });
    await u.run();
    const all = shown(u), at = all.indexOf("The reply");
    expect(all.slice(at, at + 4), "no empty line for a line that isn't on the screen").toEqual(["The reply", "beside it", "its last", "after it"]);
  });
  test("the reason that code didn't run, and why the reviewer asks, break at words", async () => {
    const u = new Ui({ input: "go\n/exit\n", columns: 50 }), sc = await u.run({ replies: ["```\napi.readFile('x')\n```", "```\napi.readFile('x')\n```", "```\napi.readFile('x')\n```"] });
    expect(sc).toContain("[no_action: the last reply's code didn't run: a\ncode block with no js label]");
    const q = new Ui({ columns: 50 });
    q.tui.prompter.enter();
    const asked = q.tui.prompter.ask({ api: "writeFile", kind: "write", summary: "write a.txt (1 bytes)",
      detail: { review: { reason: "the action reviewer failed (Laya is not downloaded), so you are asked" } } });
    await until("the question", () => q.tui.reader.reading);
    expect(q.plain).toContain("Reviewer: the action reviewer failed (Laya is not\ndownloaded), so you are asked\n");
    q.term.input.type("n\r");
    await asked;
  });
  test("the end of a subagent that is followed", async () => {
    const u: Ui = new Ui({ keys: ["/a-jack look\r", () => u.plain.includes("started in the background"), "/follow jack\r",
      () => u.plain.includes("jack has ended") || u.plain.includes("sub-1 has ended"), () => settled(), "/exit\r"] }), settled = u.settled();
    await u.run({ before: jack, replies: [{ reply: "one\ntwo\nthree\nfour\nfive\nsix", deltaMs: 60 }] });
    const all = shown(u), at = all.indexOf("six");
    expect(at, u.plain).toBeGreaterThan(0);
    expect(all[at + 1]).toBe("▸ [jack] done after 0 steps");
  });
  test("with -p, each reply of a run", async () => {
    const c = new Cli();
    expect(await c.run("--replay", c.replay('api.readFile("x")', "Second reply."), "-p", "go")).toBe(0);
    expect(c.out).toBe('api.readFile("x")\nSecond reply.\n');
    expect(await c.run("--replay", c.replay(js("1 + 1"), "Second reply.\n"), "-p", "go")).toBe(0);
    expect(c.out).toBe("```js\n1 + 1\n```\nSecond reply.\n\n");
  });
});

test("-p says which files named with @ weren't attached, in each format", async () => {
  for (const format of ["text", "json", "stream-json"]) {
    const c = new Cli();
    file(join(c.ws, "a.txt"), "text");
    file(join(c.ws, ".env"), "KEY=1");
    expect(await c.run("--replay", c.replay("Read."), "--output", format, "-p", "look at @.env, @a.txt, @../x and @nope.txt")).toBe(0);
    const said = c.err.split("\n").filter(l => l.includes("not attached"));
    expect(said, format).toEqual(["jharness: not attached: @nope.txt: not found", "jharness: not attached: 2 paths that the agent may not read"]);
  }
});

test("a row of /agents fits the window, and an agent that failed says why", async () => {
  const task = "count the files of the project (use api.listFiles with a path) and say how many there are, please";
  for (const columns of [100, 145, 200]) {
    const u: Ui = new Ui({ columns, keys: [`/a-jack ${task}\r`, () => u.plain.includes("[jack] error after"), () => settled(), "/agents\r", () => settled(), "/exit\r"] }),
      settled = u.settled();
    await u.run({ before: jack, replies: [{ error: "Set the environment variable ANTHROPIC_API_KEY for model profile haiku" }] });
    const row = lines(u).find(l => /^sub-1 +error/.test(l));
    expect(row, u.plain).toBeDefined();
    expect(row!.length).toBeLessThan(columns);
    expect(row).toContain("count th");
    expect(u.plain).toContain("Set the environment variable ANTHROPIC_API_KEY for model profile haiku");
    expect(u.plain).not.toContain("(no reply)");
  }
});

describe("a code block that somebody begins to follow in the middle", () => {
  const CODE = Array.from({ length: 13 }, (_, i) => `const v${i + 1} = ${i + 1};`), REPLY = `Look:\n${js(CODE.join("\n"))}`;
  for (const [who, columns, tag] of [["jack", 80, ""], ["all", 60, "[jack] "]] as const) test(`/follow ${who} shows it from its first line`, async () => {
    const u: Ui = new Ui({ columns, keys: ["/a-jack three\r", () => u.tui.printer.unseen("sub-1").includes("v5"), `/follow ${who}\r`,
      () => u.plain.includes("step 1: running 13 lines"), () => u.plain.includes("ended") || who === "all", () => settled(), "/exit\r"] }), settled = u.settled();
    await u.run({ before: jack, replies: [{ reply: REPLY, deltaMs: 25 }, "Done."] });
    const all = shown(u), from = all.findIndex(l => l.startsWith(tag + "── ")), block = all.slice(from, from + 15);
    expect(block[0], u.plain).toMatch(who === "all" ? /^\[jack\] ── js ─+$/ : /^── code 1 · js ─+$/);
    expect(block.slice(1, 14)).toEqual(CODE.map(l => tag + l));
    expect(block[14]!.slice(tag.length)).toMatch(/^─+$/);
    for (const l of [block[0]!, block[14]!]) expect(l.length, l).toBe(columns - 1);
    expect(times(all.join("\n"), "const v13"), "once").toBe(1);
  });
  test("what is kept is the open block, or the line that is written", () => {
    const u = new Unseen(), after = (...deltas: string[]): string => { for (const d of deltas) u.add(d); return u.text; };
    expect(after("Some te", "xt")).toBe("Some text");
    expect(after("\nmore\n")).toBe("");
    expect(after("```java\nint", " a;\nint b")).toBe("```java\nint a;\nint b");
    expect(after(" = 1;\n``", "`\nafter")).toBe("after");
    expect(after("\n~~~~\n~~~\n```\n")).toBe("~~~~\n~~~\n```\n");
    expect(after("~~~~~\n")).toBe("");
    after("```js\n");
    for (let i = 0; i < 30; i++) after("x".repeat(100_000) + "\n");
    expect(u.text.length).toBeLessThan(1_300_000);
    expect(u.text).toStartWith("```js\nx");
  });
});

test("a command whose file doesn't load says why", async () => {
  const u: Ui = new Ui({ input: "/c-bad\n/c-none\n/exit\n" }),
    sc = plain(await u.run({ before: ({ home }) => file(join(home, ".jharness/commands/bad.js"), "// bad\nfunction run(args) { return ; ) }\n") }));
  expect(sc).toContain("/c-bad doesn't load: ~/.jharness/commands/bad.js: doesn't run: SyntaxError");
  expect(sc).toContain("Unknown command /c-none. Type /help for the commands.");
  expect(sc).not.toContain("Unknown command /c-bad");
});
