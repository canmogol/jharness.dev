// The terminal UI whole: turns, questions, subagents and what of the events shows. Its commands are in tuicommands.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { AUTO_PROMPT } from "../../src/agent/session.ts";
import { find } from "../../src/agent/sessionstate.ts";
import { projectSkills } from "../../src/agent/skilllibrary.ts";
import type { Answer } from "../../src/security/permissions.ts";
import { eventLine, streamed } from "../../src/cli/eventprinter.ts";
import { COMMANDS, HELP } from "../../src/cli/helptext.ts";
import { lastReplyLine, nameOf } from "../../src/cli/talking.ts";
import { askTrust } from "../../src/cli/trustquestions.ts";
import { nextMode } from "../../src/cli/tui.ts";
import { wrapColored, wrapHelp, wrapText } from "../../src/cli/wrap.ts";
import { split } from "../../src/cli/words.ts";
import { complete } from "../../src/cli/completion.ts";
import type { Fields } from "../../src/events/json.ts";
import { seed, userFolder } from "../../src/process/tooldefinitions.ts";
import { Styler } from "../../src/cli/styler.ts";
import type { Operation } from "../../src/security/operation.ts";
import { js, logged } from "../agent/opened.ts";
import { letGo, runsUntil, runsUntilLetGo } from "../support/agentwaits.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { Cli } from "./help.ts";
import { event, Fake, lets, live, plain, times, Ui, wait } from "./ui.ts";

afterEach(cleanUp);
const agents = "JSON.parse(api.agents())";
const NO_AUTO = '{"agent": {"autoTurns": 0}}';
const op = (api: string, kind: Operation["kind"], summary: string, detail: Fields = {}): Operation => ({ api, kind, summary, detail });
const asked = async (u: Ui, o: Operation): Promise<Answer> => (await u.tui.prompter.ask(o)).answer;
const prompts = (u: Ui): unknown[] => logged(u.opened, "turn.started").map(e => e["prompt"]);
const NO_TRUST = { tools: [], hooks: [], skills: [], plugins: [], unlisted: [] };

