// The line that names the subagents whose replies the main agent got (spec 269): its words and colors, then as events print it.
import { afterEach, describe, expect, test } from "bun:test";
import { finishedLine, type Finished } from "../../src/cli/finishedline.ts";
import { words, type Piece } from "../../src/events/pieces.ts";
import type { Fields } from "../../src/events/json.ts";
import { cleanUp } from "../support/help.ts";
import { Ui, type UiOptions } from "./ui.ts";

afterEach(cleanUp);
const one = (label: string, status = "done", steps = 0): Finished => ({ label, status, steps });
const says = (all: readonly Finished[], auto = true): string => words(finishedLine(all, auto));
const red = (all: readonly Finished[]): string[] => finishedLine(all, true).filter((p): p is Exclude<Piece, string> => typeof p !== "string" && p[0] === "error").map(p => p[1]);

describe("the line's words", () => {
  test("a turn that starts by itself", () => {
    expect(says([one("sub-2", "done", 14), one("jack", "error")]))
      .toBe("▸ sub-2 (done, 14 steps) and jack (failed) finished; the main agent goes on with their replies (Esc stops it)");
    expect(says([one("sub-2", "done", 1)])).toBe("▸ sub-2 (done, 1 step) finished; the main agent goes on with its reply (Esc stops it)");
  });
  test("a turn of the user's message", () => {
    expect(says([one("jack", "stopped", 3)], false)).toBe("▸ jack (stopped, 3 steps) finished; the main agent reads its reply with your message");
    expect(says([one("a"), one("b")], false)).toBe("▸ a (done) and b (done) finished; the main agent reads their replies with your message");
  });
  test("every end, and only failures in the error color", () => {
    const all = ["done", "stopped", "interrupted", "error"].map(s => one(s[0]!, s, 2)), more = ["max_steps", "no_action"].map(s => one(s[0]!, s, 2));
    expect(says(all)).toStartWith("▸ d (done, 2 steps), s (stopped, 2 steps), i (interrupted, 2 steps) and e (failed, 2 steps) finished;");
    expect(says(more)).toStartWith("▸ m (out of steps, 2 steps) and n (no result, 2 steps) finished;");
    expect([red(all), red(more)]).toEqual([["e (failed, 2 steps)"], ["m (out of steps, 2 steps)", "n (no result, 2 steps)"]]);
  });
  test("four names at most, the failed ones first when some are left out", () => {
    const many = (n: number): Finished[] => Array.from({ length: n }, (_, i) => one(`sub-${i + 1}`));
    expect(says(many(3))).toStartWith("▸ sub-1 (done), sub-2 (done) and sub-3 (done) finished;");
    expect(says(many(4))).toStartWith("▸ sub-1 (done), sub-2 (done), sub-3 (done) and sub-4 (done) finished;");
    expect(says(many(5))).toStartWith("▸ sub-1 (done), sub-2 (done), sub-3 (done), sub-4 (done) and 1 more (/agents) finished; the main agent goes on with their replies");
    expect(says([...many(6), one("jack", "error")])).toStartWith("▸ jack (failed), sub-1 (done), sub-2 (done), sub-3 (done) and 3 more (/agents) finished;");
    expect(says([...many(3), one("jack", "error")]), "else in their own order").toStartWith("▸ sub-1 (done), sub-2 (done), sub-3 (done) and jack (failed)");
  });
  test("the name alone when the end was told, or isn't known", () => {
    expect(says([{ ...one("sub-1", "done", 4), told: true }, one("sub-2", "")])).toStartWith("▸ sub-1 and sub-2 finished;");
    expect(red([{ ...one("sub-1", "error", 4), told: true }])).toEqual(["sub-1"]);
  });
});

