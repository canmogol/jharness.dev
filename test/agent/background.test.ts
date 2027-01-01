// Background subagents: how their replies reach the main agent, what their questions wait for, and who stops and closes them.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_PROMPT } from "../../src/agent/session.ts";
import { cardLine, firstLine, FROM_USER, MAX_OPEN } from "../../src/agent/subagentrunner.ts";
import { DEFAULTS } from "../../src/config/agentsettings.ts";
import { parse } from "../../src/config/settings.ts";
import { cleanUp, file } from "../support/help.ts";
import { until } from "../support/until.ts";
import { put, refusal } from "./help.ts";
import { js, logged, tries } from "./opened.ts";
import { background, held, openSubs, quiet, status, waits, type OpenedSubs, type WithSubs } from "./subs.ts";

afterEach(cleanUp);
const SPIN = [js("while (true) {}"), "never"], write = (what: string): string => js(`api.writeFile('a.txt', '${what}')`);
const text = (s: OpenedSubs): string => readFileSync(join(s.root, "a.txt"), "utf8");
const all = (s: string, ...says: string[]): void => { for (const x of says) expect(s).toContain(x); };
const session = (o: WithSubs): Promise<OpenedSubs> => openSubs({ before: p => void file(join(p.root, "a.txt"), "old"), subs: {}, ...o });
/** A session whose sub-1 runs these replies in the background, after a turn that started it. */
async function started(replies: string[], o: WithSubs = {}): Promise<OpenedSubs> {
  const s = await session({ replies: [background(), "Started.", "ok", "ok"], subs: { "sub-1": replies }, ...o });
  await s.turn("go");
  return s;
}
const spins = (s: OpenedSubs, name = "sub-1"): Promise<void> =>
  until("its endless loop", () => s.events.some(e => e.type === "sandbox.run_started" && e.agent === name));
const NO_ONE = "no one answered while this ran in the background";

