// Spec 234: what a turn stopped with Esc says of its git calls, to the user, to the agent and in turn.completed. Real git, in the real OS sandbox, on a repository
// whose branches differ in so many files that a switch is still at work when its first file has changed.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentLoop } from "../../src/agent/agentloop.ts";
import { GitSteps } from "../../src/agent/gitsteps.ts";
import type { SubagentRunner } from "../../src/agent/subagentrunner.ts";
import { filesLine, type TurnResult } from "../../src/agent/turnstop.ts";
import type { Event } from "../../src/events/bus.ts";
import { isObject, type Fields } from "../../src/events/json.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { repository, sh, tryGit } from "../support/git.ts";
import { cleanUp, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { js, jh, open, type Opened } from "./opened.ts";

setDefaultTimeout(120_000);

const FILES = 20_000, HALF = "HEAD is on main, and files may be half changed: look at ";
const name = (i: number): string => `f${String(i).padStart(5, "0")}.txt`;
let tmp: string, ws: string, homes = 0;
/** Branches `main`, checked out, and `other`, which differ in every file. All tests share the repository, as making it takes seconds. */
beforeAll(() => {
  tmp = temp();
  ws = repository(join(tmp, "ws"));
  const commits = ["main", "other"].map(branch => `commit refs/heads/${branch}\ncommitter T <t@example.invalid> 1700000000 +0000\ndata 1\nx\n`
    + (branch === "other" ? "from refs/heads/main\n" : "")
    + Array.from({ length: FILES }, (_, i) => `M 644 inline ${name(i)}\ndata ${branch.length}\n${branch}\n`).join("") + "\n").join("");
  expect(tryGit(ws, ["fast-import", "--quiet"], commits).code).toBe(0);
});
beforeEach(() => {
  sh(ws, "reset", "-q", "--hard");
  sh(ws, "checkout", "-q", "main");
  sh(ws, "clean", "-fdxq");
});
afterAll(cleanUp);
const opened = (...replies: string[]): Promise<Opened> => open({ tmp, home: join(tmp, `home${homes++}`), replies: replies.map(js), gate: allowAll });
const holds = (file: number, text: string): boolean => { try { return readFileSync(join(ws, name(file)), "utf8") === text; } catch { return false; } };
/** Presses Esc once `when` is so. */
async function esc(s: Opened, when: () => boolean): Promise<TurnResult> {
  let ended = false;
  const turn = s.turn("go").finally(() => { ended = true; });
  await until("the point to stop at", () => when() || ended, 60_000);
  expect(ended, "the turn ended").toBeFalse();
  s.loop.interrupt();
  return turn;
}
const completed = (s: Opened): Fields => s.events.findLast(e => e.type === "turn.completed" && e.agent === "main")!.body;
const lastSaid = (l: AgentLoop): string => l.conversation.at(-1)!.content;
const calls = (s: Opened, api = "git"): number => s.of("api.call").filter(e => e["api"] === api).length;
const SWITCH = "api.git({op: 'switch', branch: 'other'})";

describe("GitStopTest", () => {
  test("escDuringASwitchSaysWhatItLeft", async () => {
    await using s = await opened(SWITCH);
    const r = await esc(s, () => holds(0, "other"));
    expect(sh(ws, "symbolic-ref", "HEAD"), "the switch was still at work").toBe("refs/heads/main");
    expect(r.notice).toBe("Stopped step 1 while git ran; git was stopped.");
    expect(r.after).toBe(HALF + "git status before you go on.");
    expect(completed(s)).toMatchObject({ notice: `${r.notice} ${r.after}`, gitMayHaveChangedFiles: true, filesChanged: 0 });
    expect(lastSaid(s.loop)).toContain(`The user stopped this code with Esc. git switch was stopped: ${HALF}api.git({op: "status"}) before you go on.`);
    expect(await s.loop.lastTurnDiff()).toBe("");
    expect(await s.loop.lastTurnNote("")).toBe(
      "The agent's git switch may have changed files in the last turn, which /diff doesn't show: look at git status and git log.");
  });

  test("escDuringASubagentsSwitchSaysItToo", async () => {
    await using s = await opened("api.spawnAgent('switch to other')", SWITCH);
    const r = await esc(s, () => holds(0, "other"));
    expect(r.notice).toBe("Stopped while sub-1 worked; it was stopped too.");
    expect(r.after).toBe(`sub-1's git switch was stopped: ${HALF}git status before you go on.`);
    expect(completed(s)["gitMayHaveChangedFiles"]).toBeTrue();
    expect(lastSaid(s.loop)).toContain("sub-1's git switch was stopped: " + HALF);
    expect(lastSaid((s.session.subagents as SubagentRunner).loopOf("sub-1")!)).toContain("Esc. git switch was stopped: " + HALF);
  });

  // What the agent's own file calls changed is still told, and what a subagent's did.
  test("escAfterASwitchWasDoneNamesIt", async () => {
    const wait = "\nconst t = Date.now(); while (Date.now() - t < 60000) {}";
    await using s = await opened(`${SWITCH};\napi.writeFile('a.txt', 'x');${wait}`, `${SWITCH};${wait}`);
    const first = await esc(s, () => existsSync(join(ws, "a.txt")) && calls(s, "writeFile") === 1);
    expect(first.notice).toBe("Stopped step 1 while its code ran.");
    expect(first.after).toBe("The file change from this turn is kept; /undo reverts it. The agent's git switch may have changed files too, which /undo doesn't revert.");
    expect(completed(s)).toMatchObject({ filesChanged: 1, gitMayHaveChangedFiles: true });
    expect(lastSaid(s.loop)).toContain("Before that its git switch had ended.");
    // The branch is there already now, so this switch changes nothing.
    const before = calls(s), second = await esc(s, () => calls(s) > before);
    expect(second.after).toBe("No files changed.");
    expect(completed(s)).not.toHaveProperty("gitMayHaveChangedFiles");
  });

  test("escDuringARestoreCountsTheFilesItChanged", async () => {
    // Of the 1,000 files a restore may change, enough take long enough.
    const mine = Buffer.alloc(300_000);
    for (let i = 0; i < 400; i++) writeFileSync(join(ws, name(i)), mine);
    await using s = await opened("api.git({op: 'restore', paths: ['.']})");
    const r = await esc(s, () => holds(0, "main")), changed = completed(s)["filesChanged"] as number;
    expect(changed, r.after).toBeGreaterThan(0);
    expect(r.after).toBe(filesLine(changed, 1));
    expect(completed(s)).not.toHaveProperty("gitMayHaveChangedFiles");
    if (changed < 400) expect(lastSaid(s.loop)).toContain(`git restore was stopped: ${changed} of 400 files`);
    expect((await s.loop.undo()).done).toBeTrue();
    for (let i = 0; i < 400; i++) expect(readFileSync(join(ws, name(i))).equals(mine), name(i)).toBeTrue();
  });

  // The copies are saved before git starts: nothing is restored without its copy, and none of them stays.
  test("escWhileCopiesAreSavedRestoresNothing", async () => {
    for (let i = 0; i < 400; i++) writeFileSync(join(ws, name(i)), Buffer.alloc(1_000_000));
    await using s = await opened("api.git({op: 'restore', paths: ['.']})");
    const r = await esc(s, () => s.of("checkpoint.saved").length > 0);
    expect(s.of("checkpoint.saved").length, "it went on to save all").toBeLessThan(400);
    expect(r).toMatchObject({ notice: "Stopped step 1 while its code ran.", after: "No files changed." });
    expect(lastSaid(s.loop)).toContain("with Esc. git restore was stopped: Nothing was changed.");
    expect(sh(ws, "status", "--porcelain", "-uno").split("\n")).toHaveLength(400);
    expect(await s.loop.lastTurnDiff()).toBe("");
    expect(readdirSync(jh(s.home, "checkpoints"), { recursive: true }).filter(n => /blobs\/\d+$/.test(String(n)))).toEqual([]);
  });

  /** Lets git's calls end only when it is called; a stopped run waits half a second for them. */
  function endless(s: Opened, op: string | null = null, heardMs = 500): () => void {
    const { git } = s.session.services, real = git!.run.bind(git!), go = Promise.withResolvers<void>();
    git!.run = async (...a) => { try { return await real(...a); } finally { if (op === null || a[0]["op"] === op) await go.promise; } };
    Object.assign(s.session.services, { heardMs });
    return go.resolve;
  }
  const GOING = "was told to stop but hasn't ended, and may still change files: look at ", GIT_STATUS = 'api.git({op: "status"}) before you go on.';
  const ENDED = "which was told to stop earlier, has ended now: ";

  // No fault may hang a turn. What such a git leaves is told once it has ended, and never as something of the turn that runs then.
  test("a git that doesn't end in time is said to be still at work, and its end is told in the next turn", async () => {
    const wait = "const t = Date.now(); while (Date.now() - t < 60000) {}";
    await using s = await opened(SWITCH, wait, "1");
    const go = endless(s), r = await esc(s, () => holds(0, "other"));
    expect([r.notice, r.after]).toEqual(["Stopped step 1 while git ran.", `git switch ${GOING}git status before you go on.`]);
    expect(completed(s)).toMatchObject({ gitMayHaveChangedFiles: true, filesChanged: 0 });
    expect(lastSaid(s.loop)).toContain(`with Esc. git switch ${GOING}${GIT_STATUS}`);
    expect(await s.loop.lastTurnNote("")).toContain("git switch may have changed files in the last turn");
    // It ends while the next turn runs.
    let steps = 0;
    s.bus.subscribe(e => { if (e.type === "loop.code" && ++steps === 1) go(); });
    const second = await esc(s, () => s.of("session.log_notice").length > 0);
    expect(second.after).toBe("No files changed.");
    expect(completed(s)).not.toHaveProperty("gitMayHaveChangedFiles");
    expect(lastSaid(s.loop)).toContain(`The user stopped this code with Esc.\n\n[git switch, ${ENDED}${HALF}${GIT_STATUS}]`);
    expect(s.of("session.log_notice").map(b => b["notice"])).toEqual([`git switch, ${ENDED}${HALF}git status before you go on.`]);
    await s.turn("more");
    expect(s.loop.conversation.filter(m => m.content.includes(ENDED)), "it is told once").toHaveLength(1);
  });
  test("so is one of a foreground subagent, also to the main agent", async () => {
    await using s = await opened("api.spawnAgent('switch to other')", SWITCH, "1");
    const go = endless(s), r = await esc(s, () => holds(0, "other"));
    expect([r.notice, r.after]).toEqual(["Stopped while sub-1 worked; it was stopped too.", `sub-1's git switch ${GOING}git status before you go on.`]);
    expect(completed(s)["gitMayHaveChangedFiles"]).toBeTrue();
    expect(lastSaid(s.loop)).toContain(`sub-1's git switch ${GOING}${GIT_STATUS}`);
    go();
    await until("git's end", () => s.of("session.log_notice").length > 0);
    await s.turn("more");
    expect(s.loop.conversation.find(m => m.content.endsWith("more"))!.content).toContain(`[sub-1's git switch, ${ENDED}${HALF}${GIT_STATUS}]`);
  });

  test("each such call is told for itself", async () => {
    await using s = await opened(SWITCH, "api.git({op: 'log'})", "1");
    const go = endless(s, "switch"), log = endless(s, "log"), late = (): number => s.of("api.call").filter(b => b["late"] === true).length;
    await esc(s, () => holds(0, "other"));
    s.bus.subscribe(e => { if (e.type === "process.started" && JSON.stringify(e.body["args"]).includes('"log"')) s.loop.interrupt(); });
    expect((await s.turn("go")).stopReason).toBe("interrupted");
    log();
    await until("the log's end", () => late() === 1);
    expect(s.of("api.call").find(b => b["late"] === true)!["git"], "it has something to say too").toMatchObject({ op: "log", stopped: true });
    expect(s.of("session.log_notice")).toEqual([]);
    go();
    await until("the switch's end", () => late() === 2);
    await s.turn("more");
    expect(s.of("session.log_notice").map(b => b["notice"])).toEqual([`git switch, ${ENDED}${HALF}git status before you go on.`]);
    expect(s.loop.conversation.find(m => m.content.endsWith("more"))!.content).toContain(`[git switch, ${ENDED}${HALF}${GIT_STATUS}]`);
  });
  // The turn's end, which names the files, is over then. Git may have been done before Esc reached it.
  test("a late restore is told to the user too", async () => {
    writeFileSync(join(ws, name(0)), "mine");
    await using s = await opened("api.git({op: 'restore', paths: ['f00000.txt']})");
    const go = endless(s);
    await esc(s, () => holds(0, "main"));
    go();
    await until("git's end", () => s.of("session.log_notice").length > 0);
    expect(s.of("session.log_notice")[0]!["notice"]).toMatch(/^git restore, which was told to stop earlier, has ended now: (1 of 1 file was restored|No file was restored|it wasn't stopped in time)/);
  });
  // It wasn't stopped at all, so nothing was read of what it left.
  test("a late call whose git had done its work says that it may have", async () => {
    await using s = await opened(SWITCH, "1");
    const { git } = s.session.services, real = git!.run.bind(git!);
    let done = false;
    git!.run = async (...a) => { try { return await real(...a); } finally { done = true; } };
    const go = endless(s);
    await esc(s, () => done);
    go();
    await until("git's end", () => s.of("session.log_notice").length > 0);
    const DONE = "it wasn't stopped in time, and may have done all of it: look at ";
    expect(s.of("session.log_notice")[0]!["notice"]).toBe(`git switch, ${ENDED}${DONE}git status before you go on.`);
    await s.turn("more");
    expect(s.loop.conversation.find(m => m.content.endsWith("more"))!.content).toContain(`[git switch, ${ENDED}${DONE}${GIT_STATUS}]`);
  });
  test("one that can't be ended at all is told without a contradiction", () => {
    const g = new GitSteps("main"), said: string[] = [], git = { op: "switch", call: 7, stopped: true, running: true, files: true, left: "goes on.", leftForAgent: "goes on." };
    g.onLate = s => { said.push(s); };
    const on = (type: string, body: Fields): void => g.onEvent({ type, agent: "main", body } as Event);
    on("sandbox.run_completed", { git });
    on("turn.started", {});
    on("api.call", { late: true, git });
    expect([said, g.late("main"), g.late("main")]).toEqual([["git switch goes on."], "[git switch goes on.]", ""]);
  });

  // It waits some seconds for the subagent, whose own wait for git may be over before, or after that but before git ends, or not at all.
  const STOPPED = "sub-1's git switch was stopped: ", WAIT = 800;
  test.each([[300, `sub-1's git switch, ${ENDED}`], [2500, `sub-1's git switch, ${ENDED}`], [60_000, STOPPED]] as const)(
    "after api.stopAgent the main agent is told once how a git ended that took longer (%p)", async (heardMs, ended) => {
      const start = "const a = JSON.parse(api.spawnAgent({task: 'switch', background: true})).agent;\n";
      await using s = await opened(`${start}while (!JSON.parse(api.stat('stop-it')).exists) {}\napi.stopAgent(a)`, SWITCH, "1", "1", "1", "1");
      (s.session.subagents as SubagentRunner).stopWaitMs = WAIT;
      const go = endless(s, "switch", heardMs), turn = s.turn("go");
      await until("the switch", () => holds(0, "other"), 60_000);
      writeFileSync(join(ws, "stop-it"), "");
      await turn;
      const told = (what: string): number => s.loop.conversation.filter(m => m.content.includes(what)).length;
      expect(told(heardMs < WAIT ? `sub-1's git switch ${GOING}` : "sub-1 was told to stop but hasn't ended yet, and may still change files.")).toBe(1);
      expect(told(HALF)).toBe(0);
      if (heardMs < 60_000) await until("the end of its run", () => s.of("subagent.completed").length === 1);
      go();
      await until("the subagent's end", () => s.of("api.call").some(b => isObject(b["git"]) && !("running" in b["git"])) && s.of("subagent.completed").length === 1);
      for (const p of ["more", "and more"]) await s.turn(p);
      expect(told(`[${ended}${HALF}${GIT_STATUS}]`)).toBe(1);
    });

  test("api.stopAgent says what a background subagent's git left", async () => {
    const start = "const a = JSON.parse(api.spawnAgent({task: 'switch', background: true})).agent;\n";
    await using s = await opened(`${start}while (!JSON.parse(api.stat('stop-it')).exists) {}\napi.stopAgent(a)`, SWITCH, "1");
    let ended = false;
    const turn = s.turn("go").finally(() => { ended = true; });
    await until("the switch", () => holds(0, "other") || ended, 60_000);
    writeFileSync(join(ws, "stop-it"), "");
    await turn;
    const told = s.loop.conversation.find(m => m.content.includes('"status":"stopped"'))!.content;
    expect(told).toContain(JSON.stringify({ agent: "sub-1", status: "stopped", message: `sub-1's git switch was stopped: ${HALF}${GIT_STATUS}` }));
  });

  // The call's own end is waited for, however long git takes to go: else the turn would be told without it.
  const FOLLOW = "api.messageAgent({agent: 'sub-1', message: 'switch'})";
  test.each([["", [SWITCH]], [" of a spawned subagent", ["api.spawnAgent('switch')", SWITCH]],
    [" of a continued subagent", [`api.spawnAgent('wait');\n${FOLLOW}`, "1", "waiting", SWITCH]]] as const)("a git%s that takes its time to end is waited for", async (_, replies) => {
    await using s = await open({ tmp, home: join(tmp, `home${homes++}`), replies: replies.map(r => r === "waiting" ? r : js(r)), gate: allowAll });
    let was = -1;
    s.bus.subscribe(e => { if (e.type === "sandbox.run_completed" && e.agent === "main") was = calls(s); });
    const real = s.session.services.git!.run.bind(s.session.services.git!);
    // As when git needs its two seconds and the lookups are slow too.
    s.session.services.git!.run = async (...a) => { try { return await real(...a); } finally { await Bun.sleep(2600); } };
    const r = await esc(s, () => holds(0, "other"));
    expect(was, "the call has ended before its run").toBe(1);
    expect(r.after).toContain(HALF);
  });
});
