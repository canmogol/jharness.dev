// The pieces of the screen by themselves: the waiting line, the status line and its script, plugin rows, /reviewer's summary, tables, progress, mount choices.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folders } from "../../src/cli/mountchoices.ts";
import { PluginRows } from "../../src/cli/pluginrows.ts";
import { Progress } from "../../src/cli/progress.ts";
import { ReviewerStatus } from "../../src/cli/reviewerstatus.ts";
import { StatusLine } from "../../src/cli/statusline.ts";
import { StatusScript } from "../../src/cli/statusscript.ts";
import { BRANCH_MAX, cutBranch, elapsed, kilo, StatusState } from "../../src/cli/statusstate.ts";
import { table } from "../../src/cli/table.ts";
import { escape } from "../../src/cli/terminalsafe.ts";
import { historyFile } from "../../src/cli/tui.ts";
import { WaitingLine } from "../../src/cli/waitingline.ts";
import { parse as parseSettings } from "../../src/config/settings.ts";
import { STATUS_ITEMS } from "../../src/config/uisettings.ts";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { main } from "../../src/events/bus.ts";
import { words } from "../../src/events/pieces.ts";
import { logged, open, TEST_ENGINE } from "../agent/opened.ts";
import { cleanUp, dir, file, mode, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { Cli } from "./help.ts";
import { event, Fake, Ui, wait } from "./ui.ts";

afterEach(cleanUp);

describe("WaitingLineTest", () => {
  const line = (thinking = false): { l: WaitingLine; on: (type: string, b?: Fields, agent?: string) => boolean; pass: (ms: number) => void;
    at: (width: number, who?: string | null) => string | null } => {
    let now = 1_000_000;
    const l = new WaitingLine(thinking);
    l.clock = () => now;
    return { l, on: (type, b = {}, agent = "main") => l.onEvent(event(agent, type, b)), pass: ms => { now += ms; },
      at: (width, who = "sonnet") => l.render(who, 0, true, width) };
  };
  test("theExampleFromTheRequest", () => {
    const { l, on, pass, at } = line();
    on("turn.started");
    expect(at(80), "nothing before the request goes out").toBeNull();
    expect(on("model.request")).toBe(true);
    pass(14_000);
    expect(l.render("sonnet", 2, true, 80)).toBe("⠹ sonnet is thinking · 14s · Esc stops");
  });
  test("textOnScreenEndsTheWait", () => {
    const { on, at } = line();
    on("model.request");
    expect(on("model.delta")).toBe(true);
    expect(at(80)).toBeNull();
    expect(on("model.delta"), "no change, no redraw").toBe(false);
  });
  // Between turns no other event follows: the line would go on under the prompt for a request that is over.
  test("a compaction's end is the wait's end, however it ended", () => {
    for (const end of ["context.compact_failed", "context.compacted"]) {
      const { on, at } = line();
      on("model.request");
      on("model.retry", { attempt: 2, attempts: 5, waitMs: 2000 });
      expect(on(end)).toBe(true);
      expect(at(80), end).toBeNull();
      on("model.request");
      expect(at(80), "the next is a first attempt").toContain("is thinking");
    }
  });
  test("hiddenThinkingKeepsItShownThinkingEndsIt", () => {
    const hidden = line(), shown = line(true);
    hidden.on("model.request");
    expect(hidden.on("model.thinking_delta")).toBe(false);
    expect(hidden.l.active, "thinking is still waiting, to the user").toBe(true);
    shown.on("model.request");
    expect(shown.on("model.thinking_delta")).toBe(true);
    expect(shown.l.active, "the thinking text is on screen").toBe(false);
  });
  test("codeAndBuildToolsThenBackToCode", () => {
    const { l, on, pass, at } = line();
    on("sandbox.run_started");
    pass(2000);
    on("process.started", { executable: "/usr/bin/mvn" });
    pass(65_000);
    expect(at(80)).toBe("⠋ sonnet is running mvn · 1m 05s · Esc stops");
    on("process.completed", { executable: "/usr/bin/mvn" });
    expect(at(80), "the code run's own time").toBe("⠋ sonnet is running code · 1m 07s · Esc stops");
    expect(on("sandbox.run_completed")).toBe(true);
    expect(l.active).toBe(false);
  });
  test("aProcessOutsideACodeRunChangesNothing", () => {
    const { l, on } = line();
    expect(on("process.started", { executable: "git" })).toBe(false);
    expect(l.active).toBe(false);
  });
  test("aBackgroundProcessChangesNothing", () => {
    const { on, at } = line();
    on("sandbox.run_started");
    expect(on("process.started", { executable: "npm", background: true })).toBe(false);
    expect(at(80)).toBe("⠋ sonnet is running code · 0s · Esc stops");
  });
  test("aQuestionForTheUserHidesItUntilAnswered", () => {
    const { l, on } = line();
    on("sandbox.run_started");
    expect(on("question.waiting")).toBe(true);
    expect(l.active, "the user is the one waited for").toBe(false);
    expect(on("question.wait_ended")).toBe(true);
    expect(l.active).toBe(true);
  });
  test("aQuestionAskedInTheTerminalHidesItUntilAnswered", () => {
    const { l, on, pass, at } = line();
    on("sandbox.run_started");
    on("question.waiting");
    expect(on("question.wait_ended", { outcome: "asked" }), "the terminal asks it next").toBe(false);
    expect(l.active).toBe(false);
    l.asking(true);
    pass(9000);
    expect(at(80)).toBeNull();
    l.asking(false);
    expect(at(80), "counting again from the answer").toBe("⠋ sonnet is running code · 0s · Esc stops");
  });
  test("aQuestionAskedAtOnceHidesIt", () => {
    const { l, on, at } = line();
    on("sandbox.run_started");
    l.asking(true);
    expect(at(80)).toBeNull();
    on("process.started", { executable: "git" });
    expect(at(80), "nothing shows while the question waits").toBeNull();
    l.asking(false);
    expect(l.active).toBe(true);
  });
  test("theTurnEndingHidesIt", () => {
    const { l, on } = line();
    on("model.request");
    expect(on("turn.completed")).toBe(true);
    expect(l.active).toBe(false);
    on("model.request");
    expect(on("loop.result")).toBe(true);
  });
  test("anUnreachableServerKeepsItsAddressAndTheHint", () => {
    const { on, at } = line();
    on("model.request");
    on("model.retry", { profile: "local", server: "127.0.0.1:9", reason: "unreachable: Connection refused", attempt: 4, attempts: 5, waitMs: 1000 });
    expect(at(100)).toBe("⠋ local at 127.0.0.1:9 (connection refused) · retry 4 of 5 in 1s · Esc stops · /model switches");
    expect(at(80)).toBe("⠋ local at 127.0.0.1:9 (connection refused) · retry 4 of 5 in 1s · Esc stops");
    expect(at(140)).toBe("⠋ local at 127.0.0.1:9 can't be reached; is the server running? (connection refused) · retry 4 of 5 in 1s · Esc stops · /model " +
      "switches");
  });
  test("aRetryIsOneLineInPlace", () => {
    const { l, on, pass, at } = line(), q = "qwen3.5-9b-mlx", retry = { profile: q, server: "localhost:1234", reason: "HTTP 502", attempt: 3, attempts: 5,
      waitMs: 4000 };
    on("model.request");
    expect(on("model.retry", retry)).toBe(true);
    expect(at(140)).toBe(`⠋ ${q} at localhost:1234 isn't answering properly (HTTP 502) · retry 3 of 5 in 4s · Esc stops · /model switches`);
    pass(1500);
    const left = "retry 3 of 5 in 3s · Esc stops";
    expect(at(110), "it counts down; narrower, without the hint").toBe(`⠋ ${q} at localhost:1234 isn't answering properly (HTTP 502) · ${left}`);
    expect(at(100)).toBe(`⠋ ${q} at localhost:1234 (HTTP 502) · ${left} · /model switches`);
    expect(at(80)).toBe(`⠋ ${q} at localhost:1234 (HTTP 502) · ${left}`);
    expect(at(65)).toBe(`⠋ ${q} (HTTP 502) · ${left}`);
    expect(at(50), "no room for the name").toBe(`⠋ HTTP 502 · ${left}`);
    expect(on("model.retry", { ...retry, attempt: 4 }), "the next retry changes it").toBe(true);
    on("model.request", { profile: q, attempt: 4 });
    pass(2000);
    expect(at(80)).toBe(`⠋ trying ${q} again (attempt 4 of 5) · 2s · Esc stops`);
    on("model.request", { profile: "opus", attempt: 1 });
    expect(at(80, "opus"), "a switched model starts over").toBe("⠋ opus is thinking · 0s · Esc stops");
    expect(l.follows("main")).toBe(true);
    expect(l.follows("sub-1")).toBe(false);
  });
  test("aNarrowRetryKeepsTheCountAndEsc", () => {
    const { l, on, at } = line(), retry = { profile: "flaky", server: "127.0.0.1:33531", reason: "HTTP 502", attempt: 2, attempts: 5, waitMs: 3000 };
    on("model.request");
    on("model.retry", retry);
    expect(at(52, "flaky")).toBe("⠋ flaky (HTTP 502) · retry 2 of 5 in 3s · Esc stops");
    expect(at(50, "flaky")).toBe("⠋ flaky (HTTP 502) · retry 2/5 in 3s · Esc stops");
    expect(at(46, "flaky")).toBe("⠋ HTTP 502 · retry 2 of 5 in 3s · Esc stops");
    expect(at(40, "flaky")).toBe("⠋ retry 2 of 5 in 3s · Esc stops");
    expect(l.render("flaky", 0, false, 40)).toBe("| retry 2 of 5 in 3s - Esc stops");
    const cut = at(20, "flaky")!;
    expect(cut.length).toBe(19);
    expect(cut).toMatch(/^⠋ retry 2 of 5.*…$/);
    on("model.retry", { ...retry, reason: "unreachable: Connection refused" });
    expect(at(50, "flaky"), "a cause that doesn't fit is left out, not cut").toBe("⠋ retry 2 of 5 in 3s · Esc stops");
  });
  test("otherAgentsDontCountUntilFollowed", () => {
    const { l, on } = line();
    expect(on("model.request", {}, "sub-1")).toBe(false);
    l.follow("sub-1");
    expect(on("model.request", {}, "sub-1")).toBe(true);
    l.follow("main");
    expect(l.active, "switching back starts clean").toBe(false);
  });
  test("asciiNarrowAndNameless", () => {
    const { l, on, at } = line();
    on("model.request");
    expect(l.render("sonnet", 0, false, 80)).toBe("| sonnet is thinking - 0s - Esc stops");
    expect(l.render("sonnet", 1, false, 80), "the next frame").toBe("/ sonnet is thinking - 0s - Esc stops");
    expect(at(20)).toMatch(/^.{18}…$/);
    expect(at(80, null)).toContain(" the model is thinking");
  });
});

describe("StatusLineTest", () => {
  const started = { task: "t", customAgent: "default", model: "m", maxSteps: 5, background: true };
  const ev = (agent: string, type: string, b: Fields = {}, turn = 1): Event => event(agent, type, b, turn);
  const shop = (o: Partial<StatusState> = {}): StatusState => Object.assign(new StatusState(), { workspace: "shop", clock: () => 100_000, ...o });
  test("valuesComeFromEvents", () => {
    const s = shop({ profile: "claude", model: "claude-opus-5-5", contextWindow: 200_000 });
    expect(s.line(STATUS_ITEMS)).toBe("claude (claude-opus-5-5) · ~0% of 200K · main · ask · shop");
    s.agent = "sub-2";
    expect(s.line(STATUS_ITEMS), "the agent the prompt talks to").toContain(" · sub-2 · ask");
    s.agent = "main";
    expect(s.apply(ev("main", "turn.started", { prompt: "go" }, 3))).toBe(true);
    expect(s.apply(ev("main", "model.completed", { inputTokens: 80_000, outputTokens: 2000, cacheReadTokens: 76_500 }, 3))).toBe(true);
    for (const a of ["sub-1", "sub-2"]) expect(s.apply(ev(a, "subagent.started", started))).toBe(true);
    expect(s.apply(ev("sub-2", "subagent.waiting", { summary: "q", api: "ask" }))).toBe(true);
    expect(s.apply(ev("sub-3", "subagent.started", { ...started, background: false })), "a foreground subagent isn't listed").toBe(false);
    expect(s.apply(ev("main", "model.delta", { text: "x" }, 3)), "streamed chunks never refresh").toBe(false);
    expect(s.apply(ev("sub-1", "model.completed", { inputTokens: 5 })), "a subagent's count isn't the main context").toBe(false);
    expect(s.line(STATUS_ITEMS)).toBe("claude (claude-opus-5-5) · 41% of 200K · main · ask · 1 running, 1 held · cache 77K read · turn 3 · working 0s · shop");
    expect(s.line(["turn", "context"])).toBe("turn 3 · working 0s · 41% of 200K");
    s.plan = true;
    expect(s.line(["mode"])).toBe("plan");
    expect(s.apply(ev("sub-1", "subagent.completed", { stopReason: "done", steps: 1, durationMs: 5 }))).toBe(true);
    expect(s.snapshot(STATUS_ITEMS)).toMatchObject({ context: { percent: 41 }, agents: { running: 0, held: 1 }, cache: { readTokens: 76_500 }, turn: 3,
      busy: true, line: expect.stringContaining("1 held") });
    // A held question of the main agent counts as held; the turn's end clears "working".
    expect(s.apply(ev("main", "question.waiting", { api: "writeFile", summary: "write a.txt" }, 3))).toBe(true);
    expect(s.snapshot(STATUS_ITEMS)).toMatchObject({ agents: { held: 2 } });
    expect(s.apply(ev("main", "question.wait_ended", { api: "writeFile", outcome: "asked" }, 3))).toBe(true);
    expect(s.apply(ev("main", "turn.completed", { stopReason: "done", steps: 1 }, 3))).toBe(true);
    expect(s.line(["turn"])).toBe("turn 3");
    expect([1500, 32_768, 1_000_000].map(kilo)).toEqual(["1.5K", "33K", "1M"]);
  });
  test("aModelSwitchShowsTheNewWindow", () => {
    const s = shop({ profile: "qwen", model: "qwen3.5-9b", contextWindow: 144_000, contextTokens: 16_000 });
    expect(s.line(STATUS_ITEMS)).toBe("qwen (qwen3.5-9b) · ~11% of 144K · main · ask · shop");
    expect(s.apply(ev("main", "session.model_changed", { profile: "sonnet", provider: "anthropic", model: "claude-sonnet-5-5", contextWindow: 200_000 },
      3))).toBe(true);
    expect(s.line(STATUS_ITEMS)).toBe("sonnet (claude-sonnet-5-5) · ~8% of 200K · main · ask · shop");
    expect(s.apply(ev("main", "session.model_changed", { profile: "old", provider: "p", model: "m" }, 4))).toBe(true);
    expect(s.line(STATUS_ITEMS), "an event without a window keeps the last one").toContain("of 200K");
  });
  test("aContinuedSubagentRunsAgain", () => {
    const s = shop();
    s.apply(ev("sub-1", "subagent.started", started));
    s.apply(ev("sub-1", "subagent.completed", { stopReason: "done", steps: 1, durationMs: 5 }));
    expect(s.line(["agents"])).toBe("");
    expect(s.apply(ev("sub-1", "subagent.continued", { message: "again", background: true }, 2))).toBe(true);
    expect(s.line(["agents"])).toBe("1 running");
    expect(s.apply(ev("sub-2", "subagent.continued", { message: "x", background: false }, 2))).toBe(false);
  });
  test("waitingAndWorkingCountSeconds", () => {
    let now = 50_000;
    const s = shop({ clock: () => now }), turn = ["turn"], on = (type: string, b: Fields = {}, agent = "main"): boolean => s.apply(ev(agent, type, b, 7));
    expect(s.line(turn), "nothing before the first turn").toBe("");
    expect(on("model.request"), "no turn runs").toBe(false);
    expect(on("turn.started")).toBe(true);
    expect(s.line(turn)).toBe("turn 7 · working 0s");
    now += 2000;
    expect(on("model.request")).toBe(true);
    now += 4500;
    expect(s.line(turn)).toBe("turn 7 · waiting for the model 4s");
    expect(s.snapshot(turn)).toMatchObject({ waiting: true, busySeconds: 6 });
    expect(on("model.delta", { text: "x" }, "sub-1"), "a subagent's chunk doesn't end the main wait").toBe(false);
    expect(on("model.thinking_delta", { text: "hm" }), "the first chunk ends the wait").toBe(true);
    expect(on("model.delta", { text: "x" }), "later chunks never refresh").toBe(false);
    expect(s.line(turn)).toBe("turn 7 · working 6s");
    on("model.request");
    now += 60_000;
    expect(on("model.completed")).toBe(true);
    expect(s.line(turn), "a reply with no chunks ends the wait too").toBe("turn 7 · working 1m 06s");
    on("turn.completed");
    expect(s.line(turn)).toBe("turn 7");
    expect(s.snapshot(turn)).toMatchObject({ waiting: false, busySeconds: 0 });
    expect([elapsed(59), elapsed(3700)]).toEqual(["59s", "1h 01m"]);
  });
  test("theLastPaintShowsTheLatestValues", async () => {
    await using o = await open();
    const painted: string[] = [], line = new StatusLine(o.session, ["turn"], script("function status(s) { return s.line; }"),
      l => { painted.push(l); }, () => {});
    for (let i = 1; i <= 12; i++) {
      const first = line.refreshNow();
      line.onEvent(ev("main", "turn.started", { prompt: "p" }, i));
      await Promise.all([first, line.refreshNow()]);
      expect(painted.at(-1), "round " + i).toStartWith(`turn ${i} · working`);
    }
    line.close();
  });
  const settings = parseSettings("{}", "t");
  const at = (js: string): string => { const home = dir(temp(), "home"); chmodSync(dir(home, ".jharness"), 0o700);
    chmodSync(file(join(home, ".jharness/statusline.js"), js), 0o600); return home; };
  const load = (home: string): StatusScript | null => StatusScript.load(home, settings.sandbox, TEST_ENGINE);
  const script = (js: string): StatusScript => load(at(js))!;
  const once = async (js: string, snapshot: Fields = {}): Promise<Awaited<ReturnType<StatusScript["run"]>>> => { const s = script(js);
    try { return await s.run(snapshot); } finally { s.close(); } };
  test("theScriptGetsTheSnapshotAndNoApi", async () => {
    const o = await once("function status(s) { return s.model + ' ' + s.context.percent + '% ' + typeof api + '\\u001b[31m'; }",
      { model: "q", context: { percent: 12 } });
    expect(o, "escaped for the terminal").toEqual({ line: "q 12% undefined\\e[31m" });
  });
  test("scriptFailuresAreReported", async () => {
    expect(await once("function status(s) { throw new Error('boom'); }")).toMatchObject({ reason: "error", error: expect.stringContaining("boom") });
    expect(await once("function status(s) { return 42; }")).toMatchObject({ reason: "type" });
    expect(await once("const x = 1;")).toMatchObject({ error: expect.stringContaining("no status(s) function") });
    expect(await once("function status(s) { return api.readFile('a'); }"), "no api").toMatchObject({ reason: "error" });
    const hog = await once("function status(s) { const a = []; while (true) { a.push('x'.repeat(40) + a.length); } }");
    expect(["limit", "timeout", "error"]).toContain("reason" in hog ? hog.reason : "");
    const home = at("function status() { return 'x'; }");
    chmodSync(join(home, ".jharness/statusline.js"), 0o666);
    expect(() => load(home)).toThrow("others can write it");
    expect(load(temp()), "no file, no script").toBeNull();
  }, 30_000);
  test("aScriptAnotherUserOwnsOrInAnOpenFolderIsRefused", () => {
    // Whose a file may be is `userfiles`' own check, which test/config tries with another user.
    const home = at("function status() { return 'x'; }"), f = join(home, ".jharness/statusline.js");
    chmodSync(f, 0o664);
    const s = load(home);
    expect(s, "group write is allowed").not.toBeNull();
    s!.close();
    chmodSync(join(home, ".jharness"), 0o777);
    expect(() => load(home)).toThrow("others can write it or its folder; run chmod o-w on them");
  });
  test("aSlowScriptIsTurnedOff", async () => {
    const s = script("function status(s) { if (!s.slow) return 'warm'; const t = Date.now(); while (Date.now() - t < 5000) {} return 'late'; }");
    expect(await s.run({})).toEqual({ line: "warm" });
    expect(await s.run({ slow: true })).toMatchObject({ reason: "timeout" });
    expect(s.off).toBe(true);
    s.close();
  });
  test("refreshesAreThrottledAndFailuresFallBack", async () => {
    const painted: string[] = [], notices: string[] = [], o = await open({ root: join(temp(), "shop") });
    const line = new StatusLine(o.session, STATUS_ITEMS, script("function status(s) { throw new Error('bad line'); }"), l => { painted.push(l); },
      n => { notices.push(n); });
    o.bus.subscribe(e => line.onEvent(e));
    for (let i = 1; i <= 50; i++) o.bus.publish(main(i), "turn.started", { prompt: "p" + i });
    await until("turn 50 painted", () => painted.at(-1)?.includes("turn 50") ?? false);
    line.close();
    await o.close();
    expect(painted.length, "50 events, few refreshes").toBeLessThan(6);
    expect(painted.at(-1), "the default line in its place").toContain("shop");
    expect(notices.length, "one notice per distinct failure").toBe(1);
    expect(notices[0]).toContain("bad line");
    expect(logged(o, "statusline.failed").length).toBe(1);
    expect(logged(o, "statusline.ready")).toMatchObject([{ from: "script" }]);
    expect(logged(o).filter(e => e["agent"] === "statusline"), "the script's own events stay off the log").toEqual([]);
  });
  test("theExampleScriptRuns", async () => {
    const s = script(readFileSync(join(import.meta.dir, "../../examples/statusline.js"), "utf8"));
    const snapshot = { model: "claude-opus-5-5", plan: true, busy: false, turn: 3, costUsd: 0.4213, branch: "main", detached: false,
      context: { percent: 41, estimated: false }, agents: { running: 1, held: 1 } };
    const line = "claude-opus-5-5 | 41% | PLAN | 1 running, 1 waiting for you | $0.42 | turn 3";
    expect(await s.run(snapshot)).toEqual({ line: line + " | on main" });
    expect(await s.run({ ...snapshot, branch: null }), "outside git").toEqual({ line });
    s.close();
  });
  test("theWaitingRow", () => {
    const s = shop();
    expect(s.waitingRow(80)).toBeNull();
    s.agent = "sub-9";
    s.apply(ev("sub-2", "subagent.started", started));
    s.apply(ev("sub-2", "subagent.waiting", { api: "writeFile", summary: "write a.txt (5 bytes)" }));
    s.apply(ev("main", "question.waiting", { api: "git", summary: "git commit" }));
    expect(s.waitingRow(120)).toBe("? 2 waiting: sub-2 (write a.txt (5 bytes)) · main (git commit)  /answer NAME");
    s.agent = "sub-2";
    expect(s.waitingRow(120), "not the agent the prompt talks to").toBe("? 1 waiting: main (git commit)  /answer main");
    s.agent = "main";
    expect(s.waitingRow(120), "main's own are asked at once").toBe("? 1 waiting: sub-2 (write a.txt (5 bytes))  /answer sub-2");
    s.agent = "sub-9";
    expect(s.waitingRow(40)!.length).toBeLessThan(40);
    expect(s.waitingRow(40)).toStartWith("? 2 waiting: ");
    s.apply(ev("sub-2", "subagent.wait_ended", { outcome: "asked" }));
    expect(s.waitingRow(120)).toBe("? 1 waiting: main (git commit)  /answer main");
    s.apply(ev("main", "question.wait_ended", { api: "git", outcome: "asked" }));
    expect(s.waitingRow(120), "none waits").toBeNull();
    s.apply(ev("sub-3", "subagent.waiting", { api: "git", summary: "push" }));
    s.apply(ev("sub-3", "subagent.completed", { stopReason: "stopped" }));
    expect(s.waitingRow(120), "a finished subagent asks nothing").toBeNull();
    for (let i = 1; i <= 6; i++) s.apply(ev("sub-" + i, "subagent.waiting", { api: "writeFile", summary: `write file${i}.txt` }));
    expect(s.waitingRow(80)).toMatch(/^\? 6 waiting: sub-1 \(write file1\.txt\) · (?:.* · )?\+\d more {2}\/answer NAME$/);
    expect(s.waitingRow(80)!.length).toBeLessThan(80);
  });
  test("theWorkspaceShowsTheBranch", () => {
    const s = shop({ workspace: "menu.stream" }), ws = ["workspace"];
    expect(s.line(ws), "outside git, as before").toBe("menu.stream");
    s.branch = "master";
    expect(s.line(ws)).toBe("menu.stream (master)");
    expect(s.line(["mode"])).toBe("ask");
    expect(s.apply(ev("main", "git.branch", { branch: "3714d5d", detached: true, before: "master" }))).toBe(true);
    expect(s.line(ws)).toBe("menu.stream (3714d5d)");
    expect(s.snapshot(ws)).toMatchObject({ branch: "3714d5d", detached: true });
    s.apply(ev("main", "git.branch", { branch: null, detached: false, before: "3714d5d" }));
    expect(s.line(ws), "the repository went away").toBe("menu.stream");
    expect(s.snapshot(ws)).toMatchObject({ branch: null, detached: false });
    s.branch = "x".repeat(300);
    expect(s.line(ws), "a long name is cut").toBe(`menu.stream (${"x".repeat(BRANCH_MAX - 1)}…)`);
    expect(cutBranch("x".repeat(BRANCH_MAX - 2) + "\u{1f600}tail"), "never half of a surrogate pair").toBe("x".repeat(BRANCH_MAX - 2) + "…");
  });
  test("aHostileBranchNameIsEscaped", async () => {
    const root = dir(temp(), "evil"), shown = "x\\e]0;pwned\\x07\\e[2J\\x9b31m\\u202eabc";
    file(join(root, ".git/HEAD"), "ref: refs/heads/x\x1b]0;pwned\x07\x1b[2J\x9b31m\u202eabc\n");
    await using o = await open({ root });
    const line = new StatusLine(o.session, ["workspace"], null, () => {}, () => {});
    expect(await line.render()).toBe(`evil (${shown})`);
    line.close();
    // The script gets the name as written; its result is made safe the same way.
    const scripted = new StatusLine(o.session, ["workspace"], script("function status(s) { return s.workspace + ' on ' + s.branch; }"), () => {}, () => {});
    expect(await scripted.render()).toBe("evil on " + shown);
    scripted.close();
  });
});

describe("TuiPluginRowsTest", () => {
  const display = (plugin: string, line: string): Event => event("plugin-" + plugin, "plugins.display", { plugin, line });
  const toggled = (b: Fields): Event => event("plugin-p", "plugins.toggled", { plugin: "p", ...b });
  test("rowsInNameOrderAtMostThreeThenMore", () => {
    const r = new PluginRows(3);
    expect(r.render(40, 80)).toEqual([]);
    for (const n of ["delta", "alpha", "charlie", "bravo"]) expect(r.onEvent(display(n, n + " line"))).toBe(true);
    expect(r.onEvent(display("alpha", "alpha line")), "the same line changes nothing").toBe(false);
    expect(r.render(40, 80).map(x => x.name)).toEqual(["alpha", "bravo", ""]);
    expect(r.render(40, 80)[2]!.text).toBe("+2 more · /plugins");
    expect(r.render(12, 80).map(x => x.text), "under 16 rows: one").toEqual(["+4 more · /plugins"]);
    expect(r.render(9, 80), "under 10 rows: none").toEqual([]);
    expect(new PluginRows(0).render(40, 80), "ui.pluginRows 0").toEqual([]);
  });
  test("cutToTheWidthOneLineAndHiddenWhileAsking", () => {
    const r = new PluginRows(3);
    r.onEvent(display("p", "a\nb x".repeat(200)));
    const { text } = r.render(40, 40)[0]!;
    expect(text.length).toBeLessThan(36);
    expect(text).toMatch(/^a b .*…$/);
    r.asking(true);
    expect(r.render(40, 80)).toEqual([]);
    r.asking(false);
    expect(r.render(40, 80).length).toBe(1);
    r.onEvent(display("p", ""));
    expect(r.render(40, 80), "an empty line removes the row").toEqual([]);
  });
  test("failuresAndTurnOffsShow", () => {
    const r = new PluginRows(3);
    r.onEvent(event("plugin-p", "plugins.failed", { plugin: "p", error: "boom" }));
    expect(r.render(40, 80)).toMatchObject([{ text: "failed: boom", tone: "error" }]);
    r.onEvent(toggled({ on: false, by: "host", reason: "3 runs failed" }));
    expect(r.render(40, 80)).toMatchObject([{ text: "off: 3 runs failed" }]);
    r.onEvent(toggled({ on: true, by: "terminal" }));
    expect(r.render(40, 80)).toEqual([]);
  });
  test("anUnloadedPluginLosesItsRow", () => {
    const r = new PluginRows(3);
    r.onEvent(display("p", "here"));
    expect(r.onEvent(event("plugin-p", "plugins.unloaded", { plugin: "p", reason: "removed", by: "terminal" }))).toBe(true);
    expect(r.render(40, 80)).toEqual([]);
    expect(r.onEvent(event("plugin-q", "plugins.unloaded", { plugin: "q" }))).toBe(false);
  });
  test("controlCharactersInARowAreEscaped", () => {
    const r = new PluginRows(3);
    r.onEvent(display("p", "ok \x1b[2Jcleared"));
    expect(escape(r.render(40, 80)[0]!.text)).not.toContain("\x1b");
  });
  test("aRowAddedUnderOneAlreadyDrawnLeavesNoBlankRow", async () => {
    let seen: string[] = [];
    const shows = (text: string) => (): boolean => u.vt.lines.some(l => l.includes(text)),
      said = (name: string) => (): boolean => { u.tui.printer.onEvent(display(name, name + " ready")); return true; };
    const u: Ui = new Ui({ columns: 80, rows: 24, keys: [() => u.tui.reader.reading, () => { u.tui.screen.plugins = new PluginRows(3); return true; },
      said("alpha"), shows("alpha · alpha ready"),
      said("bravo"), shows("bravo · bravo ready"), wait(300), () => { seen = u.vt.lines; return true; }, "/exit\r"] });
    await u.run();
    const b = seen.indexOf("bravo · bravo ready");
    expect(seen[b - 1], "alpha's row stays drawn right above bravo's").toBe("alpha · alpha ready");
    expect(b, "at the bottom, above the status line").toBe(22);
  });
  test("linesShownBeforeTheRowsExistAreDrawn", () => {
    const r = new PluginRows(3);
    r.onEvent(display("bravo", "bravo now"));
    r.seed([["alpha", "alpha ready"], ["bravo", "bravo old"], ["charlie", ""]]);
    expect(r.render(40, 80).map(x => x.text)).toEqual(["alpha ready", "bravo now"]);
  });
});

describe("ReviewerStatusTest", () => {
  class Log {
    readonly events: Fields[] = [];
    add(type: string, b: Fields = {}): void { this.events.push({ type, agent: "main", ...b }); }
    ready(model: string, url: string | null, more: Fields = {}): this {
      this.add("reviewer.ready", { model, url, askBelow: 0.6, denyBelow: 0.02, timeoutMs: 10_000, onError: "ask", checks: true,
        askBelowByKind: { build: 0.15, write: 0.15 }, ...more });
      return this;
    }
    loaded(loadMs: number, rssMb: number): void { this.add("reviewer.helper.started", { model: "laya-q8_0", loadMs, rssMb }); }
    verdict(outcome: string, durationMs: number, inputChars: number): void { this.add("review.verdict", { api: "editFile", kind: "write", confidence: 0.5,
      outcome, durationMs, inputChars }); }
    failed(error: string, durationMs: number, inputChars: number, waitedMs = 0, outcome = "ask"): void {
      this.add("review.failed", { api: "editFile", kind: "write", error, outcome, durationMs, inputChars, ...waitedMs > 0 && { waitedMs } });
    }
    get status(): ReviewerStatus { return this.events.reduce<ReviewerStatus>((s, e) => s.after(e), new ReviewerStatus()); }
    get lines(): string[] { return this.status.lines().map(words); }
  }
  const LATE = "no answer within 10000 ms";
  test("switched off for the session, and on again (spec 257)", () => {
    const l = new Log().ready("jev-latest", "https://api.example.com/v1/systemone"), before = l.lines, off = "  Scores off for this session; /reviewer on turns them on again";
    l.add("reviewer.toggled", { on: false, by: "user", checks: true });
    expect(l.lines).toEqual([before[0]!, off, ...before.slice(1)]);
    l.add("reviewer.toggled", { on: true, by: "user", checks: true });
    expect(l.lines).toEqual(before);
    l.add("reviewer.toggled", { on: false, by: "user", checks: true });
    l.ready("jev-latest", "https://api.example.com/v1/systemone");
    expect(l.lines, "a resumed session starts it anew").toEqual(before);
  });
  test("offWithoutAReadyEvent", () => { expect(new Log().lines).toEqual(["The action reviewer is off."]); });
  test("aServerWithCountsAndTimes", () => {
    const l = new Log().ready("jev-latest", "https://api.example.com/v1/systemone");
    l.verdict("keep", 400, 1200);
    l.verdict("keep", 600, 1500);
    l.verdict("ask", 800, 2100);
    l.verdict("deny", 2500, 9800);
    l.add("review.check", { api: "git", check: "push" });
    l.add("review.skipped", { api: "editFile", reason: "a saved rule" });
    expect(l.lines).toEqual(["Action reviewer: jev-latest at https://api.example.com/v1/systemone",
      "  asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on",
      "  timeoutMs 10000 · onError ask", "Reviews: 4 (2 allowed, 1 asked, 1 refused) · 0 failed · 1 rule check · 1 skipped",
      "  Time: median 700 ms, slowest 2.5 s (9,800 characters)",
      "Details: jharness log last --type review. --type reviewer."]);
  });
  test("timeoutsThatDominateGetAHint", () => {
    const l = new Log().ready("local", null);
    l.loaded(2140, 610);
    l.verdict("keep", 1200, 1500);
    l.failed(LATE, 10_000, 4000);
    l.failed(LATE, 10_002, 9800, 3100);
    l.verdict("keep", 900, 1100);
    expect(l.lines[0]).toBe("Action reviewer: Laya on this machine, ready (loaded in 2.1 s, 610 MB)");
    expect(l.lines.slice(3, 8)).toEqual(["  Input: 200 characters of request per review until the model is calibrated",
      "Reviews: 4 (2 allowed, 0 asked, 0 refused) · 2 failed and asked you",
      "  Time: median 1.1 s, slowest 1.2 s (1,500 characters) · 2 timed out at 10 s · waited up to 3.1 s for the model to load or an earlier review",
      "  Last failure: editFile: " + LATE,
      "2 of 4 reviews timed out (10 s); the slowest that finished took 1.2 s with 1,500 characters; one waited 3.1 s before the model saw it. A larger " +
        "reviewer.timeoutMs (at most 60000) " +
      "gives each more time; a timeout restarts the model, so it doesn't delay the next review."]);
  });
  test("failuresSayWhatOnErrorDid", () => {
    const l = new Log().ready("jev-latest", "u");
    l.failed("HTTP 500", 30, 1000, 0, "deny");
    expect(l.lines[3]).toBe("Reviews: 1 (0 allowed, 0 asked, 0 refused) · 1 failed and was refused");
    l.failed("HTTP 500", 30, 1000);
    expect(l.lines[3]).toBe("Reviews: 2 (0 allowed, 0 asked, 0 refused) · 2 failed (1 asked you, 1 refused)");
  });
  test("onlyTimeoutsHaveNoSlowest", () => {
    const l = new Log().ready("local", null);
    l.loaded(2000, 500);
    for (let i = 0; i < 2; i++) l.failed(LATE, 10_000, 900);
    expect(l.lines[5]).toBe("  Time: 2 timed out at 10 s");
    expect(l.lines[7]).toStartWith("2 of 2 reviews timed out (10 s); none finished. A larger reviewer.timeoutMs (at most 60000)");
  });
  test("showsTheCalibratedInput", () => {
    const l = new Log().ready("local", null), calibrated = (b: Fields): void => l.add("reviewer.helper.calibrated", { targetMs: 3000, ...b });
    l.loaded(2000, 500);
    calibrated({ inputBudgetChars: 524, reached: true, shortMs: 1200, longMs: 2400, calibrationMs: 3700 });
    expect(l.lines[3]).toBe("  Input: up to 524 characters of request per review, for about 3 s here (a short review takes 1.2 s)");
    calibrated({ inputBudgetChars: 200, reached: false, shortMs: 2600, longMs: 6400, calibrationMs: 9100 });
    expect(l.lines[3]).toBe("  Input: 200 characters of request per review, the least; a review takes longer than 3 s here even so (a short one takes 2.6 s)");
    calibrated({ inputBudgetChars: 200, reached: false, error: "the last calibration took over 20 s, so the floor is used" });
    expect(l.lines[3]).toBe("  Input: 200 characters of request per review, the least: the last calibration took over 20 s, so the floor is used");
    l.ready("jev-latest", "u");
    expect(l.lines.filter(x => x.startsWith("  Input:")), "a server gets the whole request").toEqual([]);
  });
  test("aStopStaysVisibleAfterTheRestart", () => {
    const l = new Log().ready("local", null), error = "the model helper stopped (exit code 137, killed by SIGKILL): INFO: vectors-core: AVX2";
    l.loaded(2700, 476);
    l.add("reviewer.helper.failed", { error, exitCode: 137, signal: "SIGKILL" });
    l.loaded(2600, 470);
    l.add("reviewer.helper.restarted", { reason: "a review timed out after 10000 ms" });
    l.loaded(2500, 470);
    expect(l.lines[0]).toBe("Action reviewer: Laya on this machine, ready (loaded in 2.5 s, 470 MB)");
    expect(l.lines).toContain(`  Last stop: ${error}; it started again`);
    expect(l.lines).toContain("  Restarted 1 time after a review timed out");
  });
  test("oneTimeoutAmongManyGetsNoHint", () => {
    const l = new Log().ready("local", null);
    l.loaded(2000, -1);
    for (let i = 0; i < 5; i++) l.verdict("keep", 1000, 1000);
    l.failed(LATE, 10_000, 1000);
    expect(l.status.hint()).toBeNull();
    expect(l.lines[0]).toBe("Action reviewer: Laya on this machine, ready (loaded in 2 s)");
  });
  test("manyOtherFailuresGetAHint", () => {
    const l = new Log().ready("jev-latest", "https://api.example.com/v1/systemone");
    for (let i = 0; i < 3; i++) l.failed("HTTP 500", 30, 1000);
    for (let i = 0; i < 4; i++) l.verdict("keep", 300, 1000);
    expect(l.status.hint()).toBe("3 of 7 reviews failed, so each asked you; see the last failure above.");
  });
  test("laysStates", () => {
    const l = new Log().ready("local", null), head = "Action reviewer: Laya on this machine, ";
    expect(l.lines[0]).toBe(head + "loading");
    l.add("reviewer.helper.failed", { error: "the model helper stopped" });
    expect(l.lines[0]).toBe(head + "failed: the model helper stopped");
    l.loaded(900, 600);
    l.add("reviewer.helper.stopped", { reason: "the session ended" });
    expect(l.lines[0]).toBe(head + "stopped");
    const without = (missing: string): string => new Log().ready("local", null, { missing }).lines[0]!;
    expect(without("Laya can't run: others can change /opt/bin/jharness")).toBe(head + "can't run: others can change /opt/bin/jharness");
    // As the log of an earlier version has it.
    expect(without("jharness-model-helper is not installed next to jharness")).toBe(head + "can't run: jharness-model-helper is not installed next to jharness");
    expect(without("Laya is not downloaded (run jharness models pull laya)")).toBe(head + "not downloaded (run jharness models pull laya)");
  });
  test("countsStartAgainAtEachStart", () => {
    const l = new Log().ready("jev-latest", "u");
    l.failed("HTTP 500", 30, 1000);
    l.ready("jev-latest", "u").verdict("keep", 300, 1000);
    expect(l.lines[3]).toBe("Reviews: 1 (1 allowed, 0 asked, 0 refused) · 0 failed");
  });
  test("medianOfAnEvenCount", () => {
    const l = new Log().ready("jev-latest", "u");
    l.verdict("keep", 100, 1);
    l.verdict("keep", 300, 1);
    expect(l.status.medianMs).toBe(200);
  });
});

describe("TableTest", () => {
  test("aMarkdownTable", () => {
    expect(table(["Function", "Description", "File"], [["fn.show(path, from, to)", "numbered lines of a file", ".jharness/functions/show.js"]], 87,
      null)).toEqual([
      "| Function                | Description                | File                        |",
      "| ----------------------- | -------------------------- | --------------------------- |",
      "| fn.show(path, from, to) | numbered lines of a file   | .jharness/functions/show.js |"]);
  });
  test("everyTableIsAsWideAsTheTerminal", () => {
    for (const width of [60, 100, 200]) {
      const hooks = table(["Hook", "Runs on", "Where"], [["audit", "preTool", "user"]], width, null);
      for (const l of [...hooks, ...table(["Agent", "Description", "Model", "Where"], [["default", "the built-in agent", "sonnet", "built in"]], width,
        null)]) expect(l.length).toBe(width - 1);
      expect(hooks[2]).toMatch(/^\| audit \| preTool .* \| user {2}\|$/);
    }
  });
  test("theNameIsYellowAndTheHeaderIsNot", () => {
    const t = table(["Hook", "Runs on", "Where"], [["audit", "preTool", "user"]], 80, "\x1b[33m");
    expect(t[0]).not.toContain("\x1b[33m");
    expect(t[2]).toStartWith("| \x1b[33maudit\x1b[0m |");
  });
  test("theDescriptionIsCutToFit", () => {
    const t = table(["Command", "Description", "Where"], [["/c-review", "word ".repeat(60).trim(), "project"]], 60, null);
    for (const l of t) expect(l.length).toBeLessThan(60);
    expect(t[2], "only the description is cut").toMatch(/^\| \/c-review \|.*….*\| project \|$/);
  });
  test("cellsAreEscaped", () => {
    const [, , row] = table(["A", "B", "C"], [["x|y", "two\nlines \x1b[2J", "z"]], 100, null);
    expect(row).toContain("x\\|y");
    expect(row).toContain("two lines");
    expect(row).not.toContain("\x1b[2J");
  });
});

describe("ProgressTest", () => {
  const SIZE = 449_397_600;
  const run = (terminal: boolean): string => {
    let out = "";
    const p = new Progress(s => { out += s; }, terminal, SIZE);
    for (let n = 0; n <= SIZE; n += 65_536) p.update(n);
    p.update(SIZE);
    p.done();
    return out;
  };
  test("onATerminalOneLineIsRedrawn", () => {
    const s = run(true), redraws = s.split("\r").length - 1;
    expect(s).toStartWith("\r  0 of 449 MB (0%)\r  1 of 449 MB (0%)\r");
    expect(s).toEndWith("\r  449 of 449 MB (100%)\n");
    expect(s.split("\n").length, "one line, ended once").toBe(2);
    expect(redraws, "redrawn once per MB or percent, not per chunk").toBeWithin(450, 552);
  });
  test("elsewhereALineEachTenth", () => {
    const mb = [0, 44, 89, 134, 179, 224, 269, 314, 359, 404, 449];
    expect(run(false)).toBe(mb.map((n, i) => `  ${n} of 449 MB (${i * 10}%)\n`).join(""));
  });
  test("doneEndsOnlyADrawnLine", () => {
    let out = "";
    new Progress(s => { out += s; }, true, 10).done();
    expect(out, "a download that failed before its first byte prints nothing").toBe("");
  });
});

describe("MountChoicesTest", () => {
  const places = (): { tmp: string; ws: string; home: string; of: (word: string) => Promise<string[]> } => {
    const tmp = temp(), ws = dir(tmp, "src/app"), home = dir(tmp, "home");
    for (const d of ["src/lib", "src/Docs", "src/.git-cache", "home/projects/one", "home/pictures", "home/.config", "home/.jharness"]) mkdirSync(join(tmp, d),
      { recursive: true });
    writeFileSync(join(tmp, "src/notes.txt"), "a file");
    return { tmp, ws, home, of: word => folders(word, ws, home) };
  };
  test("nothingTypedOffersTheWorkspacesNeighbours", async () => {
    const { tmp, of } = places();
    expect(await of(""), "folders only, sorted, not the workspace or hidden ones").toEqual([join(tmp, "src/Docs") + "/", join(tmp, "src/lib") + "/",
      "~/", "/"]);
  });
  test("theHomeFolderAndOnIntoTheChosenOne", async () => {
    const { of } = places();
    for (const [word, want] of Object.entries({ "~": ["~/"], "~/": ["~/pictures/", "~/projects/"], "~/pro": ["~/projects/"], "~/projects/": ["~/projects/one/"],
      // A dot shows hidden folders, but never ~/.jharness.
      "~/.": ["~/.config/"] })) expect([word, await of(word)]).toEqual([word, want]);
  });
  test("anAbsolutePath", async () => {
    const { tmp, of } = places(), src = join(tmp, "src") + "/";
    expect(await of(src)).toEqual([src + "Docs/", src + "lib/"]);
    expect(await of(src + "l")).toEqual([src + "lib/"]);
    for (const f of await of("/")) expect(f).toMatch(/^\/.*\/$/);
  });
  test("otherTextAndMissingFoldersOfferNothing", async () => {
    const { tmp, of } = places();
    for (const word of ["src", "--user", "~/nowhere/", join(tmp, "src/notes.txt") + "/"]) expect([word, await of(word)]).toEqual([word, []]);
  });
});

/** The prompt's history is kept for each project, under ~/.jharness/projects/<folder>/history (spec 129). */
describe("ProjectHistoryTest", () => {
  const run = async (c: Cli, ws: string, input: string): Promise<void> => {
    const t = new Fake(true);
    t.input.type(input);
    t.input.end();
    expect(await c.bare(["--home", c.home, "--cwd", ws, "--replay", c.replay("Noted.", "Noted.")], { terminal: t })).toBe(0);
  };
  test("eachProjectHasItsOwnHistory", async () => {
    const c = new Cli(), a = dir(c.tmp, "a"), b = dir(c.tmp, "b"), [ha, hb] = [historyFile(c.home, a), historyFile(c.home, b)],
      read = (f: string): string => readFileSync(f, "utf8");
    await run(c, a, "y\nprompt in a\n/exit\n");
    expect(read(ha)).toContain("prompt in a");
    expect(read(ha), "the trust answer isn't history").not.toMatch(/:y$/m);
    expect([mode(ha), mode(join(ha, ".."))]).toEqual(["600", "700"]);
    // A shared file from an earlier version is neither read nor changed.
    const shared = file(join(c.home, ".jharness/history"), "1700000000000:old shared prompt\n");
    await run(c, b, "y\nprompt in b\n/exit\n");
    expect(hb).not.toBe(ha);
    expect(read(hb)).toContain("prompt in b");
    for (const s of ["prompt in a", "old shared prompt"]) expect(read(hb)).not.toContain(s);
    expect(read(ha)).not.toContain("prompt in b");
    expect(mode(hb)).toBe("600");
    expect(read(shared)).toBe("1700000000000:old shared prompt\n");
    await run(c, a, "again in a\n/exit\n");
    for (const s of ["prompt in a", "again in a"]) expect(read(ha)).toContain(s);
    for (const s of ["prompt in b", "old shared prompt"]) expect(read(ha)).not.toContain(s);
  });
  test("anExistingHistoryFileIsTightened", async () => {
    const c = new Cli(), h = file(historyFile(c.home, c.ws), "");
    chmodSync(h, 0o644);
    await run(c, c.ws, "y\n/exit\n");
    expect(mode(h)).toBe("600");
  });
});