describe("the line from events", () => {
  const ui = (o: UiOptions = {}): Ui => new Ui({ input: "", ...o });
  const start = (u: Ui, n: number, customAgent = "default"): void => u.event(`sub-${n}`, "subagent.started", { task: "t", customAgent, background: true, by: "agent" });
  const ends = (u: Ui, n: number, stopReason = "done", steps = 2): Fields => {
    u.event(`sub-${n}`, "subagent.completed", { stopReason, steps, durationMs: 5 });
    return { agent: `sub-${n}`, status: stopReason, steps };
  };
  const delivered = (u: Ui, auto: boolean, ...ended: Fields[]): string => {
    u.event("main", "turn.started", { prompt: "p", ...auto && { auto } });
    const from = u.screen.length;
    u.event("main", "subagent.delivered", { agents: ended.map(e => e["agent"]), ended });
    return u.screen.slice(from);
  };
  const GOES = "the main agent goes on with its reply (Esc stops it)\n";
  test("names as the row does", () => {
    const u = ui();
    start(u, 1, "jack");
    start(u, 2);
    expect(delivered(u, true, ends(u, 1), ends(u, 2, "error", 0))).toBe("▸ jack (done, 2 steps) and sub-2 (failed) finished; the main agent goes on with their replies (Esc stops it)\n");
    start(u, 3, "jack");
    expect(delivered(u, true, ends(u, 3)), "the first jack is long done").toBe(`▸ jack (done, 2 steps) finished; ${GOES}`);
    start(u, 4, "jack");
    start(u, 5, "jack");
    expect(delivered(u, true, ends(u, 4)), "another one works").toBe(`▸ sub-4 (done, 2 steps) finished; ${GOES}`);
    start(u, 6, "jack");
    expect(delivered(u, true, ends(u, 5), ends(u, 6)), "two at once").toStartWith("▸ sub-5 (done, 2 steps) and sub-6 (done, 2 steps) finished;");
  });
  test("with the user's message, also after a turn that started by itself", () => {
    const u = ui();
    start(u, 1);
    start(u, 2);
    delivered(u, true, ends(u, 1));
    expect(delivered(u, false, ends(u, 2))).toBe("▸ sub-2 (done, 2 steps) finished; the main agent reads its reply with your message\n");
  });
  test("a subagent's turn doesn't change whose turn main's is", () => {
    const u = ui();
    start(u, 1);
    const e = ends(u, 1);
    u.event("main", "turn.started", { prompt: "p", auto: true });
    u.event("sub-2", "turn.started", { prompt: "p" });
    u.event("main", "subagent.delivered", { agents: ["sub-1"], ended: [e] });
    expect(u.screen).toEndWith(GOES);
  });
  test("/events none shows it too", () => {
    const u = ui();
    u.tui.events = "none";
    start(u, 1);
    expect(delivered(u, true, ends(u, 1))).toBe(`▸ sub-1 (done, 2 steps) finished; ${GOES}`);
  });
  test("one whose end line has printed goes by its name alone, until it ends again unseen", () => {
    const u = ui();
    u.tui.following = "all";
    start(u, 1);
    start(u, 2);
    const first = ends(u, 1, "error");
    expect(u.screen).toContain("▸ [sub-1] error after 2 steps");
    u.tui.following = null;
    expect(delivered(u, true, first, ends(u, 2))).toStartWith("▸ sub-1 and sub-2 (done, 2 steps) finished;");
    u.tui.following = "all";
    start(u, 3);
    ends(u, 3);
    // The user talked to it then, so that end never reached main; the follow-up's does.
    u.tui.following = null;
    u.event("sub-3", "subagent.continued", { message: "more", background: true });
    expect(delivered(u, true, ends(u, 3, "done", 1))).toBe(`▸ sub-3 (done, 1 step) finished; ${GOES}`);
    u.tui.following = "all";
    u.tui.events = "none";
    start(u, 4);
    expect(delivered(u, true, ends(u, 4)), "no end line at /events none").toBe(`▸ sub-4 (done, 2 steps) finished; ${GOES}`);
  });
  test("an old event gives the names", () => {
    const u = ui();
    start(u, 1, "jack");
    ends(u, 1);
    u.event("main", "turn.started", { prompt: "p", auto: true });
    u.event("main", "subagent.delivered", { agents: ["sub-1"] });
    expect(u.screen).toEndWith(`▸ jack finished; ${GOES}`);
  });
  test("a hostile name or status stays escaped text on its line, and the line wraps", () => {
    const u = ui({ columns: 40 });
    start(u, 1, "\x1b[2Jevil\n\u202ename");
    const line = delivered(u, true, { ...ends(u, 1), status: "odd\x1b[31m\nend" });
    expect(line.replace(/\n/g, "")).not.toMatch(/[\0-\x1f\x7f\u202e]/);
    expect(line).toContain("[2Jevilname");
    for (const l of line.split("\n")) expect(l.length, l).toBeLessThan(40);
    expect(line.trimEnd().split("\n").length).toBeGreaterThan(2);
  });
});