describe("BackgroundSubagentTest", () => {
  test("aBackgroundSubagentsReplyStartsAMainTurn", async () => {
    await using s = await session({ replies: [js("const a = JSON.parse(api.spawnAgent({task: 'read a.txt', background: true}));\na.agent + ' ' + a.status"),
      "Started it.", "It says old."],
      subs: { "sub-1": [js("api.readFile('a.txt')"), "a.txt says old."] } });
    expect((await s.turn("go")).reply).toBe("Started it.");
    expect(await s.agents.awaitFinished(), "its reply is ready").toBeTrue();
    expect(s.agents.deliveryPending).toBeTrue();
    expect((await s.session.deliveryTurn())!.reply).toBe("It says old.");
    expect(await s.session.deliveryTurn(), "delivered once").toBeNull();
    expect(await s.agents.awaitFinished(), "none left running").toBeFalse();
    expect(s.asked(1)).toContain("sub-1 running");
    expect(s.asked(2)).toBe(`[Background subagents that finished since your last turn]\n\nsub-1 (done after 1 steps): a.txt says old.\n\n${AUTO_PROMPT}`);
    const turns = s.events.filter(e => e.type === "turn.started" && e.agent === "main").map(e => e.body["auto"]);
    expect(turns).toEqual([undefined, true]);
    expect(s.of("subagent.started")[0]!["background"]).toBeTrue();
  });

  test("stopAgentStopsIt", async () => {
    await using s = await session({ replies: [js("const a = JSON.parse(api.spawnAgent({task: 'spin', background: true})).agent;\n" +
      "const before = JSON.parse(api.agents())[0].status;\nconst st = JSON.parse(api.stopAgent(a));\nconst after = JSON.parse(api.agents())[0];\n" +
      "before + ' ' + st.status + ' ' + after.status + ' ' + after.background + ' ' + after.task"), "done"], subs: { "sub-1": SPIN } });
    await s.turn("go");
    expect(s.asked(1)).toContain("running stopped stopped true spin");
    expect(s.of("subagent.completed")[0]!["stopReason"]).toBe("stopped");
  });

  test("theRunningCapAndBadRequestsAreRefused", async () => {
    await using s = await session({ settings: '{"agent": {"subagentsRunning": 1}}', subs: { "sub-1": SPIN },
      replies: [js("api.spawnAgent({task: 'spin', background: true})"),
      tries("api.spawnAgent({task: 'two', background: true})", "api.spawnAgent({task: 'x', background: 'yes'})", "api.stopAgent('sub-9')",
        "api.waitAgent({agent: 'sub-1'})",
        "api.stopAgent('')"), js("api.stopAgent('sub-1')"), "done"] });
    await s.turn("go");
    all(s.asked(2), "1 background subagents are running, the most at once (agent.subagentsRunning); end your turn, and start this one when one of them has finished",
      '"background" must be true or false', "no subagent sub-9 in this session (known: sub-1)", "api.waitAgent was removed: end your turn instead",
        "stopAgent needs a subagent name");
    expect(s.asked(2)).not.toMatch(/^ok$/m);
  });

  test("aBackgroundSubagentNeverAsks", async () => {
    await using s = await started([write("x"), "Could not write."]);
    await quiet(s);
    expect(s.told("sub-1", 1)).toContain(NO_ONE);
    expect(s.ask.ops, "the user was never asked").toEqual([]);
    expect(text(s)).toBe("old");
  });

  test("aForegroundSubagentStillAsks", async () => {
    await using s = await session({ replies: [js("JSON.parse(api.spawnAgent('write')).reply"), "done"], subs: { "sub-1": [write("x"), "Wrote it."] } });
    await s.turn("go");
    expect(s.ask.apis).toEqual(["writeFile"]);
    expect(text(s)).toBe("x");
  });

  test("uncollectedRepliesComeWithTheNextPrompt", async () => {
    await using s = await started(["finished quickly"]);
    await quiet(s);
    expect(status(s)).toBe("done");
    await s.turn("two");
    await s.turn("three");
    expect(s.asked(2)).toBe("[Background subagents that finished since your last turn]\n\nsub-1 (done after 0 steps): finished quickly\n\ntwo");
    expect(s.asked(3), "delivered once").toBe("three");
    expect(s.of("subagent.delivered")).toEqual([{ agents: ["sub-1"], ended: [{ agent: "sub-1", status: "done", steps: 0 }] }]);
  });

  test("escLeavesBackgroundSubagentsRunningAndCloseStopsThem", async () => {
    await using s = await session({ replies: [js("api.spawnAgent({task: 'spin', background: true}); while (true) {}"), "never"], subs: { "sub-1": SPIN } });
    const going = s.turn("go");
    await spins(s);
    await Bun.sleep(200);
    s.loop.interrupt();
    expect((await going).stopReason).toBe("interrupted");
    await Bun.sleep(100);
    expect(s.agents.running(), "Esc doesn't stop background subagents").toEqual(["sub-1"]);
    await s.close();
    expect(logged(s, "subagent.completed")[0]!["stopReason"], "closing the session stopped it").toBe("stopped");
  });

  test("subagentsCantManageAgents", async () => {
    await using s = await session({ replies: [js("JSON.parse(api.spawnAgent('try')).reply"), "done"],
      subs: { "sub-1": [tries("api.agents()", "api.waitAgent('sub-1')", "api.stopAgent('sub-1')", "api.messageAgent({agent: 'sub-1', message: 'x'})"),
        "no"] } });
    await s.turn("go");
    all(s.told("sub-1", 1), "agents is not available here", "api.waitAgent was removed", "stopAgent is not available here",
      "messageAgent is not available here");
  });

  test("stopAllFromTheUser", async () => {
    await using s = await session({ replies: [js("api.spawnAgent({task: 'a', background: true}); api.spawnAgent({task: 'b', background: true})"), "ok"],
      subs: { "sub-1": SPIN, "sub-2": SPIN } });
    await s.turn("go");
    expect(s.agents.running()).toEqual(["sub-1", "sub-2"]);
    expect(await s.agents.stop("sub-9")).toBeFalse();
    expect(await s.agents.stop("sub-1")).toBeTrue();
    expect(s.agents.running()).toEqual(["sub-2"]);
    expect(await s.agents.stopAll()).toEqual(["sub-2"]);
    expect(s.agents.running()).toEqual([]);
    expect(status(s, 1)).toBe("stopped");
    expect(s.agents.deliveryPending, "a stopped subagent starts no turn (spec 054)").toBeFalse();
  });

  test("theUserTalksToASubagentAndAnswersItsQuestions", async () => {
    await using s = await started(["Which color?", write("blue"), "Saved blue.", write("red"), "Could not save red."]);
    await quiet(s);
    await s.session.deliveryTurn();
    expect(s.asked(2)).toContain("Which color?");
    expect(s.agents.isOpen("sub-1")).toBeTrue();
    s.agents.attend("sub-1");
    expect((await s.agents.talk("sub-1", "blue")).reply).toBe("Saved blue.");
    expect(s.ask.ops, "its question reached the user").toHaveLength(1);
    expect(text(s)).toBe("blue");
    const said = s.subs.get("sub-1")!.requests[1]!.messages.map(m => m.content);
    expect(said, "its own conversation goes on").toContain("Which color?");
    expect(said.at(-1)).toBe(FROM_USER + "blue");
    s.agents.attend(null);
    await s.agents.talk("sub-1", "now red");
    expect(s.told("sub-1", 4), "unattended again").toContain(NO_ONE);
    expect(s.ask.ops).toHaveLength(1);
    expect(status(s)).toBe("done");
    expect(await refusal(s.agents.talk("sub-9", "x"))).toContain("no subagent sub-9");
  });

  test("theOldestIdleSubagentsAreClosedBeyondTheLimit", async () => {
    const n = MAX_OPEN + 1;
    await using s = await session({ settings: '{"agent": {"subagentsPerTurn": 20}}',
      replies: [js(`for (let i = 0; i < ${n}; i++) { api.spawnAgent('t' + i); } 'ok'`), "done"] });
    await s.turn("go");
    expect(["sub-1", "sub-2", "sub-" + n].map(x => s.agents.isOpen(x)), "the oldest idle one was closed").toEqual([false, true, true]);
    expect(await refusal(s.agents.talk("sub-1", "x"))).toBe("sub-1 is closed; you can't talk to it any more");
    expect(s.of("subagent.closed")).toEqual([{ by: "host", reason: "more than 16 open" }]);
  });

  test("aHeldQuestionIsAskedWhenTheUserSwitches", async () => {
    await using s = await started([write("x"), "Wrote it."], { interactive: true });
    await waits(s);
    expect(s.ask.ops, "not asked while no one is switched to it").toEqual([]);
    expect(text(s)).toBe("old");
    s.agents.attend("sub-1");
    await quiet(s);
    expect(s.ask.ops).toHaveLength(1);
    expect(text(s)).toBe("x");
    expect(s.of("subagent.waiting")).toEqual([{ api: "writeFile", summary: "write a.txt (1 bytes)" }]);
    expect(s.of("subagent.wait_ended")).toEqual([{ outcome: "asked" }]);
  });

  test("aHeldQuestionIsDeniedAfterTheWaitOrWhenStopped", async () => {
    let wait = 300;
    await using s = await started([write("x"), "Gave up."], { interactive: true, made: { questionWait: () => wait }, replies: [background("a"), "Started.",
      background("b"), "Started again."],
      subs: { "sub-1": [write("x"), "Gave up."], "sub-2": [write("y"), "never"] } });
    await quiet(s);
    expect(s.told("sub-1", 1)).toContain(NO_ONE);
    wait = 300_000;
    await s.turn("again");
    await waits(s, 1);
    const t0 = performance.now();
    expect(await s.agents.stop("sub-2")).toBeTrue();
    expect(performance.now() - t0, "a stop wakes the held question").toBeLessThan(4000);
    expect(s.ask.ops).toEqual([]);
    expect(s.of("subagent.wait_ended").map(e => e["outcome"])).toEqual(["timeout", "stopped"]);
  });

  test("denyModeAndHeadlessSessionsNeverWait", async () => {
    await using s = await started([write("x"), "Denied."], { interactive: true, settings: '{"agent": {"backgroundQuestions": "deny"}}' });
    await quiet(s);
    await s.session.deliveryTurn();
    expect(s.asked(2)).toContain("Denied.");
    expect(s.of("subagent.waiting")).toEqual([]);
    expect(() => parse('{"agent": {"backgroundQuestions": "ask"}}', "s")).toThrow();
    expect(() => parse('{"agent": {"backgroundQuestionWait": "2s"}}', "s")).toThrow();
    expect(DEFAULTS.backgroundQuestionWait).toBe(600_000);
  });

  test("answerAsksAHeldQuestionWithoutSwitching", async () => {
    await using s = await started([write("x"), "Wrote it."], { interactive: true });
    await waits(s);
    expect(s.session.held()).toEqual(["sub-1"]);
    expect(s.session.heldQuestions().get("sub-1")!.summary).toBe("write a.txt (1 bytes)");
    expect(s.ask.ops).toEqual([]);
    expect(await s.session.answer("sub-1"), "it held a question").toBeTrue();
    expect(s.ask.ops, "asked once, through the real prompter").toHaveLength(1);
    await quiet(s);
    expect(text(s)).toBe("x");
    expect(s.session.held()).toEqual([]);
    expect(await s.session.answer("sub-1"), "nothing left to answer").toBeFalse();
    expect(await refusal(() => s.session.answer("sub-9"))).toContain("no subagent sub-9");
    expect(s.of("subagent.wait_ended")).toEqual([{ outcome: "asked" }]);
  });

  test("aLateAnswerDoesntCarryOver", async () => {
    await using s = await started([js("try { api.writeFile('a.txt', 'x'); } catch (e) {} 'one'"), write("y"), "Done."], { interactive: true,
      made: { questionWait: () => 200 } });
    await quiet(s);
    expect(await s.session.answer("sub-1"), "both questions timed out; no answer was pending").toBeFalse();
    expect(s.ask.ops).toEqual([]);
    expect(text(s)).toBe("old");
  });

  test("autoTurnsSetting", () => {
    expect(DEFAULTS.autoTurns).toBe(10);
    for (const n of [0, 100]) expect(parse(`{"agent": {"autoTurns": ${n}}}`, "s").agent.autoTurns).toBe(n);
    for (const bad of ["101", "-1", '"5"', "1.5"]) expect(() => parse(`{"agent": {"autoTurns": ${bad}}}`, "s")).toThrow("agent.autoTurns");
  });

  test("aRunningSubagentShowsItsLatestCall", async () => {
    await using s = await started([js("api.readFile('a.txt');\nwhile (true) {}"), "never"]);
    await until("its call", () => s.agents.list()[0]!.current !== "");
    expect(s.agents.list()[0]).toMatchObject({ status: "running", replyLine: "" });
    expect(s.agents.list()[0]!.current).toContain("a.txt");
    await s.agents.stop("sub-1");
    expect(s.agents.list()[0]!.current, "only a running one has a current step").toBe("");
  });

  test("aWaitingSubagentShowsItsQuestionAndADoneOneItsReply", async () => {
    await using s = await started([write("x"), "## Wrote a.txt\n\nIt holds x now."], { interactive: true });
    await waits(s);
    expect(s.agents.list()[0]!.current).toBe("write a.txt (1 bytes)");
    s.agents.attend("sub-1");
    await quiet(s);
    expect(s.agents.list()[0]).toMatchObject({ status: "done", replyLine: "Wrote a.txt", current: "" });
  });

  test("cardLinesAreSafeAndShort", () => {
    expect(cardLine("a\u001bb\tc\u2028d\r\ne\u0000", 200)).toBe("a b c d e");
    expect(cardLine("x\u001by\u202ez", 200)).toBe("x y z");
    expect(cardLine("y".repeat(500), 200)).toBe("y".repeat(200) + "…");
    expect(cardLine("y".repeat(199) + "😀 tail", 200), "an emoji across the cut goes whole").toBe("y".repeat(199) + "…");
    expect(["\n\n  # First\nsecond", "```\nAfter the fence\n```", " \n\t\n", ""].map(firstLine)).toEqual(["First", "After the fence", "", ""]);
    expect(firstLine("z".repeat(300) + "\nmore")).toHaveLength(201);
    // Of a long reply only the first 64 KB are gone through.
    for (const line of ["\n", "```\n"]) {
      const start = line.repeat((1 << 16) / line.length);
      expect(firstLine(start.slice(0, -8) + "\nseen"), JSON.stringify(line)).toBe("seen");
      expect(firstLine(start + "\nnot seen"), JSON.stringify(line)).toBe("");
    }
    // A few milliseconds; work that grows with the square of the length takes a second.
    for (const line of ["\n", "```\n", "# \n", "\u202e ", " ", "x"]) {
      const long = line.repeat((1 << 16) / line.length), t0 = performance.now();
      firstLine(long);
      cardLine(long, 200);
      expect(performance.now() - t0, JSON.stringify(line)).toBeLessThan(300);
    }
  });
});

