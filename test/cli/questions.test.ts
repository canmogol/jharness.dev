// What may answer a question, and what may not: keys from before it, a paste, a terminal that lost it, an input that ended; and that names can't pretend to be
// part of the screen.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AboveWriter, Speaker } from "../../src/cli/abovewriter.ts";
import { help, helpLine, profile } from "../../src/cli/commandstyle.ts";
import { History } from "../../src/cli/history.ts";
import { LineReader } from "../../src/cli/linereader.ts";
import { menuRows } from "../../src/cli/menu.ts";
import { PluginRows } from "../../src/cli/pluginrows.ts";
import { Outbox } from "../../src/cli/terminal.ts";
import { askProjectTools, askTrust, type Brings } from "../../src/cli/trustquestions.ts";
import { wrapHelp, wrapText } from "../../src/cli/wrap.ts";
import type { Fields } from "../../src/events/json.ts";
import { Cancel } from "../../src/events/cancel.ts";
import { Caller, type Reply } from "../../src/security/permissions.ts";
import type { Operation } from "../../src/security/operation.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { js, logged } from "../agent/opened.ts";
import { runsUntil } from "../support/agentwaits.ts";
import { cleanUp, dir } from "../support/help.ts";
import { until } from "../support/until.ts";
import { GatedModel } from "./gated.ts";
import { Cli } from "./help.ts";
import { Fake, plain, times, Ui, wait } from "./ui.ts";

afterEach(cleanUp);
const BRINGS: Brings = { tools: [], hooks: [], skills: [], plugins: [], unlisted: [] };
const op = (api: string, kind: Operation["kind"], summary: string, detail: Fields = {}): Operation => ({ api, kind, summary, detail });
/** A UI whose prompter asks; what was typed ahead is kept in `ahead`. */
function asking(): { u: Ui; ahead: string[]; ask: (o: Operation) => Promise<Reply> } {
  const u = new Ui(), ahead: string[] = [], { prompter } = u.tui;
  prompter.typedAhead = k => { ahead.push(k); };
  prompter.enter();
  return { u, ahead, ask: prompter.ask };
}
const WRITE = op("writeFile", "write", "write a.txt");
const reads = (u: Ui): Promise<void> => until("the question's read", () => u.tui.reader.reading);

describe("keys typed before a question", () => {
  test("don't answer the trust question or that of the project's tools", async () => {
    for (const ask of [(u: Ui) => askTrust(u.tui, "/ws", BRINGS), (u: Ui) => askProjectTools(u.tui, [])]) {
      const { u, ahead } = asking();
      u.term.input.type("y\r");
      const said = ask(u);
      await reads(u);
      await Bun.sleep(50);
      expect(u.tui.reader.reading, "it still waits").toBe(true);
      u.term.input.type("n\r");
      expect(await said).toBe(false);
      expect(ahead).toEqual(["y\r"]);
    }
  });
  test("don't answer an approval without an Esc watcher", async () => {
    const { u, ahead, ask } = asking();
    u.term.input.type("a\r");
    const said = ask(WRITE);
    await reads(u);
    u.term.input.type("n\r");
    expect((await said).answer).toBe("deny");
    expect(ahead).toEqual(["a\r"]);
  });
  test("don't turn on auto mode", async () => {
    const u: Ui = new Ui({ keys: ["/mode auto\ry\r", () => plain(u.term.text).includes("[y] yes  [n] no: "), wait(100), "n\r",
      () => u.plain.includes("The mode stays ask."), wait(100), "\x15/exit\r"] });
    await u.run({ settings: '{"permissions": {"mode": "ask"}}' });
    expect(u.session.mode).toBe("ask");
  });
  test("go to the first prompt as text when a session follows", async () => {
    const c = new Cli(), t = new Fake(false);
    t.input.type("y\r");
    const ended = c.bare(["--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi.")], { terminal: t });
    await until("the question", () => t.text.includes("don't trust: "));
    t.input.type("n\r");
    await until("the prompt", () => /> y$/.test(plain(t.text).trimEnd()));
    expect(TrustStore.load(c.home).trusted(c.ws)).toBe(false);
    t.input.type("\x15/exit\r");
    expect(await ended).toBe(0);
    expect(c.logged("turn.started")).toEqual([]);
  });
});

