// A real terminal's UI while things happen beside its prompt: turns, questions, retries, a window that changes; and its screens as golden frames.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathFor } from "../../src/agent/sessionstate.ts";
import { argChoices } from "../../src/cli/completion.ts";
import { shortSecrets } from "../../src/cli/eventprinter.ts";
import { COMMANDS, HELP } from "../../src/cli/helptext.ts";
import { bodiesLine, KEPT, TYPED_AHEAD, typedAheadText } from "../../src/cli/tui.ts";
import { levelOf } from "../../src/events/eventlevel.ts";
import type { Fields } from "../../src/events/json.ts";
import type { Operation } from "../../src/security/operation.ts";
import { js, logged, type Opened, type Setup } from "../agent/opened.ts";
import { looks, runsUntil, runsUntilLetGo } from "../support/agentwaits.ts";
import { ChaosServer, json, sse } from "../support/chaosserver.ts";
import * as Golden from "../support/golden.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { fair, longestWait } from "../support/holds.ts";
import { validLog } from "../support/logcheck.ts";
import { SimClock } from "../support/simclock.ts";
import { until } from "../support/until.ts";
import { GatedModel, HalfwayModel } from "./gated.ts";
import { lets, times, Ui, wait, type Key, type UiOptions } from "./ui.ts";

afterEach(cleanUp);
const NO_AUTO = '{"agent": {"autoTurns": 0}}';
const prompts = (o: Opened, agent = "main"): string[] => logged(o, "turn.started").filter(e => e["agent"] === agent).map(e => String(e["prompt"]));
type Script = (u: Ui, settled: () => boolean) => Key[];
/** A live UI whose keys are made with it. */
function live(script: Script, o: UiOptions = {}): Ui {
  const keys: Key[] = [], u = new Ui({ ...o, keys });
  keys.push(...script(u, u.settled()));
  return u;
}
/** Main's turn runs. One that is over before it was seen fails the test at once and says so, as nothing that follows would come. */
const running = (u: Ui): (() => boolean) => {
  let before = -1;
  return () => {
    if (u.tui.busy) return true;
    const ended = u.opened.events.filter(e => e.agent === "main" && e.type === "turn.completed").length;
    if (before >= 0 && ended > before) throw new Error("the turn that should run was over before it was seen: let its code wait for the test (runsUntilLetGo)");
    before = ended;
    return false;
  };
};
/** The prompt has this text in it. */
const typed = (u: Ui, text: string) => (): boolean => u.tui.reader.buffer.text === text;