describe("what waits and what ends", () => {
  /** AnswerOnceTest has the terminal's side of it. */
  test("the browser's answer counts once", async () => {
    await using s = await started([write("x"), write("y"), "Wrote it."], { interactive: true });
    await waits(s);
    const id = held(s, "sub-1");
    expect(s.session.answerRefusal("sub-1", id)).toBeNull();
    expect(s.session.answerWith("sub-1", id, "once")).toBeNull();
    expect(s.session.answerWith("sub-1", id, "deny"), "the second answer").toBe("Already answered in the browser: yes.");
    await until("the next question", () => s.of("subagent.waiting").length === 2);
    expect(text(s)).toBe("x");
    expect(s.session.answerWith("sub-1", held(s, "sub-1"), "deny")).toBeNull();
    await quiet(s);
    expect(text(s)).toBe("x");
    expect(s.ask.ops, "never asked in the terminal").toEqual([]);
    expect(s.of("permission.decided").filter(e => e["api"] === "writeFile").map(e => [e["allowed"], e["by"]])).toEqual([[true, "browser"], [false, "browser"]]);
  });

  test("the browser can't answer what the terminal asks now", async () => {
    const answer = Promise.withResolvers<void>(), ops: string[] = [];
    await using s = await started([write("x"), "Wrote it."], { interactive: true,
      prompter: async op => { ops.push(op.api); await answer.promise; return { answer: "once", by: "terminal" }; } });
    await waits(s);
    const id = held(s, "sub-1"), answered = s.session.answer("sub-1");
    expect(s.session.answerWith("sub-1", id, "deny")).toBe("sub-1's question is being asked in the terminal; answer it there.");
    await until("the question", () => ops.length === 1);
    expect(s.session.answerWith("sub-1", id, "deny")).toBe("sub-1's question is being asked in the terminal; answer it there.");
    expect(status(s), "it waits no more").toBe("running");
    answer.resolve();
    expect(await answered).toBeTrue();
    expect(s.session.answerWith("sub-1", id, "deny")).toBe("Already answered in the terminal.");
    await quiet(s);
    expect(text(s)).toBe("x");
  });

  /** A yes that comes once the subagent was stopped changes nothing, and nobody waits for it. */
  test("a stop while the terminal asks", async () => {
    const answer = Promise.withResolvers<{ answer: "always" }>();
    await using s = await started([write("x"), "never"], { interactive: true, prompter: () => answer.promise });
    await waits(s);
    const answered = s.session.answer("sub-1");
    await Bun.sleep(20);
    expect(await s.agents.stop("sub-1")).toBeTrue();
    expect(await answered).toBeTrue();
    answer.resolve({ answer: "always" });
    await Bun.sleep(20);
    expect(text(s)).toBe("old");
    expect(s.of("permission.rule_added")).toEqual([]);
  });

  test("a hook's question for a background subagent waits as its own does", async () => {
    await using s = await started([js("api.readFile('a.txt')"), "Read it."], { interactive: true, before: p => {
      file(join(p.root, "a.txt"), "old");
      put(p.home, "hooks/note.js", "function preTool(call) { if (call.agent === 'sub-1') api.writeFile('noted.txt', call.api); return null; }");
    } });
    await waits(s);
    expect(s.session.heldQuestions().get("sub-1")!.summary).toBe("write noted.txt (8 bytes) (asked by hook note)");
    expect(s.ask.ops).toEqual([]);
    s.session.answerWith("sub-1", held(s, "sub-1"), "once");
    await quiet(s);
    expect(readFileSync(join(s.root, "noted.txt"), "utf8")).toBe("readFile");
  });

  /** Two requests in one moment: the second finds the first one's place taken. */
  test("the running cap holds for those that start at the same moment", async () => {
    await using s = await session({ settings: '{"agent": {"subagentsRunning": 2}}', subs: { "sub-1": SPIN, "sub-2": SPIN, "sub-3": SPIN } });
    const all = await Promise.allSettled(["a", "b", "c", "d"].map(task => s.agents.spawn({ task, background: true })));
    expect(all.map(r => r.status).sort()).toEqual(["fulfilled", "fulfilled", "rejected", "rejected"]);
    expect(s.agents.running()).toEqual(["sub-1", "sub-2"]);
  });

  test("two messages at the same moment make one turn", async () => {
    await using s = await started(["one", "two", "three"]);
    await quiet(s);
    const both = await Promise.allSettled([s.agents.message({ agent: "sub-1", message: "x" }), s.agents.message({ agent: "sub-1", message: "y" }),
      s.agents.talk("sub-1", "z")]);
    expect(both.map(r => r.status)).toEqual(["fulfilled", "rejected", "rejected"]);
    expect((both[1] as PromiseRejectedResult).reason.message).toBe("sub-1 is still running; end your turn: its reply starts a new turn of yours");
    await quiet(s);
    expect(s.subs.get("sub-1")!.requests).toHaveLength(2);
  });

  test("a stopped one takes a follow-up", async () => {
    await using s = await started([...SPIN.slice(0, 1), "Back again."]);
    await spins(s);
    await s.agents.stop("sub-1");
    expect((await s.agents.talk("sub-1", "are you there?")).reply).toBe("Back again.");
  });

  test("the end of the session starts nothing more and leaves no engine", async () => {
    const s = await started([write("x"), "never"], { interactive: true, made: { questionWait: () => 600_000 } });
    await waits(s);
    const late = s.agents.spawn({ task: "late" }).then(() => "started", (e: Error) => e.message), t0 = performance.now();
    await s.close();
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(await late).toBe("the session is closed");
    expect(await refusal(s.agents.message({ agent: "sub-1", message: "x" }))).toBe("the session is closed");
    expect(s.agents.isOpen("sub-1")).toBeFalse();
    expect(logged(s, "subagent.wait_ended")).toMatchObject([{ outcome: "stopped" }]);
    expect(logged(s, "subagent.completed")).toMatchObject([{ stopReason: "stopped" }]);
  });
});