describe("TuiTest", () => {
  test("sessionWithStepsApprovalsModelsAndHistory", async () => {
    // A task; the approval asks once, gets "maybe" (asked again), then "y".
    const tmp = temp(), history = join(tmp, "home/.jharness/history"),
      u = new Ui({ input: "fix a.txt\nmaybe\ny\n/diff\n/undo\n/model\n/help\n/unknown\n/exit\n", history });
    const sc = await u.run({ tmp, before: ({ root }) => file(join(root, "a.txt"), "old"),
      settings: '{"models":{"local":{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:1/v1","model":"q"},' +
      '"claude":{"provider":"anthropic","model":"c"}}}', replies: ["Writing it.\n" + js("api.writeFile('a.txt', 'new')"), "Done: a.txt says new."] });
    for (const s of ["Writing it.", "▸ step 1: running 1 line", "Allow writeFile: write a.txt", "Please answer y, a or n.", "▸ step 1: ok",
      "Done: a.txt says new.", "  local  openai-compatible  q",
      "  claude  anthropic  c", "/model NAME", "Unknown command /unknown", "-old", "+new", "Restored a.txt."]) expect(sc).toContain(s);
    expect(sc).not.toContain("running 1 lines");
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8"), "/undo restored the file").toBe("old");
    expect(statSync(history).mode & 0o777).toBe(0o600);
    expect(readFileSync(history, "utf8"), "history saved").toContain("fix a.txt");
  });
  test("prompterAnswers", async () => {
    const o = op("git", "git-write", "git commit"), u = new Ui({ input: "a\nn\nYES\n" });
    expect(await asked(u, o), "no turn runs, so no one is asked (spec 027)").toBe("unattended");
    u.tui.prompter.enter();
    expect(await asked(u, o)).toBe("always");
    expect(await asked(u, o)).toBe("deny");
    expect(await asked(u, o)).toBe("once");
    expect(await asked(u, o), "end of input denies").toBe("deny");
  });
  test("aQuestionSaysWhatAlwaysCountsFor", async () => {
    const u = new Ui({ input: "a\n" });
    u.tui.prompter.enter();
    expect(await asked(u, op("network", "network", "connect e.test:443", { always: "for every project" }))).toBe("always");
    expect(u.screen).toContain("[a] always for every project  [n] no: ");
    expect(u.screen).not.toContain("for this project");
  });
  test("aCommandChangeShowsTheFile", async () => {
    const u = new Ui({ input: "a\ny\n" });
    u.tui.prompter.enter();
    expect(await asked(u, op("saveCommand", "config", "save /c-review (.jharness/commands/review.md)", { path: ".jharness/commands/review.md",
      text: "Review $ARGUMENTS.\n" }))).toBe("once");
    for (const s of ["Review $ARGUMENTS.", "Allow saveCommand: save /c-review (.jharness/commands/review.md)?", "[y] yes  [n] no: ",
      "Please answer y or n."]) expect(u.screen).toContain(s);
    expect(u.screen).not.toContain("always for this project");
  });
  test("trustQuestion", async () => {
    const u = new Ui({ input: "maybe\ny\nn\n" }), tmp = temp();
    expect(await askTrust(u.tui, tmp, NO_TRUST)).toBe(true);
    expect(await askTrust(u.tui, tmp, NO_TRUST)).toBe(false);
    expect(await askTrust(u.tui, tmp, NO_TRUST), "the end of the input is no answer").toBeNull();
    for (const s of [`Do you trust ${tmp}?`, "loosen JHarness rules", "Please answer y or n."]) expect(u.screen).toContain(s);
  });
  test("ctrlDQuits", async () => {
    expect(await new Ui({ input: "" }).run()).toContain("/help for commands");
  });
  test("ctrlCAtAnEmptyPromptSaysHowToQuit", async () => {
    const reads = (): boolean => u.tui.reader.reading;
    const u: Ui = new Ui({ keys: [reads, wait(50), "\x03", wait(50), reads, "typed\x03", wait(50), reads, "/exit\r"] });
    expect(times(await u.run(), "Ctrl-D or /exit quits"), "once, for the empty prompt only").toBe(1);
  });
  test("ctrlCOnATypedLineEndsItOnceAndMarksIt", async () => {
    const reads = (): boolean => u.tui.reader.reading, u: Ui = new Ui({ keys: [reads, "draft words", wait(50), "\x03", wait(80), reads, "/exit\r"] });
    const sc = await u.run();
    expect(sc, "one Ctrl-C on a typed line clears it, nothing more").not.toContain("Ctrl-D or /exit quits");
    expect(plain(sc), "the dropped line is marked").toContain("> draft words ^C");
  });
  test("stepErrorsAndTheLogPathAreShown", async () => {
    const u = new Ui({ input: "go\n/events\n/events loud\n/exit\n" }), sc = await u.run({ replies: [js("const a = 1;\nnull.x;"), "Sorry."] }),
      log = u.session.logPath;
    for (const s of ["Session log: " + log, "▸ step 1: error", "  line 2: ", "null", "Usage: /events [none|steps|details|all]"]) expect(sc).toContain(s);
    // Command output wraps at words, so a long log path starts a line of its own.
    expect(sc.replace(/\s+/g, " ")).toContain("Events: steps (none, steps, details, all). Session log: " + log);
    expect(sc, "no color on a dumb terminal").not.toContain("\x1b[");
  });
  test("subagentLinesNameTheSubagent", () => {
    const u = new Ui({ input: "" });
    u.event("sub-1", "subagent.started", { task: "Find   the\nbug", customAgent: "reviewer", maxSteps: 30 });
    u.event("sub-1", "loop.code", { step: 1, lines: 2 });
    u.event("sub-1", "subagent.completed", { stopReason: "done", steps: 1, durationMs: 5 });
    expect(u.screen, "a named one goes by its name").toContain("▸ [reviewer] started: Find the bug (/follow sub-1 to watch)");
    // The main view shows only main's own output; a foreground subagent's steps and end show when followed.
    expect(u.screen).not.toContain("step 1: running");
    expect(u.screen).not.toContain("done after");
    u.tui.followOnly("sub-1");
    u.event("sub-1", "loop.code", { step: 2, lines: 2 });
    u.event("sub-1", "subagent.completed", { stopReason: "done", steps: 2, durationMs: 5 });
    expect(u.screen).toContain("▸ [sub-1] step 2: running 2 lines");
    expect(u.screen).toContain("▸ [sub-1] done after 2 steps");
  });
  test("aSubagentsDiffShowsOnlyWhenFollowed", () => {
    const u = new Ui({ input: "" }), changed = (who: string, path: string, line: string): void =>
      u.event(who, "file.changed", { path, diff: `--- ${path}\n+++ ${path}\n@@ -0,0 +1 @@\n+${line}\n` });
    changed("sub-1", "a.txt", "from the subagent");
    changed("main", "b.txt", "from main");
    expect(u.screen).not.toContain("from the subagent");
    expect(u.screen).toContain("+from main");
    u.tui.followOnly("sub-1");
    changed("sub-1", "c.txt", "followed change");
    expect(u.screen).toContain("+followed change");
  });
  test("aSubagentsQuestionsStillShowOnMain", () => {
    const u = new Ui({ input: "" });
    u.event("sub-1", "subagent.started", { task: "Save it", customAgent: "default", maxSteps: 30 });
    u.event("sub-1", "subagent.waiting", { api: "writeFile", summary: "write c.txt (5 bytes)" });
    u.event("sub-1", "subagent.wait_ended", { api: "writeFile", outcome: "timeout" });
    u.event("sub-1", "git.credentials_needed", { notice: "git push to github.com/acme/x needs a token" });
    u.event("sub-1", "loop.result", { step: 1, status: "ok" });
    expect(u.screen).toContain("▸ [sub-1] is waiting for you: write c.txt (5 bytes) (/answer sub-1 to answer)");
    expect(u.screen).toContain("▸ [sub-1] no one answered in time; that question was denied");
    expect(u.screen).toContain("▸ [sub-1] git push to github.com/acme/x needs a token");
    expect(u.screen).not.toContain("step 1: ok");
  });
  test("aMissingGitTokenShowsANotice", () => {
    const u = new Ui({ input: "" });
    u.event("main", "git.credentials_needed", { op: "push", target: "github.com/acme/x", refused: false,
      notice: 'git push to github.com/acme/x needs a token: add "git": {"credentials": ' +
      '{"github.com/acme/x": "GITHUB_TOKEN"}} to ~/.jharness/settings.json, put GITHUB_TOKEN in ~/.jharness/secrets (0600) or the environment, and restart ' +
        'JHarness' });
    const sc = u.screen.replace(/\s+/g, " ");
    expect(sc).toContain("▸ git push to github.com/acme/x needs a token");
    expect(sc).toContain("restart JHarness");
  });
  test("continuedSubagentsSaySo", () => {
    const u = new Ui({ input: "" });
    u.event("sub-1", "subagent.continued", { message: "now count   its\nletters", background: false });
    u.event("sub-2", "subagent.started", { task: "Scan", customAgent: "default", maxSteps: 30, background: true });
    u.event("sub-2", "subagent.continued", { message: "scan again", background: true }, 2);
    expect(u.screen).toContain("▸ [sub-1] continued: now count its letters");
    expect(u.screen).toContain("▸ [sub-2] continued in the background: scan again");
  });
  test("nudgedLine", () => {
    const u = new Ui({ input: "" });
    u.event("main", "loop.nudged", { reason: "code outside a code block" });
    expect(u.screen).toContain("▸ that code didn't run (code outside a code block); asking for it in a js block");
  });
  test("codeWithoutItsOpeningLineAndNoActionShow", async () => {
    const miss = "```\napi.readFile('a.txt')\n```", u = new Ui({ input: "read a.txt\n/exit\n" }), reason = "▸ that code didn't run (a code block with no js label); asking ";
    const sc = await u.run({ replies: ["const t = api.readFile('a.txt');\nt\n```", miss, miss, miss], before: ({ root }) => file(join(root, "a.txt"), "old") });
    for (const s of ["▸ step 1: running 2 lines (the js line before them was missing)", reason + "for it in a js block", reason + "again for it in a js block",
      "[no_action: the last reply's code didn't run: a code block with no js label]"]) expect(sc).toContain(s);
  });
  test("backgroundSubagentsShowOnlyStartAndEnd", () => {
    const u = new Ui({ input: "" });
    u.event("sub-2", "subagent.started", { task: "Scan", customAgent: "default", maxSteps: 30, background: true });
    u.event("sub-2", "loop.code", { step: 1, lines: 2 });
    u.event("sub-2", "subagent.completed", { stopReason: "stopped", steps: 1, durationMs: 5 });
    expect(u.screen).toContain("▸ [sub-2] started in the background: Scan");
    expect(u.screen).not.toContain("running 2 lines");
    // The end of one that the main agent started stays out of the main view, as in the browser's.
    expect(u.screen).not.toContain("stopped after");
  });
  test("aBackgroundLineDoesNotCutTheMainReply", () => {
    const u = new Ui({ input: "" });
    u.tui.stream("Once sub-4 reports, I can");
    u.event("sub-4", "subagent.started", { task: "Scan", customAgent: "default", maxSteps: 30, background: true });
    u.tui.stream(" merge the results.\n");
    expect(u.screen).toContain("▸ [sub-4] started in the background: Scan");
    expect(u.screen, "the reply's line is whole").toContain("Once sub-4 reports, I can merge the results.");
  });
  test("aReplyEndingWithoutANewlineEndsItsLine", () => {
    const u = new Ui({ input: "" });
    u.tui.stream("Checking.\n\n```js\nconst g = 1;\n```");
    expect(u.tui.flushPending()).toBe(true);
    u.tui.stream("The push worked.\n");
    expect(u.screen).toContain("```\nThe push worked.");
  });
  test("noBlankLineAfterAReplyWithoutANewline", async () => {
    const sc = await new Ui({ input: "one\ntwo\n/events none\nthree\n/exit\n" }).run({ replies: ["The answer is here.", "Look:\n\n" + js("1 + 1"), "Two it is.",
      js("2 + 2"), "Four."] });
    for (const s of ["The answer is here.\n\n", "```\n\n▸", "Two it is.\n\n", "Four.\n\n", "```Four."]) expect(sc).not.toContain(s);
    expect(sc).toContain("The answer is here.\n");
    expect(sc).toContain("Four.");
  });
  test("aLiveTerminalStartsOnAClearedScreen", async () => {
    const sc = await live([]).run({ root: join(temp(), "clearws") }), clear = "\x1b[H\x1b[2J", [before, after] = [sc.slice(0, sc.indexOf(clear)),
      sc.slice(sc.indexOf(clear) + clear.length)];
    expect(sc, "the screen was cleared").toContain(clear);
    expect(before, "before the banner").not.toContain("JHarness in ");
    const banner = after.indexOf("JHarness in ");
    // The status line takes the last row of the empty screen first, so that the scroll which makes room for it can't take the banner's top line.
    expect(after.slice(0, banner), "the status line's row was reserved first").toContain("\x1b[1;49r");
    expect(plain(after.slice(0, banner)).trim().replace(/^.*· clearws/, ""), "no line before the banner").not.toContain("\n");
    expect(after.indexOf("Session log: "), "the session log is the second").toBeLessThan(after.indexOf("\n", after.indexOf("\n", banner) + 1));
    expect(await new Ui({ input: "/exit\n" }).run(), "a dumb terminal keeps its screen").not.toContain("\x1b[2J");
  });
  test("followShowsABackgroundSubagentLive", async () => {
    // Main waits until the subagent's first step runs, so that it takes its reply before main's next.
    const u = new Ui({ input: "go\n/follow sub-9\n/follow\n/follow sub-1\n/agents\n/exit\n" }), sc = await u.run({ settings: NO_AUTO, replies: [
      js(`api.spawnAgent({task: 'count to two', background: true});\n${runsUntil(agents + "[0].steps >= 1")}\n'ok'`), js(runsUntilLetGo() + "\n'slept'"),
      "Started it.", "Sub says hi.\nAll done."] }, { also: async () => {
      await until("/follow sub-1", u.shows("Following sub-1"));
      letGo(u.opened.root);
    } });
    expect(sc).toContain("No subagent sub-9 in this session. Running: sub-1.");
    const at = sc.indexOf("Following sub-1 (count to two, 1 step so far)."), watched = sc.slice(at);
    expect(at).toBeGreaterThan(0);
    for (const s of ["▸ [sub-1] step 1: ok", "Sub says hi.\nAll done.", "▸ [sub-1] done after 1 step", "sub-1 has ended; /agents sub-1 shows its events.",
      "sub-1 isn't running; /agents sub-1 shows its events."]) expect(watched).toContain(s);
    expect(watched).not.toContain("after 1 steps");
    expect(sc.slice(0, at), "not shown before /follow").not.toContain("Sub says hi.");
  });
  test("followWatchesAForegroundSubagent", async () => {
    const u: Ui = new Ui({ keys: ["go\r", () => u.screen.includes("[sub-1] started"), "/follow sub-1\r", () => u.shows("Following sub-1")(), () => lets(u)(),
      () => settled(), "/exit\r"] }), settled = u.settled();
    await u.run({ settings: '{"permissions": {"mode": "accept-edits"}}', replies: [js("api.spawnAgent({task: 'write a'})"), js(runsUntilLetGo() + "\n'slept'"),
      js("api.writeFile('a.txt', 'from sub\\n')"), "Wrote a.txt.", "Sub-1 wrote it."] });
    const sc = u.plain, at = sc.indexOf("Following sub-1 (write a"), before = sc.slice(0, at), watched = sc.slice(at);
    expect(at).toBeGreaterThan(0);
    expect(before).toContain("▸ [sub-1] started: write a (/follow sub-1 to watch)");
    expect(before).not.toContain("[sub-1] step");
    for (const s of ["▸ [sub-1] step 2: running", "+from sub", "sub-1 has ended; /agents sub-1 shows its events."]) expect(watched).toContain(s);
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8")).toBe("from sub\n");
  });
  test("switchTalksToASubagent", async () => {
    const u = new Ui({ input: "go\n/switch sub-9\n/switch sub-1\nblue\ny\n/agents\n/switch main\n/exit\n" }),
      sc = await u.run({ settings: NO_AUTO, interactive: true, replies: [
      js(`api.spawnAgent({task: 'pick a color', background: true});\n${runsUntil(agents + "[0].status !== 'running'")}\n'started'`), "Which color?",
      "It asks which color.",
      js("api.writeFile('c.txt', 'blue')"), "Saved blue."] });
    for (const s of ["No subagent sub-9 in this session. Subagents: sub-1.",
      "Talking to sub-1 (pick a color). Your messages go to it and its questions come to you", "sub-1> blue",
      "Allow writeFile: write c.txt", "▸ [sub-1] step 1: ok", "Saved blue.",
      "Back to the main agent; sub-1 keeps its conversation (/switch sub-1 to go on)."]) expect(sc).toContain(s);
    expect(readFileSync(join(u.opened.root, "c.txt"), "utf8")).toBe("blue");
  });
  const SAVES = { settings: NO_AUTO, interactive: true,
    replies: [js(`api.spawnAgent({task: 'save c', background: true});\n${runsUntil(agents + "[0].status === 'waiting'")}\n${agents}[0].status`),
    js("api.writeFile('c.txt', 'saved')"), "Started it.", "Saved c.txt."] };
  test("aHeldQuestionIsAnsweredThroughSwitch", async () => {
    const u = new Ui({ input: "go\n/agents\n/switch sub-1\ny\n/switch main\n/exit\n" }), sc = await u.run(SAVES);
    for (const s of ["▸ [sub-1] is waiting for you: write c.txt (5 bytes) (/answer sub-1 to answer)", "sub-1 is running; you can type when its turn ends.",
      "Allow writeFile: write c.txt (5 bytes)?", "Saved c.txt."]) expect(sc).toContain(s);
    expect(sc, "/agents shows it waiting").toMatch(/sub-1 +waiting /);
    expect(readFileSync(join(u.opened.root, "c.txt"), "utf8")).toBe("saved");
  });
  test("answerAsksAHeldQuestionInPlace", async () => {
    const u = new Ui({ input: "go\n/answer sub-9\n/answer\ny\n/agents\n/answer\n/exit\n" });
    const sc = await u.run(SAVES, { after: ({ root }) => until("the subagent's write of c.txt", () => existsSync(join(root, "c.txt"))) });
    for (const s of ["▸ [sub-1] is waiting for you: write c.txt (5 bytes) (/answer sub-1 to answer)", "sub-9 isn't waiting for an answer. Waiting: sub-1.",
      "sub-1 asks:\n",
      "Allow writeFile: write c.txt (5 bytes)?", "Back to the main chat.", "No question is waiting for an answer."]) expect(sc).toContain(s);
    expect(sc, "the prompt stays the main one").not.toContain("sub-1> ");
    expect(readFileSync(join(u.opened.root, "c.txt"), "utf8")).toBe("saved");
  });
  test("aFinishedSubagentStartsAMainTurn", async () => {
    const u = new Ui({ input: "go\n" }),
      sc = await u.run({ replies: [js(`api.spawnAgent({task: 'count TODOs', background: true});\n${runsUntil(agents + "[0].status !== 'running'")}\n'started'`),
      "Found 3 TODOs.", "Started it.", "sub-1 found 3 TODOs."] });
    const notice = sc.indexOf("▸ sub-1 (done) finished; the main agent goes on with its reply (Esc stops it)");
    expect(notice).toBeGreaterThan(sc.indexOf("Started it."));
    expect(sc.indexOf("sub-1 found 3 TODOs.")).toBeGreaterThan(notice);
    const last = u.opened.asked(u.opened.replay.requests.length - 1);
    expect(last).toContain("sub-1 (done after 0 steps): Found 3 TODOs.");
    expect(last).toEndWith(AUTO_PROMPT);
  });
  test("aFinishWakesAnIdlePrompt", async () => {
    // The prompt waits for the user until the subagent wakes it.
    const w = new Ui({ input: "", open: true });
    const sc = await w.run({ replies: [
      js(`api.spawnAgent({task: 'slow job', background: true});\n${runsUntil(`${agents}[0].steps >= 1 || ${agents}[0].status !== 'running'`)}\n'started'`),
      js(runsUntilLetGo() + "\n'slept'"), "Started it.", "The slow job is done.", "It finished."] }, { also: async () => {
      w.term.input.type("go\n");
      const idle = w.settled();
      await until("the prompt after the first turn", () => w.screen.includes("Started it.") && idle());
      letGo(w.opened.root);
      await until('"It finished." on the screen', () => w.screen.includes("It finished."));
      w.term.input.type("/exit\n");
    } });
    expect(sc.indexOf("▸ sub-1 (done, 1 step) finished; the main agent goes on with its reply")).toBeGreaterThan(sc.indexOf("Started it."));
    expect(sc).not.toContain("[interrupted]");
  });
  test("automaticTurnsStopAtTheLimit", async () => {
    const spawn = js(`api.spawnAgent({task: 'job', background: true});\n${runsUntil(`!${agents}.some(a => a.status === 'running')`)}\n'started'`),
      u = new Ui({ input: "go\nthanks\n" });
    const sc = await u.run({ settings: '{"agent": {"autoTurns": 1}}', replies: [spawn, "first job done", "Started one.", spawn, "second job done",
      "Started another.", "Both are done."] });
    expect(times(sc, "the main agent goes on with"), "one automatic turn").toBe(1);
    expect(sc).toContain("▸ the main agent went on by itself 1 time in a row (agent.autoTurns); the next replies wait for your message");
    expect(sc).toContain("Both are done.");
    expect(times(sc, "▸ sub-2 (done) finished; the main agent reads its reply with your message"), "the next one with the message").toBe(1);
    const last = u.opened.asked(u.opened.replay.requests.length - 1);
    expect(last).toContain("sub-2 (done after 0 steps): second job done");
    expect(last, "it came with the message").toEndWith("thanks");
  });
  test("thePromptStartsAtTheBottom", async () => {
    // The cursor is on row 5 of 50, so it moves down 43 rows to row 48, for the thin line, with the input on row 49; keys around the answer reach the prompt.
    const u = new Ui({ keys: [() => u.term.text.includes("\x1b[6n"), "he\x1b[5;1Rllo\r"] }), sc = await u.run({ replies: ["Hi."] });
    expect(/^\n*/.exec(sc.slice(sc.indexOf("\x1b[6n") + 4))![0].length, "moved to row 48").toBe(43);
    expect(prompts(u)).toEqual(["hello"]);
  });
  test("aTerminalThatDoesntAnswerIsntWaitedFor", async () => {
    const start = performance.now();
    let took = 0;
    const u: Ui = new Ui({ keys: [() => u.plain.includes("\n> ") && (took ||= performance.now() - start) > 0, "/exit\r"] });
    await u.run();
    expect(took, "the prompt came without an answer").toBeLessThan(3000);
    expect(u.term.text, "no move without an answer").not.toContain("\r\n\r\n\r\n");
  });
  test("missingShippedToolsAreNamedOnce", async () => {
    const tmp = temp(), home = dir(tmp, "home");
    seed(home);
    rmSync(join(userFolder(home), "go.json"));
    for (const first of [true, false]) {
      const u = new Ui({ input: "/exit\n" }), sc = await u.run({ tmp, home });
      expect(sc.includes("This JHarness ships a tool you don't have in ~/.jharness/tools/: go. Add it with: jharness tools reset go")).toBe(first);
      if (first) expect(logged(u.opened, "tools.updates")).toMatchObject([{ missing: ["go"] }]);
    }
  });
  test("aFolderDeleteAsksAndIsShown", async () => {
    const u = new Ui({ input: "clean\ny\n/exit\n" }),
      sc = await u.run({ before: ({ root }) => file(join(root, "build/out.txt")), settings: '{"permissions": {"mode": "accept-edits"}}',
      replies: [js("api.deleteFolder('build')"), "Cleaned."] });
    expect(sc).toContain("Allow deleteFolder: delete folder build/ and its 1 file (1 bytes): build/out.txt?");
    expect(sc).toContain("▸ deleted folder build/ (1 file)");
    expect(existsSync(join(u.opened.root, "build"))).toBe(false);
  });
  test("planModeAndTodos", async () => {
    const u = new Ui({ input: "/todos\n/mode plan\nplan the change\ny\n/todos\n/plan\n/exit\n" });
    const sc = await u.run({ replies: [
      js("api.todos([{text: 'read the code', status: 'done'}, {text: 'write the plan', status: 'in_progress'}, 'carry it out']);\n" +
      "JSON.parse(api.proposePlan('1. **Edit** a.txt\\n2. Run the tests')).approved"), "Approved, carrying it out."] }, { after: ({ session }) =>
      expect(session.mode, "the approved plan turned plan mode off").not.toBe("plan") });
    for (const s of ["No todo list yet.", "▸ plan mode on", "\n> plan the change", "Unknown command /plan", "▸ todos (1/3 done)", "✓ read the code",
      "▸ write the plan", "☐ carry it out", "▸ Plan:",
      "1. **Edit** a.txt", "2. Run the tests", "Leave plan mode and carry out this plan? [y] yes  [n] no, keep planning: y",
      "▸ plan mode off: the plan was approved",
      "Approved, carrying it out."]) expect(sc).toContain(s);
    expect(sc).not.toContain("[plan]");
  });
  test("aServedPortShowsItsUrl", () => {
    const u = new Ui({ input: "" });
    u.event("main", "process.started", { executable: "mvn", process: "p1", background: true, serves: 8080, args: ["spring-boot:run"] });
    expect(u.screen).toContain("▸ started p1 in the background: mvn spring-boot:run · open http://localhost:8080");
  });
  test("pluginStepsAreQuiet", () => {
    const u = new Ui({ input: "" }), at = (type: string, body: Fields): void => u.event("plugin-p", type, body);
    at("api.call", { api: "readFile", summary: "secret-step", kind: "read", status: "ok" });
    at("plugins.ran", { plugin: "p" });
    at("plugins.failed", { plugin: "p", entry: "onEvents", reason: "error", error: "boom" });
    at("plugins.toggled", { plugin: "p", on: false, by: "host", reason: "3 runs failed" });
    at("plugins.limited", { plugin: "p", limit: "apiCallsPerRun" });
    expect(u.screen).not.toContain("secret-step");
    for (const s of ["▸ plugin p failed (onEvents): boom", "▸ plugin p is off: 3 runs failed",
      "▸ plugin p reached plugins.apiCallsPerRun"]) expect(u.screen).toContain(s);
  });
  test("modelRetriesShowAsSteps", () => {
    const u = new Ui({ input: "" }), who = { provider: "anthropic", model: "m", profile: "sonnet", server: "api.anthropic.com", attempts: 5 };
    u.event("main", "model.retry", { ...who, attempt: 2, waitMs: 6500, reason: "HTTP 429", fromServer: true });
    u.event("main", "model.retry", { ...who, attempt: 3, waitMs: 1200, reason: "HTTP 503" });
    expect(u.screen).toContain("▸ sonnet at api.anthropic.com is rate limiting requests (HTTP 429); trying again in 7 s, as it asks (attempt 2 of 5) · Esc " +
      "stops, /model NAME switches");
    expect(u.screen).toContain("▸ sonnet at api.anthropic.com isn't answering properly (HTTP 503); trying again in 2 s (attempt 3 of 5)\n");
    expect(u.screen).not.toContain("from anthropic");
  });
  test("eventLevels", async () => {
    const u = new Ui({ input: "one\n/events none\ntwo\n/exit\n" });
    const sc = await u.run({ settings: '{"ui":{"events":"all"}}', replies: [js("const shown = 1;"), "first done",
      "Running it.\n\n" + js("const hidden = 2;\nthrow new Error('hidden boom');") + "\n",
      "second done\n\n```json\n{\"kept\": true}\n```"] });
    expect(u.tui.styler.blocks.length, "hidden blocks are still kept for /copy").toBe(3);
    const at = sc.indexOf("Events: none"), all = sc.slice(0, at), none = sc.slice(at);
    for (const s of ['· [main] turn.started {"prompt":"one"', "· [main] loop.result {", "▸ step 1: ok", "const shown = 1;"]) expect(all).toContain(s);
    for (const s of ["model.delta", "model.thinking_delta"]) expect(all).not.toContain(s);
    // None hides the code that the agent runs, and only that.
    for (const s of ["second done", "Running it.", '"kept": true']) expect(none).toContain(s);
    for (const s of ["▸ step", "· ", "const hidden", "hidden boom", "```js\n", "code 2 · js", "Running it.\n\n\n"]) expect(none).not.toContain(s);
  });
  test("agentNamesAndLastReplyLines", () => {
    expect(nameOf("tester")).toBe("tester");
    expect(nameOf("default"), "the model's own subagents have no name").toBeNull();
    expect(nameOf(null)).toBeNull();
    expect(nameOf("sub-3"), "a name that is another subagent's").toBeNull();
    expect(nameOf("evil\x1b[2J\nname\u202e"), "controls and bidi gone").toBe("evil[2Jname");
    expect(nameOf("a-very-long-agent-name-for-tests")).toBe("a-very-long-agent-n…");
    expect(lastReplyLine("Done.\n\nTell me what to run.\n```\n", "done", 80)).toBe("Its last reply ended with: Tell me what to run.");
    expect(lastReplyLine("  \n", "max_steps", 80)).toBe("Its last turn ended: max steps.");
    expect(lastReplyLine(null, "done", 80)).toBe("Its last turn ended: done.");
    const cut = lastReplyLine("x".repeat(300) + " the end\x1b[0m", "done", 80);
    expect(cut.length).toBe(79);
    expect(cut).toStartWith("Its last reply ended with: …");
    expect(cut).toEndWith("the end [0m");
  });
  test("eventLinesNameTheAgent", () => {
    const codes = new Styler(true, false).codes, done = event("sub-1", "model.completed", { provider: "p", model: "m", stopReason: "stop", text: "hi",
      thinkingChars: 9, thinking: "The user " });
    const body = '{"provider":"p","model":"m","stopReason":"stop","text":"hi","thinkingChars":9}';
    expect(eventLine(done)).toBe("· [sub-1] model.completed " + body);
    expect(done.body, "the event itself keeps the text").toHaveProperty("thinking");
    // Colored, each part escaped; a failure's type red.
    expect(eventLine(done, codes)).toBe(`\x1b[2m·\x1b[0m \x1b[36m[sub-1]\x1b[0m model.completed \x1b[2m${body}\x1b[0m`);
    const denied = eventLine(event("main", "api.call", { api: "writeFile", status: "denied", summary: "x\x1b[2J" }), codes);
    expect(denied).toContain("\x1b[31mapi.call\x1b[0m");
    expect(denied, "the body is escaped").not.toContain("\x1b[2J");
    expect(streamed("model.thinking_delta")).toBe(true);
    expect(streamed("model.delta")).toBe(true);
    expect(streamed("model.completed")).toBe(false);
  });
  test("altEnterAndCtrlJAddLines", async () => {
    const u = live(["first\x1b\rsecond\nthird\r"]), sc = await u.run({ replies: ["Got **three** lines."] });
    expect(prompts(u)).toEqual(["first\nsecond\nthird"]);
    expect(sc, "colored reply").toContain("\x1b[1mthree\x1b[0m");
  });
  test("shiftEnterAddsLinesAndTheKeyModeIsOnOnlyWhileThePromptReads", async () => {
    // Shift+Enter as modifyOtherKeys and as CSI u, Ctrl+Enter, then Enter.
    const u = live(["a\x1b[27;2;13~b\x1b[13;2uc\x1b[27;5;13~d\r"]), sc = await u.run({ replies: ["Four lines."] }), ON = "\x1b[>4;1m", OFF = "\x1b[>4m";
    expect(prompts(u)).toEqual(["a\nb\nc\nd"]);
    expect(sc.indexOf(OFF)).toBeGreaterThan(sc.indexOf(ON));
    expect(sc.indexOf("Four lines."), "off before the turn runs").toBeGreaterThan(sc.indexOf(OFF));
    expect(times(sc, ON), "every on has an off").toBe(times(sc, OFF));
  });
  test("dumbTerminalsGetNoKeyMode", async () => {
    expect(await new Ui({ input: "/exit\n" }).run()).not.toContain("\x1b[>4");
  });
  test("debugShowsEventsAndThinking", async () => {
    const u = new Ui({ input: "one\n/exit\n" });
    u.tui.debug();
    const sc = await u.run({ replies: [{ thinking: "an idea\n", reply: "Answer." }] });
    expect(sc).toContain("an idea");
    expect(sc).toContain("· [main] turn.started");
  });
  test("statusLineOnRealTerminalsOnly", async () => {
    const root = join(temp(), "shopws"), replies = ["Hi."], say = ["hello\r"], sc = await live(say).run({ root, replies });
    expect(sc, "the default line after a turn").toContain("ask · turn 1 · shopws");
    expect(sc, "the scroll region was reset").toMatch(/\x1b\[r|\x1b\[1;50r/);
    expect(await new Ui({ input: "hello\n/exit\n" }).run({ root, replies }), "never on a dumb terminal").not.toContain("· shopws");
    expect(await live(say).run({ root, replies, settings: '{"ui":{"statusLine":false}}' })).not.toContain("· shopws");
    const scripted = await live(say).run({ root, replies,
      before: ({ home }) => file(join(home, ".jharness/statusline.js"), "function status(s) { return 'custom turn ' + s.turn + ' in ' + s.workspace; }") });
    expect(scripted, "the script's line").toContain("custom turn 0 in shopws");
  });
  test("aBrokenStatusScriptFallsBack", async () => {
    const u = live(["hello\r"]), sc = await u.run({ root: join(temp(), "brokenws"), replies: ["Hi."],
      before: ({ home }) => file(join(home, ".jharness/statusline.js"), "function status(s) { return {not: 'a string'}; }") });
    expect(sc).toContain("ask · turn 1 · brokenws");
    expect(times(sc, "Status line script failed (type)"), "one notice").toBe(1);
    expect(logged(u.opened, "statusline.failed")).toMatchObject([{ reason: "type" }]);
  });
  test("resumeShowsWhereItLeftOff", async () => {
    const tmp = temp(), first = new Ui({ input: "plan the shop\n" });
    await first.run({ tmp, replies: ["Planned the shop."] });
    const saved = await find(join(tmp, "home"), join(tmp, "ws"), null),
      sc = await new Ui({ input: "/rewind 0\n/exit\n" }).run({ tmp, resume: { state: saved, fork: false } });
    expect(sc).toContain(`Resumed ${saved.session}: 1 turn, 2 messages; it began with "plan the shop".`);
    expect(sc).toContain("Last reply: Planned the shop.");
    expect(sc).toContain("before the session was resumed");
  });
  // Such as after Ctrl-J and Ctrl-A: with a length of -1 what Tab found went behind the line end.
  test("where there is no word, Tab puts its own at the cursor", () => {
    for (const [line, cursor] of [["\n", 0], ["\n\n", 1], ["a  ", 2]] as const) expect(split(line, cursor), JSON.stringify([line, cursor])).toMatchObject({ rawCursor: 0, rawLength: 0 });
  });
  test("skills", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    file(join(home, ".jharness/skills/review/SKILL.md"), "---\nname: review\ndescription: review the uncommitted changes\n---\nLook for bugs.\n");
    file(join(root, ".jharness/skills/deploy/SKILL.md"), "---\ndescription: d\n---\nb\n");
    const u = new Ui({ input: "y\n/s-review src only\n/extensions skills\n/extensions skills review\n/help\n/s-nope\n/exit\n" });
    expect(await askTrust(u.tui, root, { ...NO_TRUST, skills: await projectSkills(home, root) })).toBe(true);
    const sc = await u.run({ tmp, replies: ["Reviewed."] }, { before: async ({ session }) => {
      const tab = await complete(split("/s-", 3), { session, mainHeld: false, blocks: [] });
      expect(tab.find(c => c.value === "/s-review")?.description, "Tab offers it").toBe("review the uncommitted changes");
    } });
    for (const s of ["project's skills, instructions it may follow (.jharness/skills/): deploy", '/s-review → Use the skill "review"',
      "Skills · the agent reads one with api.skill", "Look for bugs.",
      "Your skills (/s-NAME [ARGS] asks the agent to use one):", "Unknown command /s-nope"]) expect(sc).toContain(s);
    expect(u.opened.replay.requests[0]!.messages[0]!.content).toBe('Use the skill "review": call api.skill("review") and follow it.\n\nsrc only');
    expect(sc).toMatch(/\| \/s-review +\| review the uncommitted changes +\| ~\/.jharness\/skills\/review\/ +\|/);
    expect(sc).toMatch(/\/s-review +review the uncommitted changes/);
  });
  test("thinkingShownDimOrHidden", async () => {
    const sc = await new Ui({ input: "one\n/thinking\ntwo\n/exit\n" }).run({ settings: '{"ui":{"thinking":"show"}}',
      replies: [{ thinking: "first idea\n", reply: "Answer one." },
      { thinking: "second idea\n", reply: "Answer two." }] });
    expect(sc.indexOf("first idea")).toBeGreaterThan(0);
    expect(sc.indexOf("first idea")).toBeLessThan(sc.indexOf("Answer one."));
    expect(sc).toContain("Thinking: hidden");
    expect(sc).not.toContain("second idea");
    expect(sc).toContain("Answer two.");
  });
  test("networkQuestion", async () => {
    const u = new Ui({ input: "a\n" });
    u.tui.prompter.enter();
    expect(await asked(u, op("network", "network", "connect api.example.com:443", { host: "api.example.com", port: 443 }))).toBe("always");
    expect(u.screen).toContain("Allow network: connect api.example.com:443?");
  });
  test("helpWrapsAtWordBoundaries", () => {
    for (const cols of [30, 50, 60, 100]) {
      const wrapped = wrapHelp(HELP, cols), lines = wrapped.split("\n");
      for (const l of lines) expect(l.length).toBeLessThan(cols);
      expect(wrapped.trim().split(/\s+/), "the same words in the same order").toEqual(HELP.trim().split(/\s+/));
      expect(lines.filter(l => l !== "" && !l.startsWith(" ") && !l.endsWith(":")), "continuations are indented").toEqual([]);
    }
    expect(wrapHelp(HELP, 100)).toContain(
      "/answer [NAME]  answer a held question (main, or a background subagent's) and stay in the main\n                  chat");
    expect(wrapHelp(HELP, 0), "a dumb terminal gets it as it is").toBe(HELP);
    expect(wrapHelp(HELP, 400)).toBe(HELP);
  });
  test("wrapTextKeepsWordsWhole", () => {
    const text = "Trusting it lets its .jharness/settings.json loosen JHarness rules (permission mode, sandbox limits, mounts, models).";
    for (const cols of [30, 50, 60, 100]) {
      const wrapped = wrapText(text, cols);
      for (const l of wrapped.split("\n")) expect(l.length).toBeLessThan(cols);
      expect(wrapped.split(/[ \n]/)).toEqual(text.split(" "));
    }
    expect(wrapText("  line 3: a b c d", 14), "a continuation keeps the indent").toBe("  line 3: a b\n  c d");
    const path = "/home/someone/x".repeat(80) + "/s.jsonl";
    expect(wrapText("Session log: " + path, 60), "a path stays whole").toBe("Session log:\n" + path);
    expect(wrapText(text, 0)).toBe(text);
  });
  test("theTrustQuestionWrapsForTheWindow", async () => {
    const u = new Ui({ columns: 100, rows: 30 });
    const said = askTrust(u.tui, temp(), NO_TRUST);
    await until("the question", () => u.tui.reader.reading);
    u.term.input.type("n\r");
    expect(await said).toBe(false);
    // One column is kept free, so that no line reaches the last one.
    expect(u.screen).toContain("loosen JHarness rules (permission mode, sandbox\nlimits, mounts, models).");
  });
  test("aStartUpErrorWrapsForTheWindow", async () => {
    const c = new Cli(), t = new Fake(false, { columns: 100, rows: 30 });
    const ended = c.bare(["--home", c.home, "--cwd", c.ws], { terminal: t });
    await until("the question", () => t.text.includes("don't trust: "));
    t.input.type("n\r");
    expect(await ended).toBe(2);
    expect(c.err).toContain("jharness: no model selected");
    for (const l of c.err.split("\n")) expect(l.length).toBeLessThan(100);
    expect(c.err.replace(/\s+/g, " "), "cut between words").toContain("profiles are defined in");
  });
  test("startUpNoticesWrapAtWords", async () => {
    for (const columns of [80, 120]) {
      const u = new Ui({ keys: ["/exit\r"], columns, rows: 40 });
      await u.run({ before: ({ home }) => file(join(home, ".jharness/tools/broken.json"), '{"executable": "broken", "surprise": true}') });
      const lines = u.plain.split("\n"), at = lines.findIndex(l => l.startsWith("This JHarness ships tools"));
      expect(lines[at]!.length).toBeLessThan(columns);
      expect(lines.slice(at, at + 3).join(" ")).toContain("Add one with: jharness tools reset NAME");
      const broken = lines.filter(l => l.startsWith("Tool broken is unavailable"));
      expect(broken.length).toBeGreaterThan(0);
      for (const l of broken) expect(l.length).toBeLessThan(columns);
    }
  });
  test("aNoticeFromTheSessionsOpeningShows", async () => {
    const notice = "The OS sandbox can't bind paths by descriptor here", u = new Ui({ keys: ["/exit\r"] });
    const sc = await u.run({ provider: bus => { bus.publish({ agent: "main", turn: 0 }, "session.log_notice", { notice }); return undefined as never; } });
    expect(times(sc, notice), "shown once").toBe(1);
  });
  test("aNoticeFromTheScreensStartIsNotWiped", async () => {
    const notice = "The rules file changed while the screen started";
    const u = new Ui({ keys: ["/exit\r"], dictation: (_t, s) => { s.publish("session.log_notice", { notice }); return null; } }), sc = await u.run();
    expect(times(sc, notice), "shown once").toBe(1);
    expect(sc.indexOf(notice), "after the screen was cleared").toBeGreaterThan(sc.lastIndexOf("\x1b[2J"));
  });
  test("aStyledLineWrapsWithItsColors", () => {
    const w = wrapColored("\x1b[31mone two three four five six seven\x1b[0m", 15);
    expect(plain(w)).toBe("one two three\nfour five six\nseven");
    expect(w.split("\n")[1], "each piece keeps its color").toContain("\x1b[");
    expect(wrapColored("  short", 15)).toBe("  short");
    expect(wrapColored("  aaaa bbbb cccc", 12), "the indent stays").toBe("  aaaa bbbb\n  cccc");
    const link = "\x1b]8;;http://x\x1b\\a very long link text over the width\x1b]8;;\x1b\\";
    expect(wrapColored(link, 10), "other escapes are left alone").toBe(link);
  });
  test("commandsComeFromTheHelp", () => {
    expect([...COMMANDS.keys()]).toEqual(["/agents", "/answer", "/checks", "/clear", "/close", "/compact", "/context", "/copy", "/diff", "/diffs", "/events", "/exit",
      "/extensions", "/follow", "/help",
      "/hook-from-rule", "/lsp", "/mode", "/model", "/mount", "/network", "/plugins", "/processes", "/reviewer", "/rewind", "/stop", "/switch", "/theme",
      "/thinking", "/todos", "/undo", "/unmount",
      "/usage", "/view"]);
    expect([...COMMANDS.keys()].sort()).toEqual([...COMMANDS.keys()]);
    expect(HELP.indexOf("Keys:")).toBeGreaterThan(HELP.indexOf("/view"));
    expect(HELP.indexOf("@PATH")).toBeGreaterThan(HELP.indexOf("Keys:"));
    expect(COMMANDS.get("/model")).toBe("list model profiles");
    expect(COMMANDS.get("/exit")).toBe("quit (also /quit, /q, or Ctrl-D)");
    expect(nextMode("accept-edits")).toBe("plan");
  });
});