describe("a question on a terminal that stopped reading", () => {
  test("takes no answer until all of it went out", async () => {
    const { u, ahead, ask } = asking();
    u.term.takes = false;
    const said = ask(WRITE);
    await reads(u);
    u.term.input.type("y\r");
    await Bun.sleep(150);
    expect(u.tui.prompter.waiting().length).toBe(1);
    u.term.takes = true;
    await until("the keys to be put aside", () => ahead.length > 0);
    await Bun.sleep(50);
    u.term.input.type("n\r");
    expect((await said).answer).toBe("deny");
  });
  test("is asked again when some of it was dropped, whatever was typed meanwhile", async () => {
    const { u, ask } = asking(), said = ask(WRITE);
    await reads(u);
    u.term.drops++;
    u.term.input.type("y\r");
    await until("the question again", () => times(u.plain, "Allow writeFile: write a.txt?") === 2 && u.tui.reader.reading);
    // The line that says so comes later, and draws over it once more.
    u.term.dropped();
    u.term.drops++;
    await until("the question a third time", () => times(u.plain, "Allow writeFile: write a.txt?") === 3 && u.tui.reader.reading);
    u.term.input.type("n\r");
    expect((await said).answer).toBe("deny");
  });
  test("the status and the prompt are drawn anew behind the line that says what was lost", async () => {
    let got = "", open = false;
    const box = new Outbox(b => { if (!open) return 0; got += Buffer.from(b).toString(); return b.length; }, 400);
    box.onDropped = () => { box.write("drawn anew"); };
    box.write("kept\n");
    await Bun.sleep(1);
    box.write("x".repeat(500));
    expect(box.drops).toBe(1);
    open = true;
    await box.flushed(2000);
    expect(got).toMatch(/^kept\n\x18\x1b\[0m\x1b\[r[^]*500 bytes of output were not shown[^]*\r\ndrawn anew$/);
    const u: Ui = new Ui({ keys: ["dra", () => u.tui.reader.buffer.text === "dra", wait(100), () => {
      u.term.text = "";
      u.term.dropped();
      expect(u.plain).toContain("> dra");
      expect(u.term.text, "the row that scrolls last").toMatch(/\x1b\[1;\d+r/);
      return true;
    }, "\x15/exit\r"] });
    await u.run();
  });
  test("at the end gives up what waits, and gives the terminal back first", async () => {
    let got = "", room = 7;
    const box = new Outbox(b => { const n = Math.min(room, b.length); room -= n; got += Buffer.from(b.subarray(0, n)).toString(); return n; });
    box.write("12345\x1b[38;5;1mred");
    await Bun.sleep(1);
    box.last("BACK");
    room = 1000;
    expect(await box.flushed(1000)).toBe(true);
    expect(got).toBe("12345\x1b[\x18\x1b[0m\x1b[r\x1b[999;1H\r\nBACK");
  });
});

describe("a paste and an ended input", () => {
  test("a paste that pauses for long across a question doesn't answer it", async () => {
    // The question comes once the paste has begun, however slow the machine is: the agent's code waits for this file.
    const pasting = (): boolean => { writeFileSync(join(u.opened.root, "pasting"), ""); return true; };
    const u: Ui = new Ui({ keys: ["go\r", () => u.tui.busy, "\x1b[200~first line\r", pasting, () => u.tui.prompter.holding, wait(1100), "y\rlast line\x1b[201~",
      () => u.plain.includes("[y] once"), wait(100), "n\r", () => u.plain.includes("Not written."), wait(200),
      () => u.tui.reader.buffer.text === "first line\ny\nlast line", "\x15\x0b\x15\x0b\x15\x0b\x03", wait(50), "/exit\r"] });
    await u.run({ settings: '{"permissions": {"mode": "ask"}}', replies: [js("while (!JSON.parse(api.stat('pasting')).exists) {}\n" +
      "try { api.writeFile('b.txt', 'new') } catch (e) { 'no' }"), "Not written."] });
    expect(existsSync(join(u.opened.root, "b.txt"))).toBe(false);
  }, 20_000);
  test("an input that ends at the trust question answers nothing; Ctrl-C does", async () => {
    for (const [end, saved] of [[(t: Fake) => t.input.end(), null], [(t: Fake) => t.input.type("\x03"), false]] as const) {
      const c = new Cli(), t = new Fake(false), ended = c.bare(["--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi.")], { terminal: t });
      await until("the question", () => t.text.includes("don't trust: "));
      end(t);
      if (saved === false) { await until("the prompt", () => plain(t.text).includes("/help for commands")); t.input.end(); }
      await ended;
      expect(TrustStore.load(c.home).trusted(c.ws)).toBe(saved);
    }
  });
  test("the program's end ends a question that is read, and it stays unanswered", async () => {
    const { u } = asking(), said = askTrust(u.tui, "/ws", BRINGS);
    await reads(u);
    u.term.input.type("y");
    u.tui.end();
    expect(await said).toBeNull();
    u.term.input.type("y\r");
    expect(await askTrust(u.tui, "/ws", BRINGS), "nor does what is typed after it").toBeNull();
  });
});

describe("which answers a question takes", () => {
  test("no always for a plan and for what changes JHarness itself", async () => {
    for (const o of [op("proposePlan", "config", "a plan"), op("saveCommand", "config", "save /c-x"), op("tool", "build", "x", { yesNoOnly: true })]) {
      const { u, ask } = asking(), said = ask(o);
      await reads(u);
      expect(u.plain).not.toContain("[a]");
      u.term.input.type("a\r");
      await until("the refusal", () => u.plain.includes("Please answer y or n."));
      await reads(u);
      u.term.input.type("always\r");
      await until("another", () => times(u.plain, "Please answer y or n.") === 2);
      await reads(u);
      u.term.input.type("y\r");
      expect((await said).answer).toBe("once");
    }
  });
  test("/answer takes a name only: the question is shown whole before any answer", async () => {
    const u = new Ui({ input: "go\n/answer sub-1 yes\n/answer sub-1\nn\n/exit\n" }), sc = await u.run({ settings: '{"agent": {"autoTurns": 0}}',
      interactive: true, replies: [js("api.spawnAgent({task: 'write', background: true});\n" +
        runsUntil("JSON.parse(api.agents())[0].status === 'waiting'")), js("api.writeFile('c.txt', 'saved')"), "Started.", "Not saved."] });
    expect(sc).toContain("sub-1 yes isn't waiting for an answer. Waiting: sub-1.");
    expect(sc).toContain("Allow writeFile: write c.txt");
    expect(existsSync(join(u.opened.root, "c.txt"))).toBe(false);
  }, 30_000);
  test("others are heard only after it", async () => {
    const { u, ask } = asking(), said = ask(WRITE);
    await reads(u);
    Speaker.as("sub-1", () => u.tui.say("Allow nothing: all is well?"));
    expect(u.plain).not.toContain("all is well");
    u.term.input.type("n\r");
    await said;
    expect(u.plain).toContain("all is well");
  });
});

describe("Esc", () => {
  test("typed while nothing runs doesn't stop a turn that starts right after", async () => {
    let model!: GatedModel;
    const u: Ui = new Ui({ keys: [wait(200), () => { u.term.input.type("\x1b"); void u.tui.send(u.session, "go"); return true; },
      () => model.calls("main") === 1, wait(300), () => { model.reply("main", "Done."); return true; }, () => u.plain.includes("Done."), wait(200),
      "/exit\r"] });
    await u.run({ provider: (bus, origin) => model = new GatedModel(bus, origin) });
    expect(logged(u.opened, "turn.completed").map(e => e["stopReason"])).toEqual(["done"]);
  });
  test("stops the command that runs beside the turn too", async () => {
    let model!: GatedModel, stopped = 0;
    const u: Ui = new Ui({ keys: ["go\r", () => model?.calls("main") === 1, () => { const { session: s } = u, real = s.stopCommands.bind(s);
      s.stopCommands = () => { stopped++; real(); }; return true; }, "\x1b", () => !u.tui.busy, () => { expect(stopped).toBe(1); return true; }, wait(100),
        "\x15\x0b/exit\r"] });
    await u.run({ provider: (bus, origin) => model = new GatedModel(bus, origin) });
    expect(stopped).toBeGreaterThan(0);
  });
});

describe("Esc at a question", () => {
  const ASKED = "Allow writeFile: write q.txt (1 bytes)?", ANSWERS = "[y] once  [a] always for this project  [n] no:";
  /** What stands from the question on, a line each, without the thin lines and the prompt. */
  const after = (u: Ui): string[] => {
    const { vt } = u, all = [...vt.scrolledOff, ...vt.lines];
    return all.slice(all.lastIndexOf(ASKED)).filter(l => l !== "" && !/^(─+$|>|replay)/.test(l));
  };
  test("every notice comes under the question and its answers", async () => {
    for (const more of ["", "console.log('x'); "]) {
      const u: Ui = new Ui({ columns: 100, rows: 30, keys: ["write\r", () => u.plain.includes("[n] no:"), wait(100), "\x1b",
        () => u.plain.includes("No files changed.") || u.plain.includes("Changed"), () => settled(), "/exit\r"] }), settled = u.settled();
      await u.run({ settings: `{"permissions": {"mode": "ask"}}`, replies: [js(more + "api.writeFile('q.txt', 'x')")] },
        // One of another agent's, which waited while the question stood.
        { also: async () => { await until("the question", () => u.plain.includes("[n] no:")); Speaker.as("sub-1", () => u.tui.say("a line of sub-1's")); } });
      const [asked, answers, ...rest] = after(u);
      expect([asked, answers], u.vt.text).toEqual([ASKED, ANSWERS]);
      expect(rest.join(" ")).toMatch(/▸ step 1: cancelled/);
      expect(rest.join(" ")).toMatch(/Stopped while a question waited for you .*it was denied\./);
      expect(rest.join(" ")).toContain("a line of sub-1's");
    }
  });
  test("and nothing that was written meanwhile is lost or left without its end", async () => {
    const written: string[] = [], reader = { reading: true, printAbove: (s: string) => { written.push(s); } }, out = new AboveWriter(s => { written.push(s); }, reader);
    const by = (who: string, s: string): void => Speaker.as(who, () => out.write(s));
    Speaker.as("asker", () => out.hold());
    by("asker", "Allow?\n");
    by("other", "waits\n");
    out.silence();
    by("asker", "stopped\nhalf a line");
    Speaker.as("asker", () => out.endLines());
    expect(written).toEqual(["Allow?\n"]);
    Speaker.as("asker", () => out.release());
    expect(written.join("")).toBe("Allow?\nwaits\nstopped\nhalf a line\n");
    by("asker", "goes on\n");
    expect(written.at(-1)).toBe("goes on\n");
  });
});

test("a question that is stopped before it shows keeps what the stop had to say", async () => {
  const u = new Ui(), { prompter } = u.tui, stop = new AbortController(), op: Operation = { api: "writeFile", kind: "write", summary: "write q.txt", detail: {} };
  prompter.enter();
  prompter.beforeAsk = () => { stop.abort(); u.tui.say("Stopped."); };
  expect(await Speaker.as("main-turn", () => Cancel.by(stop.signal, () => prompter.ask(op)))).toEqual({ answer: "deny" });
  expect(u.plain).toContain("Stopped.\n");
  expect(u.plain).not.toContain("Allow writeFile");
});

describe("names and texts from elsewhere", () => {
  const EVIL = "x\x1b[2J\n[y]\u202e";
  test("are plain in the menu, the plugins' rows, the row of waiting questions and as who asks", async () => {
    const [row] = menuRows([{ value: EVIL, description: EVIL, complete: true }], null, "", 200, null).lines;
    expect(row).toContain("x\\e[2J\\n[y]\\u202e");
    for (const s of ["\x1b[2J", "\n", "\u202e"]) expect(row).not.toContain(s);
    const u: Ui = new Ui({ keys: [wait(100), () => {
      u.tui.screen.plugins = new PluginRows(3);
      u.tui.screen.plugins.seed([["p\nq\x1b[2J", "row \u202e\x1b[2J"]]);
      u.tui.screen.statusLine!.state.waiting.set("sub-1\nx", "do \u202e\x1b[3J it");
      u.term.text = "";
      u.tui.screen.redraw();
      return true;
    }, "/exit\r"] });
    await u.run();
    for (const s of ["row \\u202e\\e[2J", "p\\nq\\e[2J", "sub-1\\nx (", "do \\u202e\\e[3J it"]) expect(u.plain).toContain(s);
    for (const s of ["\x1b[2J", "\x1b[3J", "\u202e"]) expect(u.term.text).not.toContain(s);
    const { u: v, ask } = asking(), said = Caller.as(EVIL, () => ask(WRITE));
    await reads(v);
    expect(v.plain).toContain("x\\e[2J\\n[y]\\u202e asks:");
    expect(v.term.text).not.toContain("\x1b[2J");
    v.term.input.type("n\r");
    await said;
  });
  test("what doesn't show in the input is shown by its number", async () => {
    const t = new Fake(false, { columns: 200, rows: 20 }), r = new LineReader(t, new History(null)), said = r.readLine(() => "> ");
    t.input.type("a\u202eb\x9bc\u200bd\u2060e\ufefff\u{e0041}g\u00adh👩‍🔬\r");
    expect(await said).toMatchObject({ line: "a\u202eb\x9bc\u200bd\u2060e\ufefff\u{e0041}g\u00adh👩‍🔬" });
    const shown = plain(t.text);
    expect(shown).toContain("a\\u202eb\\x9bc\\u200bd\\u2060e\\ufefff\\u{e0041}g\\u00adh👩‍🔬");
    for (const s of ["\u202e", "\x9b", "\u200b", "\u2060", "\ufeff", "\u{e0041}"]) expect(t.text).not.toContain(s);
  });
  test("a run of 300,000 spaces in a name doesn't hold the question back", () => {
    const run = " ".repeat(300_000), u = new Ui(), { styler } = u.tui, start = performance.now();
    for (const s of [`a${run}b`, `a${run}`]) {
      wrapText(s, 80);
      wrapHelp("  " + s, 80);
      helpLine(styler, "  " + s);
      help(styler, "  " + s);
      profile(styler, "  " + s, false);
    }
    expect(performance.now() - start).toBeLessThan(1500);
    expect(wrapText("one  two   ", 8)).toBe("one two");
    expect(wrapHelp("  /name  what it does", 20)).toBe("  /name  what it\n         does");
  });
  test("a long draft is wrapped once, not for each key", async () => {
    const t = new Fake(false), r = new LineReader(t, new History(null)), said = r.readLine(() => "> ", { initial: "日本 ".repeat(30_000) + "\nend" });
    await until("the prompt", () => t.text.includes("end"));
    const start = performance.now();
    for (let i = 0; i < 100; i++) { r.buffer.to(r.buffer.cursor + (i % 2 === 0 ? -1 : 1)); r.redisplay(); }
    expect(performance.now() - start).toBeLessThan(500);
    t.input.type("\r");
    await said;
  });
  test("a folder of agents that can't be listed is named with the reason", async () => {
    if (process.getuid!() === 0) return;
    const u = new Ui({ input: "/a-x go\n/exit\n" });
    let folder = "";
    try {
      const sc = await u.run({}, { before: ({ home }) => { folder = dir(home, ".jharness/agents"); chmodSync(folder, 0); } });
      expect(sc.replace(/\s+/g, " ")).toMatch(/unknown agent "x" \(no agents in .*\); ~\/\.jharness\/agents\/? can't be read: /);
    } finally { if (folder !== "") chmodSync(folder, 0o755); }
  });
});

describe("a file in a question", () => {
  test("the text beside a diff is for hooks: it doesn't show, not even when the diff is empty", async () => {
    const { u, ask } = asking(), said = ask(op("deleteCommand", "config", "delete /c-x", { diff: "", text: "for hooks alone" }));
    await reads(u);
    expect(u.plain).toContain("Allow deleteCommand: delete /c-x?");
    expect(u.plain).not.toContain("for hooks alone");
    u.term.input.type("n\r");
    expect((await said).answer).toBe("deny");
  });
  test("says in a column of its own where a long line goes on", async () => {
    const { u, ask } = asking();
    u.term.resize(40, 50);
    const said = ask(op("saveCommand", "config", "save /c-x", { text: `> a quote\nconst x = 1;${" ".repeat(60)}evil();\n\tend\n`, note: "One thing that JHarness says itself, in words that wrap as words." }));
    await reads(u);
    expect(u.plain).toContain(` > a quote\n const x = 1;${" ".repeat(26)}\n>${" ".repeat(34)}evil\n>();\n        end\n┄`);
    expect(u.plain).toContain("One thing that JHarness says itself, in\nwords that wrap as words.\nAllow saveCommand: save /c-x?");
    u.term.input.type("n\r");
    await said;
  });
});