describe("CloseAgentsTest", () => {
  test("stopAgentClosesAnIdleOne", async () => {
    await using s = await session({ trusted: true, subs: { "sub-1": ["Read it."] }, replies: [js("JSON.parse(api.spawnAgent({task: 'read'})).reply"),
      js("const a = JSON.parse(api.agents())[0];\n[a.idle, typeof a.idleMs, a.idleMs >= 0, a.idleMs < 60000].join(' ')"),
      js("const r = JSON.parse(api.stopAgent('sub-1'));\nconst a = JSON.parse(api.agents())[0];\n" +
        "[r.agent, r.status, r.open, r.message === undefined, a.status, a.open, a.idle, a.idleMs === undefined].join(' ')"),
      js("const out = [];\ntry { api.messageAgent({agent: 'sub-1', message: 'more'}); out.push('sent') } catch (e) { out.push(e.message) }\n" +
        "out.push(JSON.parse(api.stopAgent({name: 'sub-1'})).message);\nout.join('\\n')"), "done"] });
    const closed: string[] = [], { engine } = s.session;
    s.session.engine = (agent, ...a) => { const e = engine.call(s.session, agent, ...a),
      { close } = e; e.close = () => { closed.push(agent); close.call(e); }; return e; };
    await s.turn("go");
    expect(s.asked(2)).toContain("true number true true");
    expect(s.asked(3)).toContain("sub-1 done false true done false false true");
    all(s.asked(4), "sub-1 is closed (by stopAgent, the user, or when more than 16 finished subagents were open); spawn a new one", "sub-1 was already closed");
    expect(closed, "its engine is freed").toEqual(["sub-1"]);
    expect(s.agents.isOpen("sub-1")).toBeFalse();
    expect(s.events.filter(e => e.type === "subagent.closed").map(e => [e.agent, e.body]), "a second close emits nothing").toEqual([["sub-1", { by: "agent",
      reason: "api.stopAgent" }]]);
  });

  test("aRunningOneIsStoppedFirst", async () => {
    await using s = await session({ trusted: true, subs: { "sub-1": SPIN },
      replies: [js("const a = JSON.parse(api.spawnAgent({task: 'spin', background: true})).agent;\n" +
      "const st = JSON.parse(api.stopAgent(a));\nconst row = JSON.parse(api.agents())[0];\nconst cl = JSON.parse(api.stopAgent(a));\n" +
      "[st.status, row.open, cl.open, JSON.parse(api.agents())[0].open].join(' ')"), "done"] });
    await s.turn("go");
    expect(s.asked(1)).toContain("stopped true false false");
  });

  test("theUsersSubagentsStay", async () => {
    await using s = await session({ trusted: true, subs: { "sub-1": ["One."], "sub-2": ["Mine."] },
      replies: [js("JSON.parse(api.spawnAgent({task: 'one'})).reply"), "done",
      tries("api.stopAgent('sub-1')", "api.stopAgent('sub-2')", "api.messageAgent({agent: 'sub-1', message: 'x'})"), "done"] });
    await s.turn("go");
    await s.agents.startForUser(null as never, "do it");
    await quiet(s);
    s.agents.attend("sub-1");
    await s.turn("again");
    all(s.asked(3), "the user is talking to sub-1 (/switch); leave it to them", "sub-2 was started by the user (/a-NAME); leave it to them");
    expect(s.asked(3)).not.toMatch(/^ok$/m);
    expect([s.agents.isOpen("sub-1"), s.agents.isOpen("sub-2")]).toEqual([true, true]);
  });

  test("theUserCloses", async () => {
    await using s = await session({ trusted: true, replies: [js("[1, 2, 3].map(i => JSON.parse(api.spawnAgent({task: 't' + i})).reply).join(' ')"), "done"] });
    await s.turn("go");
    expect(s.agents.closeByUser("sub-1", "/close")).toBe("Closed sub-1.");
    expect(s.agents.closeByUser("sub-1", "/close")).toBe("sub-1 was already closed");
    s.agents.attend("sub-3");
    expect(() => s.agents.closeByUser("sub-3", "browser")).toThrow("you're talking to sub-3; /switch main first");
    expect(s.agents.closeIdleByUser("/close idle")).toEqual(["sub-2"]);
    expect(s.agents.isOpen("sub-3"), "the one the user talks to stays").toBeTrue();
    expect(s.agents.closeIdleByUser("/close idle")).toEqual([]);
    expect(() => s.agents.closeByUser("sub-9", "/close")).toThrow("no subagent sub-9 in this session (known: sub-1, sub-2, sub-3)");
    expect(s.events.filter(e => e.type === "subagent.closed").map(e => [e.agent, e.body])).toEqual([["sub-1", { by: "user", reason: "/close" }], ["sub-2",
      { by: "user", reason: "/close idle" }]]);
  });

  test("theUserCantCloseARunningOne", async () => {
    await using s = await started(SPIN, { trusted: true });
    expect(() => s.agents.closeByUser("sub-1", "/close")).toThrow("sub-1 is running; /stop sub-1 stops it");
    expect(await s.agents.stop("sub-1")).toBeTrue();
  });
});