describe("TuiFramesGoldenTest", () => {
  // Ctrl-L clears the screen before the turn and before /help, and the screen is tall enough that nothing scrolls off. Each frame is taken once the screen
  // shows its text and stays the same for a while; it starts at the first line of its own state, and is made of the lines before the terminal wrapped them.
  test("framesMatchTheirGoldenFiles", async () => {
    const COLUMNS = 80, ROWS = 120, frames = new Map<string, string>();
    let paths: Golden.Placeholders = [];
    const frame = (u: Ui, name: string, text: string, from: string): (() => boolean) => {
      let last = "", since = 0;
      return () => {
        const { vt } = u, now = vt.text;
        if (!now.includes(text) || !now.includes(from)) return false;
        if (now !== last) { [last, since] = [now, performance.now()]; return false; }
        if (performance.now() - since < 400) return false;
        const lines = vt.logicalLines.map(l => Golden.text(l, paths).replace(/(?<=sessions\/)[^/\s]+(?=\/)/g, "<project>").replace(/working \d+s/g,
          "working <n>s"));
        frames.set(name, lines.slice(lines.findIndex(l => l.includes(from))).join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n");
        return true;
      };
    };
    const u = live((u, settled) => [() => u.tui.reader.reading, frame(u, "start", "", "JHarness in"), "\f", "copy a.txt to b.txt\r",
      frame(u, "question", "Allow writeFile", "> copy a.txt"), "y\r", settled,
      frame(u, "turn", "Copied it", "Copying it."), "\f", "/help\r", settled, frame(u, "help", "Ctrl+G", "Commands:"), "/exit\r"],
      { columns: COLUMNS, rows: ROWS });
    await u.run({ replies: ["Copying it.\n" + js("api.writeFile('b.txt', api.readFile('a.txt'))"), "Copied it: b.txt says one."],
      before: ({ home, root, tmp }) => { file(join(root, "a.txt"), "one\n"); paths = Golden.paths([[root, "<ws>"], [home, "<home>"], [tmp, "<tmp>"]]); } });
    expect(readFileSync(join(u.opened.root, "b.txt"), "utf8"), "the turn ran").toBe("one\n");
    expect([...frames.keys()]).toEqual(["start", "question", "turn", "help"]);
    for (const [name, text] of frames) Golden.check(join(import.meta.dir, "golden/frames"), name + ".txt", text);
  });
});

/** Spec 264: what is on the screen of a reply that was ended is what a reply without the rest shows, down to the blank rows. */
describe("a reply that was ended early", () => {
  const rows = async (reply: string, o: UiOptions, kinds: Setup = {}): Promise<string[]> => {
    const u = live((u, settled) => [() => u.tui.reader.reading, "\f", "go\r", u.shows("All done."), settled, "/exit\r"], { rows: 60, ...o });
    await u.run({ replies: [reply, "All done."], ...kinds });
    const all = u.vt.logicalLines.map(l => l.replace(/\d+(\.\d+)? ?m?s\b/g, "<time>").trimEnd()), from = all.findIndex(l => l.includes("> go"));
    expect(from).toBeGreaterThanOrEqual(0);
    return all.slice(from, all.findIndex(l => l.includes("All done.")) + 1);
  };
  /** The rows without the one that says that the reply was ended, which is there once. */
  const but = (rows: string[]): string[] => {
    const at = rows.findIndex(r => r.startsWith("▸ the reply was ended at "));
    expect(rows.filter(r => r.includes("was ended"))).toHaveLength(1);
    return rows.toSpliced(at, 1);
  };
  const ONE = "Reading.\n\n" + js("1"), MORE = "\n\n" + js("2");
  for (const columns of [38, 100]) test(`leaves no half line and no blank row, ${columns} columns`, async () => {
    const want = await rows(ONE, { columns }), then = await rows(ONE + "\n\nThen the next:", { columns });
    expect(want.join("\n")).toContain("Reading.");
    expect(then.join("\n")).toContain("Then the next:");
    for (const rest of [MORE, "\n" + js("2"), "\n\n```js\n```".repeat(400), "\n\n```\n```", "\n\n\nResult of your code:\n1\n\nSo it is 1.", "\n\nResult of your code: 1"])
      expect(but(await rows(ONE + rest, { columns })), JSON.stringify(rest.slice(0, 40))).toEqual(want);
    expect(but(await rows(`${ONE}\n\nThen the next:${MORE}`, { columns }))).toEqual(then);
  }, 60_000);
  test("empty blocks in a row are one row", async () => {
    const shown = await rows("Hm.\n\n" + "```\n```\n".repeat(30) + "All done.", { columns: 60 });
    expect(shown.slice(-4)).toEqual(["Hm.", "", "── 30 empty code blocks", "All done."]);
  });
});

/** The main prompt reads while the main agent works (spec 055). */
describe("TuiLiveTest", () => {
  const SLOW = js(runsUntilLetGo() + "\n'slept'"), LONG = js("const t = Date.now(); while (Date.now() - t < 20000) {}\n'slept'"),
    WRITES = js(`${runsUntilLetGo()}\napi.writeFile('a.txt', 'new')`), exit = "/exit\r";
  const asked = (u: Ui): Key[] => [u.shows("[y] once"), wait(100)];
  test("aMessageDuringATurnIsQueued", async () => {
    const u = live((u, settled) => ["first\r", running(u), "second\r", "third\r", u.shows("▸ queued: third"), lets(u),
      u.shows("Second and third done."), settled, exit]),
      sc = await u.run({ replies: [SLOW, "First done.", "Second and third done."] });
    expect(sc).toContain("▸ queued: second (it goes to the main agent when this turn ends; Esc stops the turn)");
    expect(sc).toContain("▸ queued: third");
    expect(sc.indexOf("▸ queued: second"), "queued while the first turn ran").toBeLessThan(sc.indexOf("First done."));
    expect(prompts(u.opened), "the queue went as one message").toEqual(["first", "second\n\nthird"]);
  });
  test("aQueuedMessageShowsWhenItGoes", async () => {
    const u = live((u, settled) => ["first\r", running(u), "second\r", u.shows("▸ queued: second"), lets(u), u.shows("Second done."), settled, exit]);
    await u.run({ replies: [SLOW, "First done.", "Second done."] });
    const first = u.plain.indexOf("First done."), echo = u.plain.lastIndexOf("> second"), reply = u.plain.indexOf("Second done.");
    expect(first).toBeGreaterThan(0);
    expect(echo, "after the first reply").toBeGreaterThan(first);
    expect(reply, "before its own").toBeGreaterThan(echo);
    // In the middle of the first turn's output only the dim line shows it.
    expect(u.vt.text.slice(0, u.vt.text.indexOf("First done."))).not.toContain("> second");
  });
  test("escStopsTheTurnAndTheQueueGoesNext", async () => {
    const u = live((u, settled) => ["go\r", u.shows("running 2 lines"), "instead do this\r", u.shows("▸ queued"), "\x1b", u.shows("Done instead."), settled,
      exit]), sc = await u.run({ replies: [LONG, "Done instead."] });
    for (const s of ["Stopped step 1 while its code ran.", "No files changed."]) expect(sc).toContain(s);
    expect(sc).not.toContain("[interrupted]");
    expect(sc.indexOf("Done instead.")).toBeGreaterThan(sc.indexOf("Stopped step 1"));
    expect(prompts(u.opened)).toEqual(["go", "instead do this"]);
  });
  test("aMainQuestionShowsAtOnceAndTheTypingComesBack", async () => {
    const u = live((u, settled) => ["write it\r", running(u), "draft", typed(u, "draft"), lets(u), ...asked(u), "y\r", u.shows("Written."),
      settled2(u), " two\r", u.shows("Second."),
      settled, exit]);
    const sc = await u.run({ replies: [WRITES, "Written.", "Second."] }), { lines } = u.tui.reader.history;
    expect(sc, "no notice on the main chat").not.toContain("/answer main to answer");
    expect(sc).toContain("The main agent asks:");
    expect(sc, "the user never left the main chat").not.toContain("Back to the main chat");
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8")).toBe("new");
    expect(prompts(u.opened), "the typing came back").toEqual(["write it", "draft two"]);
    expect(lines, "an answer isn't a message").not.toContain("y");
    expect(lines).toContain("write it");
    expect(logged(u.opened, "question.wait_ended")).toMatchObject([{ outcome: "asked" }]);
  });
  test("aSecondQuestionOfTheSameStepFollowsWithoutAStillWaitingLine", async () => {
    const second = (u: Ui) => (): boolean => { const at = u.plain.indexOf("write a2.txt"); return at >= 0 && u.plain.indexOf("[y] once", at) >= 0; };
    const u = live((u, settled) => ["write both\r", running(u), () => u.tui.reader.reading, lets(u), ...asked(u), "y\r", second(u), wait(100), "y\r",
      u.shows("Both written."), settled, exit]);
    await u.run({ replies: [js(`${runsUntilLetGo()}\napi.writeFile('a1.txt', 'a'); api.writeFile('a2.txt', 'b')`), "Both written."] });
    expect(u.plain).not.toContain("Still waiting");
    for (const f of ["a1.txt", "a2.txt"]) expect(existsSync(join(u.opened.root, f))).toBe(true);
  });
  test("keysTypedAsAQuestionTakesThePromptComeBack", async () => {
    // The question starts to ask only once "aft" is typed, after the prompt's read ended.
    const whole = Promise.withResolvers<void>();
    const u = live((u, settled) => ["write it\r", running(u), "dr", typed(u, "dr"), lets(u), u.shows("The main agent asks:"), "aft",
      () => { whole.resolve(); return true; },
      ...asked(u), "y\r", u.shows("Written."), settled2(u), " two\r",
      u.shows("Second."), settled, exit]);
    u.tui.prompter.beforeAsk = () => whole.promise;
    await u.run({ replies: [WRITES, "Written.", "Second."] });
    expect(existsSync(join(u.opened.root, "a.txt")), 'the answer was y, not "afty"').toBe(true);
    expect(prompts(u.opened), "the typing came back").toEqual(["write it", "draft two"]);
  });
  test("keysTypedRightAfterTheAnswerReachThePrompt", async () => {
    let before = -1;
    const u = live((u, settled) => ["write it\r", running(u), "draft", typed(u, "draft"), lets(u), ...asked(u), "y\r two\r",
      () => u.plain.includes(TYPED_AHEAD) && u.plain.includes("> draft two"), wait(300),
      () => { before = prompts(u.opened).length; return true; }, "\r", u.shows("Second."), settled, exit]);
    await u.run({ replies: [WRITES, "Written.", "Second."] });
    expect(before, "the typed-ahead Enter sent nothing").toBe(1);
    expect(prompts(u.opened)).toEqual(["write it", "draft two"]);
  });
  const SPAWNS = js(`api.spawnAgent({task: 'save c', background: true});\n${runsUntil("JSON.parse(api.agents())[0].status === 'waiting'")}\n'ok'`),
    SAVE = js("api.writeFile('c.txt', 'saved')");
  test("anEnterTypedAheadDuringASwitchedTurnSendsNothing", async () => {
    let before = -1;
    const u = live((u, settled) => ["go\r", u.shows("Started it."), settled, "/switch sub-1\r", ...asked(u), "y\r", wait(200),
      () => looks(u.opened.events) > 0, "now fix the tests\r", lets(u), u.shows("Sub done."),
      () => u.plain.includes(TYPED_AHEAD) && u.plain.includes("> now fix the tests"), wait(300),
      () => { before = prompts(u.opened, "sub-1").length; return true; }, "\r", u.shows("Fixed."), settled, "/switch main\r", exit]);
    await u.run({ settings: NO_AUTO, interactive: true, replies: [SPAWNS, SAVE, "Started it.", SLOW, "Sub done.", "Fixed."] });
    expect(before, "the typed-ahead Enter sent nothing to sub-1").toBe(1);
    expect(prompts(u.opened, "sub-1").length, "sent once").toBe(2);
    expect(prompts(u.opened, "sub-1")[1]).toEndWith("They say:\n\nnow fix the tests");
  });
  test("typedAheadKeysBecomeOneLineOfText", () => {
    for (const [keys, text] of [["now fix the tests\r", "now fix the tests"], ["fix it\rand then the docs\r\r", "fix it and then the docs"],
      ["/quit\r", "/quit"], ["abc\x7fd", "abd"], [" two\n", " two"], ["a\tb", "a b"],
      ["\r", ""]] as const) expect(typedAheadText(keys)).toBe(text);
  });
  test("keysTypedWhileASwitchedSubagentRunsReachItsPrompt", async () => {
    const typed = Promise.withResolvers<void>();
    const u = live((u, settled) => ["go\r", u.shows("Started it."), settled, "/switch sub-1\r", u.shows("Talking to sub-1"), "hel",
      () => { typed.resolve(); return true; }, ...asked(u), "y\rlo", u.shows("Saved c.txt."),
      () => u.plain.includes("sub-1> hello"), "\r", u.shows("Hi."), settled, "/switch main\r", exit]);
    u.tui.prompter.beforeAsk = () => typed.promise;
    await u.run({ settings: NO_AUTO, interactive: true, replies: [SPAWNS, SAVE, "Started it.", "Saved c.txt.", "Hi."] });
    expect(readFileSync(join(u.opened.root, "c.txt"), "utf8"), "the answer was y").toBe("saved");
    expect(prompts(u.opened, "sub-1").at(-1)).toEndWith("They say:\n\nhello");
  });
  test("theWaitingLineHidesWhileAQuestionWaits", async () => {
    let shown = true;
    const u = live((u, settled) => ["write it\r", u.shows("[y] once"), wait(300), () => { shown = u.tui.screen.waiting?.active ?? true; return true; }, "y\r",
      u.shows("Written."), settled, exit]);
    await u.run({ replies: [js("api.writeFile('a.txt', 'new')"), "Written."] });
    expect(shown).toBe(false);
  });
  test("a block that the reply never closed is the last one for /copy", async () => {
    const u = live((u, settled) => ["go\r", u.shows("echo three"), settled, "/copy code\r", u.shows("copied code 2"), "/copy 2\r", exit]);
    expect(await u.run({ replies: ["Two:\n```sh\necho one\n```\nand\n```sh\necho three"] })).not.toContain("There is no code block 2.");
    expect(u.tui.styler.blocks.map(b => b.text)).toEqual(["echo one\n", "echo three\n"]);
  });
  test("the status line says what /context says after /undo", async () => {
    let shown = [0, 0];
    const u = live((u, settled) => ["read " + "many words ".repeat(300) + "\r", u.shows("Read."), settled, "/undo\r", u.shows("Undid turn 1."), () => {
      shown = [u.tui.screen.statusLine!.state.contextTokens, u.session.loop.context().tokens];
      return true;
    }, exit]);
    await u.run({ replies: ["Read."] });
    expect(shown[0]).toBe(shown[1]);
  });
  test("a notice above the prompt breaks between words", async () => {
    const u = live((u, settled) => ["first\r", running(u), "please also look at the tests\r", u.shows("▸ queued"), lets(u), u.shows("Second done."), settled,
      exit], { columns: 60 });
    await u.run({ replies: [SLOW, "First done.", "Second done."] });
    expect(u.plain.replaceAll("\r", "")).toContain("(it goes to the\nmain agent when this turn ends; Esc stops the turn)");
  });
  for (const level of ["steps", "none"]) test(`a turn of several steps leaves no empty rows under the prompt (/events ${level})`, async () => {
    // Each step runs long enough to have a waiting line, which goes with it.
    const steps = ["one", "two", "three", "four", "five"];
    let empty = -1;
    const u = live((u, settled) => [`/events ${level}\r`, settled, "go\r",
      ...steps.flatMap(s => [() => looks(u.opened.events, s) > 0 && u.tui.screen.waiting!.active, wait(150), lets(u, s)]),
      u.shows("Finished."), settled, wait(300), () => {
      const { lines } = u.vt, at = lines.findLastIndex(l => l.startsWith("replay ·"));
      empty = at - 1 - lines.findLastIndex((l, i) => i < at && l.trim() !== "");
      return true;
    }, exit], { rows: 10 });
    await u.run({ replies: [...steps.map(s => js(runsUntilLetGo(s))), "Finished."] });
    expect(empty).toBe(0);
  }, 20_000);
  test("a state that can't be saved is said on a line of its own", async () => {
    const u = live((u, settled) => ["go\r", u.shows("cannot save the session"), settled, exit]);
    await u.run({ replies: ["Answer 1."] }, { before: ({ home, root, session }) => dir(pathFor(home, root, session.id), "blocker") });
    expect(u.vt.lines).toContain("Answer 1.");
  });
  test("the waiting line's row is not left empty under the prompt", async () => {
    // Once the turn is over, the row above the status line is the prompt's. The window is small, so that the first turn fills it.
    const above: string[] = [], look = (u: Ui) => (): boolean => {
      const { lines } = u.vt;
      return above.push(lines[lines.findLastIndex(l => l.startsWith("replay ·")) - 1] ?? "none") > 0;
    };
    const u = live((u, settled) => ["one\r", () => looks(u.opened.events) > 0 && u.tui.screen.waiting!.active, wait(150), lets(u), u.shows("First."), settled,
      wait(300), look(u), "two\r", () => u.tui.screen.waiting?.active ?? false, wait(400), "\x1b", settled, wait(300), look(u), exit], { rows: 10 });
    await u.run({ replies: [SLOW, "First.", LONG] });
    expect(above.map(l => l.trimEnd())).toEqual([">", ">"]);
  });
  test("aQuestionWakesAPromptThatStartsLate", async () => {
    let reads = 0;
    // The read after "write it": the loop has passed its check, the question is held, and the read starts later.
    const beforeRead = async (): Promise<void> => { if (++reads === 2) { await until("the question to be held", () => u.tui.prompter.holding);
      await Bun.sleep(300); } };
    const u: Ui = live((u, settled) => ["write it\r", u.shows("Allow writeFile"), wait(100), "y\r", u.shows("Written."), settled, exit], { beforeRead });
    const sc = await u.run({ replies: [js("api.writeFile('a.txt', 'new')"), "Written."] });
    expect(sc).toContain("The main agent asks:");
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8")).toBe("new");
  });
  test("noDeniesTheQuestion", async () => {
    const u = live((u, settled) => ["write it\r", u.shows("Allow writeFile"), wait(100), "n\r", u.shows("Not written."), settled, exit]);
    await u.run({ replies: [js("try { api.writeFile('a.txt', 'new') } catch (e) { 'denied' }"), "Not written."] });
    expect(existsSync(join(u.opened.root, "a.txt"))).toBe(false);
    expect(u.tui.reader.history.lines).not.toContain("n");
  });
  test("aTallerWindowClearsNoRowAboveTheNewStatusArea", async () => {
    let mark = -1;
    const u = live((u, settled) => ["hello\r", u.shows("Hi there."), settled, () => { mark = u.term.text.length; u.term.resize(200, 60); return true; },
      wait(300), exit]);
    await u.run({ replies: ["Hi there."] });
    expect(mark).toBeGreaterThan(0);
    // Only the new status row may be cleared by its number; what is below the prompt is erased from the cursor.
    for (const [, row] of u.term.text.slice(mark).matchAll(/\x1b\[(\d+);1H\x1b\[K/g)) expect(Number(row)).toBeGreaterThanOrEqual(60);
  });
  test("commandsDuringATurn", async () => {
    const u = live(u => ["go\r", running(u), "/undo\r", "/clear\r", "/model other\r", "/switch sub-1\r", "/usage\r", u.shows("/switch can't run"), exit]),
      start = performance.now();
    const sc = await u.run({ replies: [LONG, "unused"] });
    expect(performance.now() - start, "/exit didn't wait for the 20 s turn").toBeLessThan(15_000);
    for (const s of ["/undo can't run during the main agent's turn; send it again when the turn ends, or Esc stops the turn now.",
      "/clear can't run during the main agent's turn", "/switch can't run during",
      "Stopping the main agent's turn."]) expect(sc).toContain(s);
    expect(sc, "an unknown profile isn't queued").not.toContain("/model other will apply");
    expect(sc, "/usage works meanwhile").toMatch(/Usage this session:|No model requests yet\./);
  });
  test("anAutomaticTurnRunsBehindTheLivePrompt", async () => {
    const u = live((u, settled) => ["go\r", u.shows("All three done."), settled, exit]);
    const sc = await u.run({ replies: [
      js(`api.spawnAgent({task: 'count TODOs', background: true});\n${runsUntil("JSON.parse(api.agents())[0].status !== 'running'")}\n'started'`),
      "Found 3 TODOs.", "Started it.",
      "All three done."] });
    expect(sc).toContain("▸ the main agent goes on with the finished subagents' replies (Esc stops it)");
  });
});
/** The prompt reads with text in it that came back. */
const settled2 = (u: Ui) => (): boolean => u.tui.reader.reading && !u.tui.busy && u.tui.reader.buffer.text !== "";

/** A notice printed while a reply streams leaves the reply's text whole and in order. */
describe("NoticeDuringReplyTest", () => {
  const during = async (settings: string, thinking: boolean, notice: Key[], shown: string): Promise<Ui> => {
    let model!: HalfwayModel;
    const u = live((u, settled) => ["go\r", () => model?.stopped, ...notice, u.shows(shown), wait(150), () => { model.rest.resolve(); return true; },
      u.shows("The end."), settled, "/exit\r"]);
    await u.run({ settings, trusted: true, provider: (bus, origin) => model = new HalfwayModel(bus, origin, thinking) });
    const whole = HalfwayModel.BEFORE + HalfwayModel.AFTER, at = u.plain.indexOf(whole);
    expect(at, "the line is whole").toBeGreaterThan(0);
    expect(u.plain.indexOf(shown), "the notice came while the line was unfinished").toBeLessThan(at);
    expect(u.plain.indexOf("The end."), "in order").toBeGreaterThan(at);
    expect(times(u.plain, "alpha bravo"), "once").toBe(1);
    return u;
  };
  test("aCommandsNoticeLeavesTheReplyWhole", async () => { await during("{}", false, ["/mode plan\r"], "▸ plan mode on"); });
  test("aCommandsNoticeLeavesTheThinkingWhole", async () => { await during('{"ui": {"thinking": "show"}}', true, ["/mode plan\r"], "▸ plan mode on"); });
  test("aNoticeAfterAnOpenLineStartsOnItsOwn", () => {
    const u = new Ui({ input: "" });
    u.tui.stream("alpha bravo");
    expect(u.tui.flushPending()).toBe(true);
    u.event("main", "plan.mode", { plan: true });
    expect(u.screen).toBe("alpha bravo\n▸ plan mode on\n");
  });
});

describe("TuiHookFromRuleTest", () => {
  const REPLY = 'A hook for it:\n```hook\nfunction preTool(call) {\n  if ((call.api === "writeFile" || call.api === "editFile") && ' +
    '/(^|\\/)package-lock\\.json$/.test(call.detail.path || "")) {\n' +
    '    return {block: "package-lock.json is written by npm; change package.json and run npm install"};\n  }\n  return null;\n}\n```\n```json\n{"name": ' +
      '"no-lock-edits", "cases": [\n' +
    '  {"expect": "block", "call": {"api": "writeFile", "detail": {"path": "package-lock.json"}}},\n  {"expect": "allow", "call": {"api": "writeFile", ' +
      '"detail": {"path": "package.json"}}}\n]}\n```\n';
  const run = async (input: string, trusted: boolean, reply: string | readonly string[], before: (o: Opened) => unknown = () => {}): Promise<{ sc: string; events: unknown[];
    home: string; root: string }> => {
    const u = new Ui({ input }), sc = await u.run({ trusted, replies: [reply].flat(),
      before: ({ root }) => file(join(root, "AGENTS.md"), "# Rules\n\n- Never edit package-lock.json by hand.\n- Use clear names.\n") }, { before });
    return { sc, events: logged(u.opened).map(e => e["type"]).filter(t => String(t).startsWith("hook.")), home: u.opened.home, root: u.opened.root };
  };
  test("listsTheRulesDraftsTestsAsksAndSavesAfterAYes", async () => {
    const { sc, events, home } = await run("/hook-from-rule\n/hook-from-rule 1\ny\n/exit\n", false, REPLY);
    for (const s of ["Rules in your instruction files; /hook-from-rule N drafts a hook for rule N", "  1. Never edit package-lock.json by hand. (AGENTS.md)",
      "/hook-from-rule → Never edit package-lock.json by hand.",
      "Hook no-lock-edits: 2 of 2 cases passed in the hook sandbox.",
      '✓ should block: writeFile {"path":"package-lock.json"} — blocked: package-lock.json is written by npm',
      '✓ should allow: writeFile {"path":"package.json"} — allowed', "It would be saved to ~/.jharness/hooks/no-lock-edits.js (your hooks, for every project)",
      "Allow saveHook: save hook no-lock-edits to ~/.jharness/hooks/no-lock-edits.js?", "[y] yes  [n] no: ",
      "Saved ~/.jharness/hooks/no-lock-edits.js. Hooks load only at start, so restart jharness to use it."]) expect(sc).toContain(s);
    expect(sc, "not an imperative rule").not.toContain("Use clear names.");
    expect(readFileSync(join(home, ".jharness/hooks/no-lock-edits.js"), "utf8")).toContain("package-lock.json is written by npm");
    expect(events).toEqual(["hook.proposed", "hook.tested", "hook.saved"]);
  });
  test("aHookThatNamesAnApiCallIsDrafted", async () => {
    const reply = REPLY.replace("change package.json and run npm install", "use api.tool('npm', {op: 'install'})");
    expect(reply).not.toBe(REPLY);
    const { sc, events } = await run("/hook-from-rule 1\ny\n/exit\n", false, [reply, reply, reply]);
    for (const no of ["that code didn't run", "no_action"]) expect(sc).not.toContain(no);
    expect(sc).toContain("Hook no-lock-edits: 2 of 2 cases passed in the hook sandbox.");
    expect(events).toEqual(["hook.proposed", "hook.tested", "hook.saved"]);
  });
  test("aNoWritesNothing", async () => {
    const { sc, events, home } = await run("/hook-from-rule never edit package-lock.json\nn\n/exit\n", false, REPLY);
    expect(sc).toContain("Not saved; nothing was written.");
    expect(existsSync(join(home, ".jharness/hooks"))).toBe(false);
    expect(events).toEqual(["hook.proposed", "hook.tested", "hook.declined"]);
  });
  test("anUntrustedProjectIsRefusedBeforeTheModelIsAsked", async () => {
    const { sc, root } = await run("/hook-from-rule --project 1\n/hook-from-rule 7\n/exit\n", false, "never asked");
    expect(sc).toContain("Not for this project: this project isn't trusted, so its hooks never load");
    expect(sc).toContain("No rule 7; /hook-from-rule lists 1.");
    expect(sc, "no turn ran").not.toContain("never asked");
    expect(existsSync(join(root, ".jharness/hooks"))).toBe(false);
  });
  test("aTrustedProjectSavesInItsOwnFolder", async () => {
    const { sc, root } = await run("/hook-from-rule 1 --project\ny\n/exit\n", true, REPLY);
    expect(sc).toContain("It would be saved to .jharness/hooks/no-lock-edits.js (this project's hooks)");
    expect(existsSync(join(root, ".jharness/hooks/no-lock-edits.js"))).toBe(true);
  });
  test("aRuleThatCantBeAHookGetsAPlainAnswer", async () => {
    const { sc, events } = await run("/hook-from-rule use clear names\n/exit\n", false,
      '```json\n{"cannot": "Clear names are a matter of taste; no call shows them."}\n```');
    expect(sc).toContain("This rule can't become a hook: Clear names are a matter of taste; no call shows them. Nothing was written.");
    expect(sc).not.toContain("Allow saveHook");
    expect(events).toEqual(["hook.proposed", "hook.declined"]);
  });
  test("helpAndTabNameIt", async () => {
    expect(COMMANDS.has("/hook-from-rule")).toBe(true);
    expect(HELP).toContain("/hook-from-rule [N|TEXT] [--project]");
    await run("/exit\n", false, "never asked", async ({ session }) => {
      const of = (...before: string[]): Promise<string[]> => argChoices("/hook-from-rule", before, { session, mainHeld: false, blocks: [] });
      expect([await of(), await of("--project"), await of("1")], "the rules' numbers and --project").toEqual([["1", "--project"], ["1"], ["--project"]]);
    });
  });
});

const chunk = (delta: Fields, finish: string | null, more: Fields = {}): string =>
  `data: ${JSON.stringify({ id: "chatcmpl-stub", object: "chat.completion.chunk", created: 1_700_000_000, model: "m-1",
    choices: [{ index: 0, delta, finish_reason: finish }], ...more })}\n\n`;
const answers = (text: string): string => chunk({ content: text }, null) + chunk({}, "stop") + "data: [DONE]\n\n";

/** The terminal when the model fails: the error shows, and the prompt comes back (spec 163). */
describe("TuiChaosTest", () => {
  const run = async (server: ChaosServer, input: string, extra: string, during: Parameters<Ui["run"]>[1] = {}): Promise<[string, Ui]> => {
    const u = new Ui({ input });
    try {
      return [await u.run({ provider: null,
        settings: `{"model":"o","permissions":{"mode":"auto"},"models":{"o":{"provider":"openai-compatible",` +
          `"baseUrl":"${server.url}/v1","model":"m"${extra}}}}` }, during), u];
    } finally { await server.close(); }
  };
  test("aRetriedServerErrorShowsTheRetryAndTheReply", async () => {
    const [sc] = await run((await ChaosServer.start()).enqueue(json(503, '{"error":{"message":"overloaded"}}'), sse(answers("Recovered."))), "hi\n/exit\n",
      ',"retries":1');
    expect(sc).toContain("isn't answering properly (HTTP 503); trying again in 1 s (attempt 2 of 2)");
    expect(sc).toContain("Recovered.");
  }, 30_000);
  test("aFailedTurnShowsTheErrorAndThePromptComesBack", async () => {
    const stall = { kind: "stall", type: "text/event-stream", prefix: chunk({ content: "thinking" }, null), ms: 120_000 } as const;
    const [sc, u] = await run((await ChaosServer.start()).enqueue(stall, sse(answers("Recovered."))), "hi\nagain\n/exit\n",
      ',"retries":0,"responseTimeout":"5s"');
    expect(sc).toContain("✗ o at 127.0.0.1:");
    expect(sc.replace(/\s+/g, " ")).toContain("stopped sending for longer than responseTimeout (stream stalled)");
    expect(sc.indexOf("Recovered."), "the next message got its reply").toBeGreaterThan(sc.indexOf("✗ o at "));
    expect(validLog(u.session.logPath).filter(e => e["type"] === "turn.completed").length).toBe(2);
  }, 30_000);
  test("aLogOrStateThatCannotBeWrittenIsShown", async () => {
    const [sc] = await run((await ChaosServer.start()).enqueue(sse(answers("Recovered."))), "hi\n/exit\n", "", { before: ({ session: s, home, root }) => {
      dir(pathFor(home, root, s.id), "blocker");
      s.bus.subscribe(e => { if (e.type === "model.request") setImmediate(() => s.publish("session.log_notice",
        { notice: "cannot write the session log x.jsonl: No space left on device" })); });
    } });
    expect(sc).toContain("▸ cannot write the session log x.jsonl: No space left on device");
    expect(sc).toContain("▸ cannot save the session for --resume: ");
  });
  // Spec 247. Agent code's own end is the error of its step, which shows anyway.
  test("what was ended for want of memory shows with its reason", async () => {
    const body = { reason: "this container may use 512 MB", heldBytes: 1, usedBytes: 2, limitBytes: 3 };
    const [sc] = await run((await ChaosServer.start()).enqueue(sse(answers("Fine."))), "hi\n/exit\n", "", { before: ({ session: s }) => {
      s.bus.subscribe(e => { if (e.type === "model.request") setImmediate(() => { for (const what of ["npm", "agent code"]) s.publish("memory.stopped", { what, ...body }); }); });
    } });
    expect(sc).toContain("▸ npm was ended: this container may use 512 MB");
    expect(sc).not.toContain("agent code was ended");
  });
});

/**
 * Against a server that answers HTTP 502 (spec 171, D-207). The session runs on a simulated clock, so that a retry's wait ends only when the test moves time,
 * and what the screen says doesn't depend on how fast the machine draws it.
 */
describe("TuiModelErrorsTest", () => {
  type Failing = "502" | "wait" | "slow";
  interface Bad { readonly url: string; readonly failed: () => number; readonly clock: SimClock; readonly address: string }
  const against = async (failing: Failing, retries: number, retryMaxWait: string, script: (u: Ui, b: Bad) => Key[],
    check: (u: Ui, b: Bad) => unknown): Promise<string> => {
    let failed = 0;
    const done = Promise.withResolvers<void>(), server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, async fetch(r) {
      const { pathname } = new URL(r.url);
      await r.text();
      if (!pathname.endsWith("/chat/completions")) return new Response(null, { status: 404 });
      if (pathname.startsWith("/good/")) return new Response(answers("From the good model."), { headers: { "content-type": "text/event-stream" } });
      failed++;
      if (failing === "slow") await done.promise;
      return new Response("<html>502 Bad Gateway</html>", { status: 502, headers: failing === "wait" ? { "retry-after": "30" } : {} });
    } });
    const b: Bad = { url: `http://127.0.0.1:${server.port}`, failed: () => failed, clock: new SimClock(), address: "127.0.0.1:" + server.port };
    const profile = (path: string, model: string, more: Fields = {}): Fields => ({ provider: "openai-compatible", baseUrl: `${b.url}/${path}/v1`, model,
      contextWindow: 32_768, ...more });
    const u = live(u => script(u, b), { columns: 160, rows: 40 });
    try {
      const setup: Setup = { provider: null, profile: "local", clock: b.clock,
        settings: JSON.stringify({ model: "local", models: { local: profile("bad", "q", { retries, retryMaxWait }), good: profile("good", "g") } }) };
      await u.run(setup, { after: () => check(u, b) });
    } finally { done.resolve(); await server.stop(true); }
    return u.plain;
  };
  const atPrompt = (u: Ui) => (): boolean => !u.tui.busy && u.tui.reader.reading;
  test("retriesShowInPlaceThenTheFailureSaysWhatToDoAndKeepsTheMessage", async () => {
    const past = (u: Ui, { clock }: Bad, n: number) => (): boolean => { if (!u.plain.includes(`retry ${n} of 3 in`) || clock.parked === 0) return false;
      clock.advance(1000); return true; };
    let where = "";
    const sc = await against("502", 2, "1s", (u, b) => ["What is the status?\r", u.shows("retry 2 of 3 in 1s"), "typed meanwhile", past(u, b, 2), past(u, b, 3),
      u.shows("after 3 attempts"), atPrompt(u), "\x15/exit\r"],
      (u, b) => {
        where = b.address;
        expect(u.session.loop.conversation, "the message left the conversation").toEqual([]);
        expect(u.tui.reader.history.lines).toContain("What is the status?");
        expect(b.failed()).toBe(3);
        expect(b.clock.elapsed, "two waits, each ended by the test").toBe(2000);
        expect(logged(u.opened, "model.retry").length).toBe(2);
      });
    expect(sc).toContain(`local at ${where} isn't answering properly (HTTP 502) · retry 2 of 3 in`);
    expect(sc, "no line for each retry on a live terminal").not.toContain("▸ local at");
    expect(sc).toContain(`✗ local at ${where} isn't answering properly (HTTP 502), after 3 attempts. Check the server, or switch with /model NAME.`);
    expect(sc).toContain(KEPT);
    expect(sc).not.toContain("[error");
  });
  test("modelDuringARetryWaitSwitchesAtOnce", async () => {
    const sc = await against("wait", 4, "60s", u => ["hi\r", u.shows("retry 2 of 5 in"), "/model good\r", u.shows("From the good model."), atPrompt(u),
      "/exit\r"], (u, b) => {
      expect(u.session.profile).toBe("good");
      expect(u.session.loop.conversation.length, "one message, one answer").toBe(2);
      expect(b.clock.elapsed, "the 30 s wait ended by the switch alone").toBe(0);
      expect(b.failed(), "no second attempt to the failing server").toBe(1);
    });
    expect(sc).toContain("Switched to good; trying again with it.");
    expect(sc, "the server's 30 s, with no second gone").toContain("retry 2 of 5 in 30s");
  });
  test("aQueuedModelAppliesAfterEsc", async () => {
    const sc = await against("slow", 4, "60s", u => ["hi\r", u.shows("local is thinking"), "/model good\r", u.shows("will apply when this turn ends"), "\x1b",
      u.shows("Now using good."), atPrompt(u), "/exit\r"], u => {
      expect(u.session.profile).toBe("good");
      expect(u.session.loop.conversation).toEqual([]);
    });
    for (const s of ["/model good will apply when this turn ends; Esc stops the turn now.", "Stopped while waiting for local to answer. Now using good.",
      KEPT]) expect(sc).toContain(s);
    expect(sc).not.toContain("[interrupted]");
  });
  test("aBadNameIsSaidAtOnceAndNothingIsQueued", async () => {
    const sc = await against("slow", 4, "60s", u => ["hi\r", u.shows("local is thinking"), "/model nope\r", u.shows('"nope"'), "\x1b", u.shows("Stopped while"),
      atPrompt(u), "/exit\r"],
      u => expect(u.session.profile).toBe("local"));
    for (const s of ["will apply", "Now using"]) expect(sc).not.toContain(s);
  });
});

/** The four levels of /events, and /follow all (spec 176, D-212). */
describe("TuiEventLevelsTest", () => {
  test("eventsTakesTheFourLevels", async () => {
    const u = new Ui({ input: "/events\n/events details\n/events loud\n/events all\n/events none\n/events steps\n/help\n/exit\n" }), sc = await u.run();
    expect(sc.replace(/\s+/g, " ")).toContain("Events: steps (none, steps, details, all). Session log: " + u.session.logPath);
    for (const s of ["Events: details (steps, and each api call, permission decision and process)", "Usage: /events [none|steps|details|all]",
      "Events: all (every event)",
      "Events: none (replies and questions: no code blocks the agent runs, no steps)",
      "/events LEVEL   none (replies and questions), steps, details (also api calls, permissions, processes) or all",
      "/follow all     watch main and every subagent in one stream"]) expect(sc).toContain(s);
  });
  test("tabOffersTheSameChoicesAsTheBrowser", async () => {
    const u = new Ui({ input: "go\n/exit\n" }), of = (o: Opened, cmd: string, ...before: string[]): Promise<string[]> => argChoices(cmd, before,
      { session: o.session, mainHeld: false, blocks: [] });
    await u.run({ replies: [js("api.spawnAgent({task: 'a'})"), "Sub done.", "Main done."] }, {
      before: async o => {
        expect(await of(o, "/events")).toEqual(["none", "steps", "details", "all"]);
        expect(await of(o, "/follow"), "no subagents yet").toEqual(["main", "all"]);
      }, after: async o => {
        expect(await of(o, "/follow")).toEqual(["main", "sub-1", "all"]);
        expect(await of(o, "/follow", "all")).toEqual([]);
      } });
  });
  const EDITS = '{"permissions": {"mode": "accept-edits"}}', WRITE = js("api.writeFile('a.txt', 'x\\n')");
  test("detailsShowsApiCallsAndPermissions", async () => {
    for (const level of ["steps", "details", "all"]) {
      const sc = await new Ui({ input: `/events ${level}\ngo\n/exit\n` }).run({ settings: EDITS, replies: [WRITE, "Wrote it."] }), details = level !== "steps";
      expect(["▸ step 1: ok", "▸ api writeFile", "▸ allowed: ", "· [main] model.request"].map(s => sc.includes(s)), level).toEqual([true, details, details,
        level === "all"]);
    }
  });
  test("noneShowsRepliesOnly", async () => {
    const sc = await new Ui({ input: "/events none\ngo\n/exit\n" }).run({ settings: EDITS, replies: ["Writing.\n" + WRITE, "Wrote it."] });
    for (const s of ["Wrote it.", "+x"]) expect(sc).toContain(s);
    for (const s of ["▸ step 1", "▸ api "]) expect(sc).not.toContain(s);
  });
  test("followAllShowsEveryAgentTagged", async () => {
    const u = live((u, settled) => ["go\r", u.shows("[sub-1] started"), "/follow all\r", u.shows("Following all agents"), lets(u),
      u.shows("▸ [sub-1] done after"), u.shows("Started it."), settled, "\x1b",
      u.shows("Stopped following all agents"), "/follow main\r", wait(100), "/exit\r"]);
    // Main's step waits until the subagent has ended, so that its reply comes last.
    await u.run({ settings: NO_AUTO,
      replies: [js(`api.spawnAgent({task: 'count to two', background: true});\nconst sub = () => JSON.parse(api.agents())[0];\n${runsUntil("sub().steps >= " +
        "1 && sub().status !== 'running'")}\n'ok'`),
      js(runsUntilLetGo() + "\n'slept'"), "Sub says hi.\nAll done.", "Started it."] });
    const sc = u.plain, from = sc.indexOf("Following all agents: main and each subagent, live"),
      watched = sc.slice(from, sc.indexOf("Stopped following all agents"));
    expect(from).toBeGreaterThan(0);
    for (const s of ["▸ [sub-1] step 1: ok", "[sub-1] Sub says hi.", "[sub-1] All done.", "Started it."]) expect(watched).toContain(s);
    expect(watched, "main's lines are untagged").not.toContain("[main]");
    for (const s of ["Esc or /follow main goes back to the main view.",
      "Stopped following all agents; back to the main view (/follow all to watch them again).",
      "Showing the main view (/follow all shows every agent)."]) expect(sc).toContain(s);
    for (const s of ["Started it.Started it.", "can't run during the main agent's turn"]) expect(sc).not.toContain(s);
  });
});

/** The browser answers a held question without the terminal, and only with an answer that it takes (spec 097). */
describe("TerminalPrompterWebTest", () => {
  const op = (api: string, kind: Operation["kind"], summary: string, detail: Fields = {}): Operation => ({ api, kind, summary, detail });
  test("aHeldQuestionTakesTheBrowsersAnswer", async () => {
    const u = new Ui({ input: "" }), p = u.tui.prompter;
    p.enter();
    p.hold = true;
    const write = p.ask(op("writeFile", "write", "a.txt")), command = p.ask(op("saveCommand", "config", "/c-x")), [wr, cmd] = p.waiting();
    expect(p.waiting().map(w => w.asking), "held, not asked in the terminal").toEqual([false, false]);
    expect([wr!.choices, cmd!.choices]).toEqual([["y", "a", "n"], ["y", "n"]]);
    expect(() => p.answer(cmd!.id, "always"), "a command file has no always").toThrow("this question takes y or n");
    expect(() => p.answer(999, "once")).toThrow("question 999 isn't waiting any more");
    p.answer(wr!.id, "always");
    expect((await write).answer).toBe("always");
    p.answer(cmd!.id, "deny");
    expect((await command).answer).toBe("deny");
    expect(() => p.answer(wr!.id, "once")).toThrow("Already answered in the browser: always.");
    expect(p.waiting()).toEqual([]);
    expect(u.screen).toContain("Answered in the browser: writeFile: always");
  });
  test("aQuestionLetGoButNotAskedYetTakesTheBrowsersAnswer", async () => {
    // Another question is asked, so this one is let go and waits.
    const u = new Ui({ input: "", open: true }), p = u.tui.prompter;
    p.enter();
    const first = p.ask(op("git", "git-write", "git commit"));
    await until("the first question", () => u.tui.reader.reading);
    p.hold = true;
    const asked = p.ask(op("writeFile", "write", "b.txt")), letGo = p.answerHeld(), [, second] = p.waiting();
    expect(second?.asking, "it goes to the terminal next").toBe(true);
    p.answer(second!.id, "once");
    expect(p.waiting().length).toBe(1);
    expect(() => p.answer(second!.id, "deny")).toThrow("Already answered");
    u.term.input.type("n\n");
    expect((await first).answer).toBe("deny");
    expect((await asked).answer, "taken without asking in the terminal").toBe("once");
    expect(await letGo).toBe(true);
    expect(u.screen).toContain("Answered in the browser: writeFile: yes");
    expect(u.screen).not.toContain("Allow writeFile");
  });
  test("theReviewersReasonIsStyledAndEscaped", async () => {
    const u = new Ui(), { tui } = u;
    tui.prompter.enter();
    const asked = tui.prompter.ask(op("tool", "build", "maven native",
      { review: { reason: "the action reviewer failed (no answer within 10000 ms)\x1b[31m, so you are asked" } }));
    await until("the question", () => tui.reader.reading);
    u.term.input.type("n\r");
    expect((await asked).answer).toBe("deny");
    expect(u.screen, "dim, as a style").toContain("\x1b[2mReviewer: the action reviewer failed");
    for (const s of ["\\e[2m", "\x1b[31m"]) expect(u.screen).not.toContain(s);
  });
});
describe("SecretsShortLineTest", () => {
  test("theLineNamesTheSecretsAndShowsAtEveryLevel", () => {
    const body = { names: ["GH_TOKEN", "MCP_PIN"], minLength: 4 };
    expect(shortSecrets(body)).toBe("secrets too short to hide in output (under 4 characters): GH_TOKEN, MCP_PIN; use longer ones");
    expect(levelOf("main", "secrets.short", body)).toBe("none");
  });
});
describe("LogBodiesTest", () => {
  test("modelRowAndStartLine", async () => {
    expect(bodiesLine("/h/s.bodies.jsonl")).toBe("▸ model request and response bodies are logged to /h/s.bodies.jsonl");
    const sc = await new Ui({ input: "/model\n/exit\n" }).run({
      settings: '{"models":{"x":{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:1/v1","model":"q","logBodies":true}}}' });
    expect(sc).toContain("  x  openai-compatible  q  bodies logged");
  });
});

describe("Esc and Ctrl-C", () => {
  const spins = ({ home }: { home: string }): void => { file(join(home, ".jharness/commands/spin.js"),
    "// spins\nfunction run(args) { if (args === 'on') while (true) {} return {print: 'ran'}; }\n"); };
  test("end a command of the user's own that doesn't end by itself", async () => {
    for (const [name, key] of [["Esc", "\x1b"], ["Ctrl-C", "\x03"]] as const) {
      let ran = 0;
      const u = live((u, settled) => ["/c-spin on\r", () => ++ran > 40 && u.tui.prompter.watcher !== null, key, settled, "/c-spin\r", u.shows("ran"),
        "/exit\r"]), start = performance.now();
      await u.run({ before: spins });
      expect(performance.now() - start, name).toBeLessThan(8000);
      expect(u.term.held, "nobody holds the terminal any more").toBe(0);
    }
  }, 30_000);
  test("an Esc that came in as a turn ended doesn't stop the one after it", async () => {
    let model!: GatedModel;
    const u = live((u, settled) => ["first\r", () => model?.calls("main") === 1, "second\r", u.shows("▸ queued"),
      // A lone Esc is known as one only after a moment; by then the queued message's turn runs.
      () => { u.term.input.type("\x1b"); model.reply("main", "First done."); return true; }, () => model.calls("main") === 2, wait(300),
        () => { model.reply("main", "Second done."); return true; }, u.shows("Second done."), settled, "/exit\r"]);
    const sc = await u.run({ provider: (bus, origin) => model = new GatedModel(bus, origin) });
    expect(logged(u.opened, "turn.completed").map(e => e["stopReason"])).toEqual(["done", "done"]);
    expect(sc).not.toContain("Stopped while");
  });
  test("the message of a turn that got no answer is kept for the arrow up", async () => {
    let model!: GatedModel;
    const u = live((u, settled) => ["keep me\r", () => model?.calls("main") === 1, "\x1b", u.shows(KEPT), settled, "\x1b[A",
      () => u.tui.reader.buffer.text === "keep me", "\x15/exit\r"]);
    await u.run({ provider: (bus, origin) => model = new GatedModel(bus, origin) }, { after: ({ session }) => expect(session.loop.conversation).toEqual([]) });
  });
});
describe("what is pasted", () => {
  test("in pieces answers no question that comes up in between", async () => {
    const u = live((u, settled) => ["write it\r", running(u), "\x1b[200~one\r", () => u.tui.reader.lastKeys === "\x1b[200~", lets(u),
      () => u.tui.prompter.holding, "y\r", wait(50), "two\x1b[201~",
      u.shows("[y] once"), wait(200),
      () => u.tui.prompter.waiting().length === 1, "n\r", u.shows("Not written."), () => u.tui.reader.buffer.text === "one\ny\ntwo",
      "\x15\x0b\x15\x0b\x15\x0b\x03", settled, "/exit\r"]);
    await u.run({ replies: [js(`${runsUntilLetGo()}\ntry { api.writeFile('a.txt', 'new') } catch (e) { 'denied' }`), "Not written."] });
    expect(existsSync(join(u.opened.root, "a.txt"))).toBe(false);
    expect(prompts(u.opened)).toEqual(["write it"]);
  });
  test("is text: its line ends send nothing, and its escape sequences reach neither the terminal nor the keys", async () => {
    const evil = "rm -rf x\r\ny\r/exit\r\x1b[2J\x1b]0;title\x07\x03\x04",
      u = live((u, settled) => [`\x1b[200~${evil}\x1b[201~`, () => u.tui.reader.buffer.text.includes("title"), wait(100), "\r", u.shows("Got it."), settled,
      "/exit\r"]);
    await u.run({ replies: ["Got it."] });
    const [sent, ...more] = prompts(u.opened);
    expect(more).toEqual([]);
    expect(sent).toStartWith("rm -rf x\ny\n/exit\n");
    const raw = u.term.text.replace("\x1b[H\x1b[2J", "");
    for (const s of ["\x1b[2J", "\x1b]0;", "\x03"]) expect(raw).not.toContain(s);
  });
});

describe("the prompt stays live", () => {
  const holds = async (u: Ui, setup: Setup = {}): Promise<void> => { const { longest, took } = await longestWait(() => u.run(setup));
    expect(longest).toBeLessThan(fair(took)); };
  test("while a long reply is shown", async () => {
    const reply = "```ts\n" + "const x = f(1, 'two'); // three\n".repeat(5000) + "```\n" +
      "Some **bold** text with `code` and more words that go on.\n".repeat(5000) + "The last line.";
    await holds(live((u, settled) => ["go\r", u.shows("The last line."), settled, "/exit\r"]), { replies: [reply] });
  }, 30_000);
  test("while a run of keys comes in at once, as from a terminal that doesn't mark what is pasted", async () => {
    const u = live((u, settled) => [() => u.tui.reader.reading, "y".repeat(60_000), () => u.tui.reader.buffer.text.length === 60_000, "\x03", settled,
      "/exit\r"]), start = performance.now();
    await holds(u);
    expect(performance.now() - start, "each key isn't drawn by itself").toBeLessThan(8000);
  }, 30_000);
  test("while a question shows a long diff", async () => {
    const u = live((u, settled) => ["go\r", ...[u.shows("[y] once"), wait(100)], "n\r", u.shows("Not written."), settled, "/exit\r"]);
    await holds(u, { replies: [js("try { api.writeFile('big.txt', 'a line of text\\n'.repeat(50000)) } catch (e) { 'no' }"), "Not written."] });
  }, 30_000);
});

describe("a terminal that lies", () => {
  const session: Setup = { settings: '{"permissions":{"mode":"ask"}}', replies: ["Some **text**\n\n" + js("api.writeFile('a.txt', 'new\\n')"), "Done."] };
  test("about its size, however small or large, still gets its question asked and answered", async () => {
    for (const [columns, rows] of [[0, 0], [1, 1], [2, 3], [5, 2], [20, 4], [3000, 3000], [-1, -5]] as const) {
      const u = live((u, settled) => ["go\r", () => u.tui.prompter.waiting().some(w => w.asking) && u.tui.reader.reading, "y\r",
        () => existsSync(join(u.opened.root, "a.txt")), settled, "/help\r", settled, "/exit\r"], { columns, rows });
      await u.run(session);
      expect(readFileSync(join(u.opened.root, "a.txt"), "utf8"), `${columns} by ${rows}`).toBe("new\n");
    }
  }, 60_000);
  test("and changes it all the time", async () => {
    let n = 0;
    const u = live((u, settled) => ["go\r", () => u.tui.prompter.waiting().some(w => w.asking) && u.tui.reader.reading, "y\r", u.shows("Done."), settled,
      "/exit\r"]);
    const shake = setInterval(() => { n++; u.term.resize(n * 37 % 150 + 1, n * 13 % 50 + 1); }, 3);
    try { await u.run(session); } finally { clearInterval(shake); }
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8")).toBe("new\n");
  }, 30_000);
  test("about where its cursor is, or answers what wasn't asked, types nothing", async () => {
    const u = live((u, settled) => [() => u.term.text.includes("\x1b[6n"), "\x1b[999;999R\x1b[?62;1;4c\x1b[5;1R\x1b[?2027;2$y", settled, "hello\r",
      u.shows("Hi."), settled, "/exit\r"]);
    await u.run({ replies: ["Hi."] });
    expect(prompts(u.opened)).toEqual(["hello"]);
  });
});
