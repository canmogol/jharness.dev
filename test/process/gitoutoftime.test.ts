import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { accessSync, chmodSync, constants, existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { GitClosing, killed } from "../../src/process/gitclosing.ts";
import type { Left, Repository } from "../../src/process/gitclosing.ts";
import type { GitOperations, Undo } from "../../src/process/gitoperations.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { StillRunning, StoppedRunning, within, type ProcessResult, type Waiting } from "../../src/process/runner.ts";
import { argvs, boxOf, commitFile, gitIn, GIT, holds, noTimeFor, outOfTimeAt, policyFor, repository, sh, stub, tryGit, type Setup } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { failure } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

afterEach(cleanUp);
setDefaultTimeout(180_000);

// Spec 232: what a git call says and leaves when its time runs out. No test waits for a race: a stand-in git stops at a known point and marks it with a file,
// and `waiting` lets the time run out once the file is there.
let tmp: string, ws: string, reached: string, sandbox: ChildSandbox;
const here = (...args: string[]): string => sh(ws, ...args), read = (p: string): string => readFileSync(`${ws}/${p}`, "utf8");
const commit = (path: string, text: string): void => commitFile(ws, path, text);
const git = (o: Setup = {}): Promise<GitOperations> => gitIn(ws, { sandbox, ...o });
const run = (g: GitOperations, req: Fields): Promise<ProcessResult> => g.run(req, () => false);
const HEAD = (): string => read(".git/HEAD"), short = (rev: string): string => here("rev-parse", rev).slice(0, 12);

/** Branch `up` is one commit behind origin/up, which changes a.txt and z.slow; HEAD is on `work`. */
beforeEach(async () => {
  tmp = temp();
  ws = repository(tmp + "/repo");
  here("symbolic-ref", "HEAD", "refs/heads/work");
  reached = ws + "/.git/reached";
  file(ws + "/.gitattributes", "*.slow filter=slow\n");
  file(ws + "/z.slow", "old\n");
  here("add", ".gitattributes", "z.slow");
  commit("a.txt", "old\n");
  here("branch", "up");
  here("switch", "-q", "-c", "next");
  file(ws + "/z.slow", "new\n");
  here("add", "z.slow");
  commit("a.txt", "new\n");
  here("config", "remote.origin.url", "https://example.invalid/x.git");
  here("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  here("update-ref", "refs/remotes/origin/up", "HEAD");
  here("switch", "-q", "work");
  here("branch", "-q", "-D", "next");
  follows("up");
  sandbox = await boxOf(ws);
});
function follows(branch: string): void {
  here("config", `branch.${branch}.remote`, "origin");
  here("config", `branch.${branch}.merge`, "refs/heads/" + branch);
}

/** What a stand-in does: REAL is the real git, and REACHED marks the point where the time runs out. */
const said = (instead: string): string => instead.replaceAll("REAL", `'${GIT.path}'`).replaceAll("REACHED", `: > '${reached}'`);
/** A git whose commands holding `command` do `instead`. */
function standIn(command: string, instead: string, waiting = outOfTimeAt(reached, a => holds(a, command))): Promise<GitOperations> {
  rmSync(reached, { force: true });
  return git({ exe: stub(ws, command, said(instead)), waiting });
}
/** A checkout that writes a.txt, then hangs on z.slow with the index locked, as a large one is when it is stopped. */
const STUCK = "exec REAL -c \"filter.slow.smudge=REACHED; exec sleep 60\" -c filter.slow.clean=cat -c filter.slow.required=true \"$@\"";
/** One whose work is done, but that hasn't ended. */
const DONE = "REAL \"$@\"; REACHED; exec sleep 60", NEVER = "REACHED; exec sleep 60";
const SWITCH = "switch --no-overwrite-ignore", MERGE = "merge --ff-only", COMMITS = "commit --no-verify";
const UPDATE: Fields = { op: "switch", branch: "up", update: true }, PLAIN: Fields = { op: "switch", branch: "up" }, COMMIT: Fields = { op: "commit", message: "mine" };
const locked = (): boolean => existsSync(ws + "/.git/index.lock");
/** Changes the message only when it has these parts and none of the others. */
function says(r: { output: string }, has: readonly string[], not: readonly string[] = []): void {
  for (const x of has) expect(r.output).toContain(x);
  for (const x of not) expect(r.output).not.toContain(x);
}

describe("GitOutOfTimeTest", () => {
  test("anUpdateStoppedDuringTheCheckoutSaysWhereThingsStand", async () => {
    const old = here("rev-parse", "up"), r = await run(await standIn(SWITCH, STUCK), UPDATE);
    expect(r.timedOut).toBeTrue();
    expect(read("a.txt"), "the checkout had begun").toBe("new\n");
    expect(HEAD()).toBe("ref: refs/heads/work\n");
    expect(here("rev-parse", "up"), "the branch went back").toBe(old);
    says(r, ["Time ran out", "HEAD is on work", "half changed", "status", "up was left at " + old.slice(0, 12)], ["nothing was switched"]);
    expect(r.full).toBe(r.output);
    expect(locked(), "git removed its lock").toBeFalse();
  });

  test("anUpdateStoppedOnceHeadHadMovedKeepsTheBranch", async () => {
    const to = here("rev-parse", "origin/up"), r = await run(await standIn(SWITCH, DONE), UPDATE);
    expect(r.timedOut).toBeTrue();
    expect(HEAD()).toBe("ref: refs/heads/up\n");
    expect(here("rev-parse", "up"), "a branch that is checked out doesn't move").toBe(to);
    expect(here("status", "--porcelain", "-uno")).toBe("");
    says(r, ["HEAD is on up, so the switch was made", "up is now at " + to.slice(0, 12)], ["nothing was switched", "half changed"]);
  });

  // Whatever ended git, HEAD tells what it did.
  test("anUpdateKilledFromOutsideOnceHeadHadMovedKeepsTheBranch", async () => {
    const to = here("rev-parse", "origin/up"), r = await run(await standIn(SWITCH, "REAL \"$@\"; kill -9 $$"), UPDATE);
    expect(r.timedOut).toBeFalse();
    expect(r.exitCode).not.toBe(0);
    expect(here("rev-parse", "up")).toBe(to);
    expect(here("status", "--porcelain", "-uno")).toBe("");
    says(r, ["HEAD is on up"], ["nothing was switched"]);
  });

  // A short time doesn't end the checkout, but Esc does.
  test("aSwitchTheUserStopsLeavesNoLock", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    const g = await standIn(SWITCH, STUCK, ended => within(ended, 60_000)), stop = new AbortController();
    const thrown = Cancel.by(stop.signal, () => failure(() => run(g, { ...PLAIN, timeoutMs: 1 })));
    await until("the checkout", () => existsSync(reached), 60_000);
    expect(locked(), "git holds its lock").toBeTrue();
    stop.abort();
    expect(await thrown).toBeInstanceOf(Interrupted);
    expect(locked(), "git removed its lock").toBeFalse();
  });

  // ---- A call that is stopped (spec 234) ----

  /** Stops a call as Esc does, once `when` is there; what it says it left. */
  async function stopped(g: GitOperations, req: Fields, when = reached, undo: Undo | null = null): Promise<Left> {
    const stop = new AbortController(), left: Left[] = [];
    const thrown = Cancel.by(stop.signal, () => failure(() => g.run(req, () => false, undo, null, l => { left.push(l); })));
    await until("git to get there", () => existsSync(when), 60_000);
    stop.abort();
    expect(await thrown, JSON.stringify(req)).toBeInstanceOf(Interrupted);
    expect(left, JSON.stringify(req)).toHaveLength(1);
    expect(left[0]!.stopped).toBeTrue();
    return left[0]!;
  }
  /** A stand-in as `standIn`, whose time never runs out: only the stop ends it. */
  const held = (command: string, instead: string): Promise<GitOperations> => standIn(command, instead, ended => within(ended, 60_000));
  const GO_ON = " before you go on.", HALF_USER = "HEAD is on work, and files may be half changed: look at git status" + GO_ON;

  test("aStoppedSwitchSaysWhatItLeft", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    expect(await stopped(await held(SWITCH, STUCK), PLAIN)).toEqual({ op: "switch", stopped: true, files: true, user: HALF_USER,
      agent: `HEAD is on work, and files may be half changed: look at api.git({op: "status"})${GO_ON}` });
    here("checkout", "-q", "-f", "work");
    expect(await stopped(await held(SWITCH, DONE), PLAIN)).toMatchObject({ files: true, user: "HEAD is on up, so the switch was made." });
    here("switch", "-q", "work");
    // A new branch at the same commit changes no file.
    expect(await stopped(await held(SWITCH, DONE), { op: "switch", branch: "made", create: true }))
      .toMatchObject({ files: false, user: "HEAD is on made, so the switch was made." });
  });

  test("aStoppedUpdateSaysWhereTheBranchIs", async () => {
    const from = short("up"), to = short("origin/up"), moved = `up is now at ${to} (origin/up); it was at ${from}.`;
    expect(await stopped(await held(SWITCH, STUCK), UPDATE)).toMatchObject({ files: true, user: `${HALF_USER} ${moved}` });
    here("checkout", "-q", "-f", "work");
    here("branch", "-q", "-f", "up", from);
    here("branch", "-q", "--set-upstream-to=origin/up", "up");
    // Once the branch has moved, but before the switch.
    expect(await stopped(await held("update-ref", DONE), UPDATE)).toMatchObject({ files: false, user: moved, agent: moved });
  });

  test("theOtherStoppedWritesSayWhatTheyLeft", async () => {
    file(ws + "/a.txt", "mine\n");
    // Without copies nobody can tell.
    expect(await stopped(await held("restore --", NEVER), { op: "restore", paths: ["a.txt"] }))
      .toMatchObject({ files: true, user: "0 files were restored for certain, and more may be: look at git status" + GO_ON });
    expect(await stopped(await held("update-index --add", DONE), { op: "add", paths: ["a.txt"] }))
      .toMatchObject({ files: false, user: "0 files were staged for certain, and more may be: look at git status" + GO_ON });
    expect((await stopped(await held(COMMITS, DONE), COMMIT)).user).toBe(`The commit was made: ${short("HEAD")}.`);
  });

  // Before git has started on the files nothing is changed, whatever it was asked for.
  test("aCallStoppedBeforeGitBeganLeftNothing", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    file(ws + "/z.slow", "mine\n");
    for (const req of [PLAIN, { op: "restore", paths: ["z.slow"] }, COMMIT, { op: "add", paths: ["z.slow"] }]) {
      const l = await stopped(await held("--name-only --list", NEVER), req);
      expect([l.files, l.user, l.agent], JSON.stringify(req)).toEqual([false, "", "Nothing was changed."]);
    }
    expect(read("z.slow")).toBe("mine\n");
  });

  // Right after each of the processes before it has ended, git's own start among them, and after the switch itself.
  test("anInterruptBeforeGitStartsKeepsItFromStarting", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    let made = false;
    for (let n = 1; !made; n++) {
      // Below the repository's own folder, where git is asked for that again once the switch is made.
      const stop = new AbortController(), events: Event[] = [], left: Left[] = [], g = await gitIn(dir(ws, "low"), { sandbox, events, runner: r => {
        const real = r.run.bind(r), apart = r.runSeparate.bind(r);
        let ended = 0;
        const counted = <T>(p: Promise<T>): Promise<T> => p.then(x => { if (++ended === n) stop.abort(); return x; });
        r.run = (...a) => counted(real(...a));
        r.runSeparate = (...a) => counted(apart(...a));
      } });
      const e = await Cancel.by(stop.signal, () => failure(() => g.run(PLAIN, () => false, null, null, l => { left.push(l); })));
      expect(e, `after ${n}`).toBeInstanceOf(Interrupted);
      made = argvs(events).some(a => a.includes("switch"));
      expect([HEAD(), left], `after ${n}`).toEqual(made
        ? ["ref: refs/heads/up\n", [{ op: "switch", stopped: true, files: true, user: "HEAD is on up, so the switch was made.",
          agent: "HEAD is on up, so the switch was made." }]]
        : ["ref: refs/heads/work\n", [{ op: "switch", stopped: true, files: false, user: "", agent: "Nothing was changed.", later: "Nothing was changed." }]]);
      if (n > 60) throw new Error("it never switches");
    }
  });

  // What it does next can't be read before it: neither "No commit was made." nor "Nothing was changed." would stay true.
  test("a stopped git that doesn't go is said to be still at work", async () => {
    file(ws + "/a.txt", "mine\n");
    for (const [req, command, files, may, at] of [[COMMIT, COMMITS, false, "the repository", "log"], [PLAIN, SWITCH, true, "files", "status"],
      [{ op: "add", paths: ["a.txt"] }, "update-index --add", false, "the repository", "status"],
      // The branch moves before the switch begins.
      [UPDATE, "update-ref -m", false, "the repository", "status"], [{ op: "restore", paths: ["a.txt"] }, "restore --", true, "files", "status"]] as const) for (const late of [false, true]) {
      here("branch", "-q", "-f", "up", req === UPDATE ? "HEAD" : "origin/up");
      const stop = new AbortController(), left: Left[] = [], after: string[] = [], g = await git({ runner: r => {
        const real = r.run.bind(r);
        // It has begun, and then neither the question nor the kill ends it; Esc may come when its time was up already.
        r.run = (exe, args, cwd, ms, o) => {
          if (stop.signal.aborted) after.push(args.join(" "));
          if (!holds(args, command)) return real(exe, args, cwd, ms, o);
          o?.onStart?.();
          stop.abort();
          return Promise.reject(late ? new StillRunning("git", end) : new StoppedRunning("git", end));
        };
      } });
      const end = Promise.resolve(), ends: (Promise<void> | null)[] = [], undo: Undo = { maxFiles: 10, maxBytes: 1000, changedSince: () => false, save: () => {}, settle: x => { ends.push(x); return -1; } };
      const e = await Cancel.by(stop.signal, () => failure(() => g.run(req, () => false, undo, null, l => { left.push(l); }))), what = JSON.stringify(req);
      expect(e, what).toBeInstanceOf(Interrupted);
      const said = `was told to stop but hasn't ended, and may still change ${may}: look at `;
      expect(left, what).toEqual([{ op: String(req.op), stopped: true, running: true, files, user: `${said}git ${at}${GO_ON}`,
        agent: `${said}api.git({op: "${at}"})${GO_ON}` }]);
      expect(after, "nothing is read of the repository").toEqual([]);
      expect(ends.length, "asked what git left").toBe(req.op === "restore" ? 1 : 0);
      for (const x of ends) expect(x, "the end that is still to come").toBe(end);
    }
  });

  // Nothing is known of the files' copies then, though git has ended.
  test("a stopped restore whose turn was undone meanwhile says that", async () => {
    file(ws + "/a.txt", "mine\n");
    const undo: Undo = { maxFiles: 10, maxBytes: 1000, changedSince: () => false, save: () => {}, settle: () => "undone" };
    const says = "/undo took back its turn meanwhile, so what it restored since isn't known: look at ";
    expect(await stopped(await held("restore --", NEVER), { op: "restore", paths: ["a.txt"] }, reached, undo))
      .toMatchObject({ files: true, user: `${says}git status${GO_ON}`, agent: `${says}api.git({op: "status"})${GO_ON}` });
  });

  // The check of each file that a restore would change may read it.
  test("a restore that is stopped while its files are checked checks no more", async () => {
    for (const f of ["a.txt", "z.slow"]) file(`${ws}/${f}`, "mine\n");
    const stop = new AbortController(), seen: string[] = [], g = await git(), left: Left[] = [];
    const undo: Undo = { maxFiles: 10, maxBytes: 1000, changedSince: f => { seen.push(f); stop.abort(); return false; }, save: () => { seen.push("saved"); } };
    const e = await Cancel.by(stop.signal, () => failure(() => g.run({ op: "restore", paths: ["."] }, () => false, undo, null, l => { left.push(l); })));
    expect(e).toBeInstanceOf(Interrupted);
    expect(seen).toHaveLength(1);
    expect(left).toMatchObject([{ files: false, agent: "Nothing was changed." }]);
  });

  // A stop stays one when noting what git left fails too.
  test("aFailureAfterAStopDoesntHideIt", async () => {
    file(ws + "/a.txt", "mine\n");
    const undo: Undo = { maxFiles: 10, maxBytes: 1000, changedSince: () => false, save: () => {}, settle: () => { throw new Error("disk full"); } };
    expect(await stopped(await held("restore --", NEVER), { op: "restore", paths: ["a.txt"] }, reached, undo)).toMatchObject({ files: true });
  });

  test("a stopped restore says how many files it changed, by the copies that were made", async () => {
    file(ws + "/a.txt", "mine\n");
    file(ws + "/z.slow", "mine\n");
    for (const [changed, agent] of [[1, `1 of 2 files was restored, perhaps not all in full: look at api.git({op: "status"})${GO_ON}`], [0, "No file was restored."]] as const) {
      const undo: Undo = { maxFiles: 10, maxBytes: 1000, changedSince: () => false, save: () => {}, settle: () => changed };
      // The user reads of them among the turn's changes, which /undo reverts.
      expect(await stopped(await held("restore --", NEVER), { op: "restore", paths: ["."] }, reached, undo)).toMatchObject({ files: false, user: "", agent, later: agent.replace('api.git({op: "status"})', "git status") });
    }
  });

  // What a call that ended by itself may have changed.
  test("aCallThatEndedSaysWhetherFilesMayHaveChanged", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    const g = await git(), left: Left[] = [], run = async (req: Fields, on = g): Promise<Left> => {
      left.length = 0;
      await on.run(req, () => false, null, null, l => { left.push(l); });
      expect(left).toHaveLength(1);
      return left[0]!;
    };
    for (const [i, [req, files]] of ([[PLAIN, true], [PLAIN, false], [{ op: "switch", branch: "work" }, true], [{ op: "switch", branch: "new", create: true }, false],
      [{ op: "switch", branch: "new", create: true }, false], [{ op: "status" }, false]] as const).entries())
      expect(await run(req), `${i} ${JSON.stringify(req)}`).toMatchObject({ files, stopped: false, user: "", agent: "" });
    // Refused for the user's changes, and one whose time ran out on the way.
    file(ws + "/a.txt", "mine\n");
    expect((await run(PLAIN)).files).toBeFalse();
    here("checkout", "-q", "-f", "work");
    expect((await run(PLAIN, await standIn(SWITCH, STUCK))).files).toBeTrue();
  });

  /** The call must end so, and never with words that claim an answer. */
  async function ranOutOfTime(what: string, call: () => unknown): Promise<void> {
    const e = await failure(call);
    expect(e, what).toBeInstanceOf(OperationException);
    expect(e.message, what).toContain("ran out of time");
    for (const wrong of ["no remote named", "failed", "no current branch", "found no", "names no", "changed while", "upstream", "can't be read"])
      expect(e.message, what).not.toContain(wrong);
  }

  // A lookup that runs out of time says nothing about what it looked up.
  test("aLookupWithoutAnAnswerIsNeverReadAsOne", async () => {
    here("config", "remote.origin.url", "https://github.com/acme/x.git");
    const o = { tokens: { "github.com": "token" } }, pr = { op: "pr", title: "t", base: "main" };
    const g = await git({ ...o, waiting: noTimeFor("get-url") });
    for (const op of ["fetch", "pull", "push", "prList"]) await ranOutOfTime(op, () => g.summary({ op }));
    await ranOutOfTime("prView", () => g.pullTarget({ op: "prView", number: 1 }));
    await ranOutOfTime("pr", () => g.pullRequest(pr));
    const head = await git({ ...o, waiting: noTimeFor("rev-parse --abbrev-ref HEAD") });
    await ranOutOfTime("pr head", () => head.pullRequest(pr));
    const well = await git(o);
    expect((await well.pullRequest(pr)).head).toBe("work");
    expect((await failure(() => well.summary({ op: "fetch", remote: "other" }))).message).toStartWith("no remote named \"other\" (error: No such remote 'other'");
  });

  // Here a pull asks for the current branch first, which chooses what it merges.
  test("norIsOneAboutTheBranchThatAPullIsFor", async () => {
    const g = await git({ waiting: noTimeFor("symbolic-ref --quiet HEAD") });
    await ranOutOfTime("pull", () => g.summary({ op: "pull" }));
  });

  test("norIsOneAboutTheRepository", async () => {
    const head = here("rev-parse", "HEAD"), up = here("rev-parse", "up"), SETTINGS = "--name-only --list", paths = ["a.txt"];
    file(ws + "/a.txt", "mine\n");
    here("rm", "-q", "--cached", "z.slow");
    file(ws + "/low/n.txt");
    const index = here("ls-files", "-s");
    for (const [command, req] of [
      ["rev-list --count", UPDATE],
      // A repository's filter program could run if this were read as "none".
      [SETTINGS, PLAIN], [SETTINGS, COMMIT], [SETTINGS, { op: "add", paths }], [SETTINGS, { op: "restore", paths }], [SETTINGS, { op: "status" }],
      ["rev-parse --verify --quiet HEAD", { op: "restore", staged: true, paths: ["z.slow"] }], ["rev-parse --show-prefix", { op: "add", paths: ["n.txt"] }],
      ["symbolic-ref -q HEAD", { op: "branch" }], ["rev-parse --verify --quiet", { op: "show", rev: "HEAD" }], ["cat-file -t", { op: "show", rev: "HEAD" }],
      ["rev-parse --verify --quiet", { op: "diff", rev: "HEAD" }], ["cat-file -t", { op: "show", rev: "HEAD:a.txt" }],
    ] as const) {
      const what = `${command} ${JSON.stringify(req)}`, at = command.includes("prefix") ? dir(ws, "low") : ws, g = await gitIn(at, { sandbox, waiting: noTimeFor(command) });
      await ranOutOfTime(what, () => run(g, req));
      expect([here("ls-files", "-s"), here("rev-parse", "work"), here("rev-parse", "up"), HEAD(), read("a.txt")],
        what).toEqual([index, head, up, "ref: refs/heads/work\n", "mine\n"]);
    }
  });

  // Whether a detached HEAD is one is asked apart, and its commit too.
  test("aBranchListSaysWhenHeadCouldntBeRead", async () => {
    here("switch", "-q", "--detach");
    expect((await run(await git(), { op: "branch" })).output).toStartWith("* (HEAD detached at ");
    const g = await git({ waiting: noTimeFor("rev-parse --short HEAD") });
    await ranOutOfTime("commit", () => run(g, { op: "branch" }));
  });

  // Finding the repository without an answer isn't finding none.
  test("aRepositoryThatWasntFoundInTimeIsThere", async () => {
    const g = await git({ waiting: noTimeFor("rev-parse --show-toplevel --show-prefix") });
    for (const op of ["status", "diff"]) {
      const r = await run(g, { op });
      expect(r.timedOut, op).toBeTrue();
      says(r, ["Time ran out"], ["no repository"]);
    }
  });

  test("aPlainSwitchOutOfTimeSaysWhereHeadIs", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    says(await run(await standIn(SWITCH, STUCK), PLAIN), ["Time ran out (60000 ms), so git was stopped. HEAD is on work, and files may be half changed"]);
    here("checkout", "-q", "-f", "work");
    expect((await run(await standIn(SWITCH, DONE), PLAIN)).output).toEndWith("HEAD is on up, so the switch was made.\n");
    expect((await run(await standIn(SWITCH, DONE), { op: "switch", branch: "made", create: true })).output).toEndWith("HEAD is on made, so the switch was made.\n");
    // A HEAD that is on no branch.
    here("switch", "-q", "--detach", "work");
    says(await run(await standIn(SWITCH, STUCK), PLAIN), [`HEAD is at ${short("work")}, and files may be half changed`]);
  });

  // git's refusal of a branch that is there and checked out isn't a switch that was made.
  test("aRefusedSwitchClaimsNothing", async () => {
    const g = await git(), r = await run(g, { op: "switch", branch: "work", create: true });
    expect(r.exitCode).not.toBe(0);
    says(r, [], ["HEAD is", "Time ran out"]);
    file(ws + "/a.txt", "mine\n");
    const old = short("up");
    expect((await run(g, UPDATE)).output).toEndWith(`up was left at ${old}; nothing was switched.\n`);
    expect(short("up")).toBe(old);
  });

  test("anUpdateOfTheCurrentBranchSaysWhereItIs", async () => {
    here("switch", "-q", "up");
    const old = short("up"), to = short("origin/up");
    says(await run(await standIn(MERGE, STUCK), UPDATE), ["HEAD is on up, and files may be half changed", "up was left at " + old]);
    here("checkout", "-q", "-f", "up");
    says(await run(await standIn(MERGE, DONE), UPDATE), [`up is now at ${to} (origin/up); it was at ${old}`], ["half changed"]);
  });

  // Without an answer about HEAD the branch stays, as it may be the one that is checked out.
  test("anUpdateThatCantReadHeadMovesNothingBack", async () => {
    const to = here("rev-parse", "origin/up"), before = outOfTimeAt(reached, a => a.includes("--no-guess"));
    const r = await run(await standIn(SWITCH, DONE,
      async (ended, args, ms) => !(existsSync(reached) && args.includes("symbolic-ref")) && before(ended, args, ms)), UPDATE);
    expect(here("rev-parse", "up")).toBe(to);
    says(r, ["Where HEAD is couldn't be read", "up is now at " + to.slice(0, 12)], ["so the switch"]);
  });

  // Moving the branch may run out of time too, before or after it was done; then nothing is switched.
  test("anUpdateWhoseBranchDoesntMoveInTimeSwitchesNothing", async () => {
    const old = here("rev-parse", "up");
    for (const instead of [NEVER, DONE]) {
      const g = await standIn("update-ref", `case "$*" in *failed*) ;; *) ${instead};; esac`,
        outOfTimeAt(reached, a => a.includes("jharness: switch --update to origin/up")));
      const e = await failure(() => run(g, UPDATE));
      expect(e).toBeInstanceOf(OperationException);
      expect(e.message).toContain("ran out of time while moving up");
      expect(e.message).toContain("up was left at " + old.slice(0, 12));
      expect([here("rev-parse", "up"), HEAD()], instead).toEqual([old, "ref: refs/heads/work\n"]);
    }
  });

  // Killed from outside, it may have moved the branch before.
  test("a git that is killed while it moves the branch leaves it where it was", async () => {
    const old = here("rev-parse", "up");
    for (const instead of ["REAL \"$@\"; kill -9 $$", "kill -9 $$"]) {
      const e = await failure(async () => run(await standIn("update-ref", `case "$*" in *failed*) ;; *) ${instead};; esac`), UPDATE));
      expect(e.message, instead).toContain("git was stopped while moving up, so there was no switch. up was left at " + old.slice(0, 12));
      expect([here("rev-parse", "up"), HEAD()], instead).toEqual([old, "ref: refs/heads/work\n"]);
    }
  });

  const upHolds = (commit: string): boolean => read(".git/refs/heads/up").startsWith(commit);
  // When the lookup right before the switch runs out of time, the branch that was moved for the switch goes back.
  test("anUpdateWhoseLastLookupRunsOutOfTimeMovesTheBranchBack", async () => {
    const old = here("rev-parse", "up"), g = await git({ waiting: async (ended, args, ms) => !(args.includes("--list") && !upHolds(old)) && within(ended, ms) });
    const e = await failure(() => run(g, UPDATE));
    expect(e).toBeInstanceOf(OperationException);
    expect(e.message).toContain("ran out of time");
    expect(e.message).toContain("up was left at");
    expect(here("rev-parse", "up")).toBe(old);
  });

  // What HEAD says may change yet while git is still there, so nothing is moved under it.
  test("anUpdateWhoseGitDoesntGoLeavesTheBranch", async () => {
    const to = here("rev-parse", "origin/up"), g = await git({ runner: r => {
      const real = r.run.bind(r);
      r.run = (exe, args, ...more) => holds(args, SWITCH) ? Promise.reject(new StillRunning("git", Promise.resolve())) : real(exe, args, ...more);
    } });
    const e = await failure(() => run(g, UPDATE));
    expect(e.message).toContain("hasn't ended even though it was killed");
    expect(e.message).toContain(`up was moved to ${to.slice(0, 12)} for the switch; it was at `);
    expect(here("rev-parse", "up")).toBe(to);
  });

  test("aCommitOutOfTimeSaysWhetherItWasMade", async () => {
    file(ws + "/a.txt", "mine\n");
    file(ws + "/secret.key", "k\n");
    here("add", "a.txt", "secret.key");
    const head = here("rev-parse", "HEAD");
    expect((await run(await standIn(COMMITS, NEVER), COMMIT)).output).toEndWith("No commit was made.\n");
    expect(here("rev-parse", "HEAD")).toBe(head);
    const r = await (await standIn(COMMITS, DONE)).run(COMMIT, p => p.endsWith(".key")), made = here("rev-parse", "HEAD");
    expect(made).not.toBe(head);
    expect(r.output).toEndWith(`The commit was made: ${made.slice(0, 12)}.\n`);
    // What a commit that was made holds is told whether or not git ended in time.
    says(r, ["1 file in this commit is hidden from the agent"], ["secret"]);
  });

  // Someone else may commit while git is stopped: that one isn't this call's.
  test("a commit that someone else made meanwhile isn't claimed", async () => {
    file(ws + "/a.txt", "mine\n");
    here("add", "a.txt");
    const theirs = "REAL -c user.name=U -c user.email=u@example.invalid commit -q --allow-empty";
    for (const others of [`${theirs} -m theirs`, `${theirs} -m one; ${theirs} -m mine`]) {
      const r = await run(await standIn(COMMITS, `${others}; ${NEVER}`), COMMIT);
      says(r, [`HEAD moved to ${short("HEAD")} meanwhile, and that commit isn't known to be this call's`], ["The commit was made", "No commit was made"]);
    }
    // git tidies a message, and a merge has two parents.
    here("branch", "side", here("commit-tree", "HEAD^{tree}", "-p", "HEAD~1", "-m", "side"));
    here("reset", "-q", "--hard");
    here("merge", "-q", "--no-commit", "--no-ff", "side");
    const m = await run(await standIn(COMMITS, DONE), { op: "commit", message: "\n mine  \n\n\n\nand more \n\n" });
    expect(here("log", "-1", "--format=%P").split(" ")).toHaveLength(2);
    expect(m.output).toEndWith(`The commit was made: ${short("HEAD")}.\n`);
  });

  test("a branch without a commit that HEAD moved to meanwhile isn't taken for an answer", async () => {
    file(ws + "/a.txt", "mine\n");
    here("add", "a.txt");
    says(await run(await standIn(COMMITS, `REAL symbolic-ref HEAD refs/heads/none; ${NEVER}`), COMMIT),
      ["HEAD moved to a branch without a commit meanwhile, so whether this call's was made isn't known: look at"], ["No commit was made", "that commit"]);
  });

  test("theFirstCommitIsToldFromNone", async () => {
    here("switch", "-q", "--orphan", "first");
    file(ws + "/n.txt", "n\n");
    here("add", "n.txt");
    expect((await run(await standIn(COMMITS, NEVER), COMMIT)).output).toEndWith("No commit was made.\n");
    says(await run(await standIn(COMMITS, DONE), COMMIT), ["The commit was made: "]);
  });

  const many = (text: string): void => { for (let i = 0; i < 2003; i++) file(`${ws}/f${i}`, text); };
  // The first command's files are done for certain; of the one that was stopped nothing is known.
  test("filesDoneForCertainAreCounted", async () => {
    // The files go to git in groups of 2,000; the last group is the one that holds f999.
    const LAST = "f999";
    many("1\n");
    const r = await run(await standIn(LAST, NEVER), { op: "add", paths: ["."] });
    expect(r.timedOut).toBeTrue();
    says(r, ["2000 files were staged for certain, and more may be"]);
    expect(here("ls-files").split("\n").length, "with those that were there").toBe(2000 + 3);
    here("add", ".");
    here("commit", "-q", "-m", "files");
    many("2\n");
    says(await run(await standIn(LAST, NEVER), { op: "restore", paths: ["."] }), ["2000 files were restored for certain, and more may be"]);
    many("3\n");
    here("add", ".");
    says(await run(await standIn(LAST, NEVER), { op: "restore", staged: true, paths: ["."] }), ["2000 files were unstaged for certain, and more may be"]);
  });

  // The lookup between two groups of files runs out of time: the first group is done all the same.
  test("files that were done count when the next lookup gets no answer", async () => {
    many("1\n");
    here("add", ".");
    here("commit", "-q", "-m", "files");
    many("2\n");
    let restored = false;
    const r = await run(await git({ waiting: async (ended, args, ms) => {
      if (restored && args.includes("--list")) return false;
      const inTime = await within(ended, ms);
      restored ||= holds(args, "restore --");
      return inTime;
    } }), { op: "restore", paths: ["."] });
    expect(r.timedOut).toBeTrue();
    says(r, ["2000 files were restored for certain, and more may be"]);
  });

  test("aReadOutOfTimeSaysSo", async () => {
    for (const [op, command] of [["log", "log"], ["branch", "for-each-ref"]] as const)
      expect((await run(await standIn(command, "echo some; " + NEVER), { op })).output, op).toBe("some\nTime ran out (60000 ms), so git was stopped.\n");
  });

  // ---- A lock that stays ----

  const LOCKED = "index.lock is there: another git is running, or one that was stopped left it.";

  // The lock may be that of a git of the user's: it is named and left alone, as is the reason git gives.
  test("aLockThatIsThereIsNamedAndKept", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    file(ws + "/a.txt", "mine\n");
    const lock = file(ws + "/.git/index.lock", ""), g = await git(), paths = ["a.txt"];
    for (const req of [{ op: "add", paths }, { op: "restore", paths }, COMMIT, PLAIN]) {
      const r = await run(g, req);
      expect(r.exitCode, JSON.stringify(req)).not.toBe(0);
      says(r, ["\n.git/" + LOCKED]);
      expect(existsSync(lock), JSON.stringify(req)).toBeTrue();
    }
    rmSync(lock);
    says(await run(g, PLAIN), [], [LOCKED]); // refused for the changed file, with no lock
  });

  // One git leaves when it has to be killed.
  test("aLockLeftByAKilledGitIsNamed", async () => {
    says(await run(await standIn(SWITCH, "trap '' TERM; : > .git/index.lock; REACHED; while :; do sleep 1; done"), PLAIN), ["Time ran out", LOCKED]);
    expect(locked()).toBeTrue();
  });

  // A linked worktree has its index, and so its lock, in the main one's folder.
  test("theLockOfALinkedWorktreeIsFound", async () => {
    const linked = ws + "/linked";
    here("worktree", "add", "-q", linked, "up");
    const lock = file(ws + "/.git/worktrees/linked/index.lock", "");
    file(linked + "/a.txt", "mine\n");
    says(await run(await gitIn(linked, { sandbox }), { op: "add", paths: ["a.txt"] }), [lock + " is there"]);
  });
  // Its folder there keeps the name that it was made with.
  test("the lock of a linked worktree once named like a hidden file isn't named", async () => {
    const plain = tmp + "/plain", home = dir(tmp, "home");
    here("worktree", "add", "-q", tmp + "/a.key", "up");
    renameSync(tmp + "/a.key", plain);
    here("worktree", "repair", plain);
    file(ws + "/.git/worktrees/a.key/index.lock", "");
    file(plain + "/a.txt", "mine\n");
    says(await (await gitIn(plain, { sandbox: await boxOf(tmp) })).run({ op: "add", paths: ["a.txt"] }, policyFor(plain, home)), ["fatal: (a line about a file hidden from the agent)",
      "A lock of git's in a place hidden from the agent is there: another git is running", "Another git process seems to be running"], ["a.key"]);
    // The user, who may delete it, reads where it is.
    const lock = "/w/.git/worktrees/a.key/index.lock", there: Repository = { head: async () => null, lock: async () => lock, clone: async () => "unknown", commit: async () => null, branch: async () => null };
    const c = new GitClosing("switch", 1000, there, policyFor(plain, home));
    c.switchesTo("up");
    c.begins();
    const l = await c.stopped(there, true);
    expect(l.user).toContain(lock + " is there");
    expect(l.agent).not.toContain("a.key");
    expect(l.agent).toContain("A lock of git's");
  });

  // ---- Failures that aren't refusals ----

  const HALF = "HEAD is on work, and files may be half changed";

  // Only git's own refusal says that nothing changed: with HEAD locked it fails when all files are changed.
  test("anUpdateThatFailsAfterTheCheckoutDoesntSayNothingWasSwitched", async () => {
    const old = here("rev-parse", "up"), lock = file(ws + "/.git/HEAD.lock", ""), r = await run(await git(), UPDATE);
    expect(r.exitCode).toBe(128);
    expect(read("a.txt"), "the files are changed").toBe("new\n");
    says(r, [HALF, "up was left at " + old.slice(0, 12)], ["nothing was switched"]);
    rmSync(lock);
    expect(here("rev-parse", "up")).toBe(old);
  });

  test("aPlainSwitchThatFailsAfterTheCheckoutSaysSo", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    file(ws + "/.git/HEAD.lock", "");
    const r = await run(await git(), PLAIN);
    expect([r.exitCode, read("a.txt")]).toEqual([128, "new\n"]);
    says(r, [HALF]);
  });

  test("aFastForwardThatFailsAfterTheFilesChangedSaysSo", async () => {
    here("switch", "-q", "up");
    const old = short("up");
    file(ws + "/.git/HEAD.lock", "");
    const r = await run(await git(), UPDATE);
    expect([r.exitCode, read("a.txt")]).toEqual([128, "new\n"]);
    says(r, ["HEAD is on up, and files may be half changed", "up was left at " + old]);
  });

  // A merge ends with 1 for a refusal and for a file it couldn't replace alike.
  test("aFastForwardThatFailsHalfwayIsToldFromARefusal", async () => {
    here("switch", "-q", "up");
    says(await run(await standIn(MERGE, "echo half > a.txt; exit 1"), UPDATE), ["files may be half changed"]);
    const r = await run(await git(), UPDATE);
    expect(r.exitCode).toBe(1);
    says(r, ["Aborting"], ["half changed"]);
  });

  // git says these before it touches a file.
  test("aSwitchThatNeverBeganRaisesNoDoubt", async () => {
    here("worktree", "add", "-q", tmp + "/linked", "up");
    const g = await git();
    for (const branch of ["nope", "up"]) {
      const r = await run(g, { op: "switch", branch });
      expect(r.exitCode).toBe(128);
      says(r, [], ["half changed", "HEAD is"]);
    }
  });

  // git ends with 255 for an ordinary error too; the shell and bubblewrap give 128 and the signal's number.
  test("onlyASignalsExitCodeIsOne", () => {
    for (const exitCode of [-1, 0, 1, 128, 129, 193, 255]) expect(killed({ exitCode }), `exit ${exitCode}`).toBeFalse();
    for (const exitCode of [130, 137, 143, 192]) expect(killed({ exitCode }), `exit ${exitCode}`).toBeTrue();
  });

  // ---- A switch that can't be started ----

  // The original finds only at the switch that so many filter drivers make too many arguments, and moves the branch back; here they are refused before anything
  // moves.
  test("anUpdateWithTooManyArgumentsMovesTheBranchBack", async () => {
    const old = here("rev-parse", "up");
    file(ws + "/.git/config", read(".git/config") + Array.from({ length: 520 }, (_, i) => `[filter "f${i}"]\n\tclean = cat\n`).join(""));
    expect((await failure(async () => run(await git(), UPDATE))).message).toContain("520 filter drivers");
    expect(here("rev-parse", "up")).toBe(old);
  });

  test("anUpdateWhoseGitCantBeStartedMovesTheBranchBack", async () => {
    const old = here("rev-parse", "up");
    let failed = false;
    const g = await git({ runner: r => { r.beforeStart = () => { if (!failed && !upHolds(old)) { failed = true; throw new Error("no memory"); } }; } });
    const { message } = await failure(() => run(g, UPDATE));
    expect(failed).toBeTrue();
    expect(message).toContain("cannot start git: no memory");
    expect(here("rev-parse", "up")).toBe(old);
    expect(message).toContain("up was left at " + old.slice(0, 12));
  });

  // ---- Refusals ----

  const branches = (): string => here("for-each-ref", "refs/heads"), status = (): string => here("status", "--porcelain");
  async function refusedAsItWas(g: GitOperations, req: Fields, nothingSwitched: boolean, what: string): Promise<void> {
    const state = (): string[] => [status(), HEAD(), branches(), read("a.txt")], before = state(), r = await run(g, req);
    expect(r.exitCode, what).not.toBe(0);
    expect(state(), what).toEqual(before);
    expect(r.output, what).not.toContain("half changed");
    expect(r.output.includes("; nothing was switched."), `${what}: ${r.output}`).toBe(nothingSwitched);
  }
  const WORK = { ...UPDATE, branch: "work" };

  // In the middle of the user's merge git refuses before it touches a file. To say that files may be half changed would send the agent to repair what the user
  // is at.
  test("aRefusalInTheMiddleOfAnotherCommandRaisesNoDoubt", async () => {
    here("switch", "-q", "-c", "side");
    commit("a.txt", "side\n");
    here("switch", "-q", "work");
    commit("a.txt", "work\n");
    // What the current branch would be moved to.
    here("update-ref", "refs/remotes/origin/work", here("commit-tree", "origin/up^{tree}", "-p", "HEAD", "-m", "ahead"));
    follows("work");
    const g = await git();
    for (const begun of ["merge", "cherry-pick", "rebase"]) {
      expect(tryGit(ws, [begun, "side"]).code, begun).not.toBe(0);
      expect(status(), begun).toMatch(/^(AA|UU) a\.txt/m);
      for (const resolved of [false, true]) {
        if (resolved) {
          file(ws + "/a.txt", "both\n");
          here("add", "a.txt");
        }
        const what = begun + (resolved ? " resolved" : "");
        await refusedAsItWas(g, PLAIN, false, what + " plain");
        await refusedAsItWas(g, UPDATE, true, what + " update");
        // In a rebase HEAD is on no branch, so this is a switch then.
        await refusedAsItWas(g, WORK, begun === "rebase", what + " current");
      }
      here(begun, "--abort");
    }
  });

  // A conflict without a command in the middle, such as a stash leaves.
  test("aRefusalForUnmergedFilesRaisesNoDoubt", async () => {
    const old = here("rev-parse", "HEAD:a.txt");
    here("update-index", "--force-remove", "a.txt");
    expect(tryGit(ws, ["update-index", "--index-info"], [1, 2, 3].map(n => `100644 ${old} ${n}\ta.txt\n`).join("")).code).toBe(0);
    here("update-ref", "refs/remotes/origin/work", "origin/up");
    follows("work");
    const g = await git();
    await refusedAsItWas(g, PLAIN, false, "plain");
    await refusedAsItWas(g, UPDATE, true, "update");
    await refusedAsItWas(g, WORK, false, "current");
  });

  // git takes this lock before it changes a file, so with it there nothing was switched.
  test("anUpdateRefusedForALockSaysNothingWasSwitched", async () => {
    file(ws + "/.git/index.lock", "");
    const g = await git();
    await refusedAsItWas(g, UPDATE, true, "update");
    says(await run(g, UPDATE), [LOCKED]);
  });

  // git prints names as they are, so only its first line can be told to be its own.
  test("aFileNameCantPassForARefusal", async () => {
    here("switch", "-q", "up");
    const d = dir(ws, "d"), named = d + "/x\nAborting\nfatal: invalid reference: y";
    file(named, "old\n");
    here("add", "d");
    here("commit", "-q", "-m", "named");
    const at = here("rev-parse", "HEAD");
    file(named, "new\n");
    file(ws + "/a.txt", "new\n");
    here("commit", "-q", "-am", "next");
    here("update-ref", "refs/remotes/origin/up", "HEAD");
    here("reset", "-q", "--hard", at);
    const { mode } = statSync(d);
    chmodSync(d, 0o555);
    try {
      let writable = true;
      try { accessSync(d, constants.W_OK); } catch { writable = false; }
      if (writable) return; // root may write everywhere
      const r = await run(await git(), UPDATE);
      expect(r.exitCode).toBe(1);
      expect(read("a.txt"), "another file is changed").toBe("new\n");
      says(r, ["\nAborting\n", "HEAD is on up, and files may be half changed"]);
    } finally { chmodSync(d, mode); }
  });

  // What counts is git's first line, after what a merge says it is about to do.
  test("onlyTheFirstLineTellsARefusal", () => {
    const c = new GitClosing("pull", 1000, { head: async () => null, lock: async () => null, clone: async () => "unknown", commit: async () => null, branch: async () => null }, () => false);
    c.movesTo("0".repeat(40));
    const failed = (full: string) => ({ exitCode: 128, full, timedOut: false }), merging = "Updating 1a2b3c4..5d6e7f8\n",
      local = "error: Your local changes to the following files would be overwritten by merge:\n\ta\nAborting\n";
    for (const refusal of [
      local, merging + local, local + merging,
      "error: The following untracked working tree files would be removed by merge:\n\ta\nAborting\n",
      "error: Updating the following directories would lose untracked files in them:\n\ta\n",
      "error: Merging is not possible because you have unmerged files.\n",
      "hint: Diverging branches can't be fast-forwarded, you need to either:\nhint:\nfatal: Not possible to fast-forward, aborting.\n",
      "fatal: You have not concluded your cherry-pick (CHERRY_PICK_HEAD exists).\n",
      "error: Unable to create '/w/.git/index.lock': File exists.\n",
    ]) expect(c.inDoubt(failed(refusal)), refusal).toBeFalse();
    for (const other of [
      "", merging, "error: unable to unlink old 'x\n" + local, "warning: in the working copy of 'x\n" + local,
      merging + "error: unable to unlink old 'x\nAborting\n", "a.txt: needs merge\n" + local,
      "fatal: update_ref failed for ref 'HEAD': cannot lock ref 'HEAD': Unable to create '/w/.git/HEAD.lock': File exists.\n",
    ]) expect(c.inDoubt(failed(other)), other).toBeTrue();
  });

  // ---- The time a step that changes files gets ----

  /** Shorter than the default of 60 s, and enough for the lists of files, which share one time that really passes. */
  const HALF_A_MINUTE = 30_000, SETTINGS = "--name-only --list";
  /** What each command was given, in order; every one may end, however short its time. */
  class Times {
    #given: [command: readonly string[], ms: number][] = [];
    waiting: Waiting = (ended, args, ms) => { this.#given.push([args, ms]); return within(ended, 60_000); };
    clear(): void { this.#given = []; }
    of(command: string): number[] {
      const found = this.#given.filter(([args]) => holds(args, command)).map(([, ms]) => ms);
      if (found.length === 0) throw new Error(command + " never ran");
      return found;
    }
  }
  const well = async (g: GitOperations, req: Fields): Promise<void> => { const r = await run(g, req); expect(r.exitCode, r.output).toBe(0); };

  // A checkout that is cut short leaves files half changed, so a short timeoutMs is for what comes before it.
  test("aShortTimeIsntForTheStepThatChangesFiles", async () => {
    const given = new Times(), g = await git({ waiting: given.waiting }), timeoutMs = 1;
    await well(g, { ...UPDATE, timeoutMs });
    expect(given.of(SWITCH)).toEqual([60_000]);
    expect(given.of(SETTINGS).at(-1)).toBe(1);
    given.clear();
    await well(g, { ...PLAIN, branch: "work", timeoutMs });
    expect(given.of(SWITCH)).toEqual([60_000]);
    here("switch", "-q", "up");
    here("reset", "-q", "--hard", "HEAD~");
    given.clear();
    await well(g, { ...UPDATE, timeoutMs });
    expect(given.of(MERGE)).toEqual([60_000]);
    file(ws + "/a.txt", "mine\n");
    given.clear();
    await well(g, { op: "restore", paths: ["a.txt"], timeoutMs: HALF_A_MINUTE });
    expect(given.of("restore --")).toEqual([60_000]);
  });

  test("whatChangesNoFileKeepsTheCallsTime", async () => {
    const given = new Times(), g = await git({ waiting: given.waiting }), o = { paths: ["a.txt"], timeoutMs: HALF_A_MINUTE };
    file(ws + "/a.txt", "mine\n");
    await well(g, { op: "add", ...o });
    expect(given.of("update-index --add")).toEqual([HALF_A_MINUTE]);
    await well(g, { op: "restore", staged: true, ...o });
    expect(given.of("reset -q")).toEqual([HALF_A_MINUTE]);
    here("add", "a.txt");
    await well(g, { ...COMMIT, timeoutMs: HALF_A_MINUTE });
    expect(given.of(COMMITS)).toEqual([HALF_A_MINUTE]);
  });

  test("aLongerTimeCountsAndTheMaximumHolds", async () => {
    const given = new Times();
    await well(await git({ waiting: given.waiting }), { ...PLAIN, timeoutMs: 90_000 });
    expect(given.of(SWITCH)).toEqual([90_000]);
    given.clear();
    await well(await git({ waiting: given.waiting, maxMs: 30_000 }), { ...PLAIN, branch: "work", timeoutMs: 1 });
    expect(given.of(SWITCH)).toEqual([30_000]);
  });

  // However many commands the files need, they share one time; the first lookup alone may still end the call.
  test("allFilesOfARestoreShareTheTime", async () => {
    many("1\n");
    here("add", ".");
    here("commit", "-q", "-m", "files");
    many("2\n");
    const given = new Times();
    await well(await git({ waiting: given.waiting }), { op: "restore", paths: ["."], timeoutMs: HALF_A_MINUTE });
    const [first, second, ...more] = given.of("restore --"), lookups = given.of(SETTINGS);
    expect([first, more]).toEqual([60_000, []]);
    expect(second, "what the first has left").toBeLessThan(60_000);
    expect(lookups.at(-2), "nothing is changed yet").toBe(HALF_A_MINUTE);
    expect(lookups.at(-1), "files are changed").not.toBe(HALF_A_MINUTE);
  });

  // It has a limit all the same, and the line names the one that applied.
  test("theStepStopsAtTheDefaultTime", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    const atMark = outOfTimeAt(reached, a => a.includes("--no-guess"));
    const r = await run(await standIn(SWITCH, STUCK, (ended, args) => atMark(ended, args, 60_000)), { ...PLAIN, timeoutMs: 1 });
    expect(r.timedOut).toBeTrue();
    says(r, ["Time ran out (60000 ms), so git was stopped. HEAD is on work"]);
  });

  // Before it, a short time ends the call, and nothing is changed.
  test("aShortTimeStillEndsWhatComesBefore", async () => {
    here("branch", "-q", "-f", "up", "origin/up");
    const before = branches(), g = await git({ waiting: async (ended, _, ms) => ms > 1 && within(ended, ms) });
    await ranOutOfTime("switch", () => run(g, { ...PLAIN, timeoutMs: 1 }));
    expect([read("a.txt"), branches(), status()]).toEqual(["old\n", before, ""]);
  });
});

// The real git with nothing in its way, stopped after some milliseconds: wherever that hits it, what the call says is what there is, and git can go on.
describe("a real checkout that is stopped at any moment", () => {
  const FILES = 4000, stopped = [0, 5, 10, 15, 20, 30, 40, 60, 80, 120, 200];
  let from = "", to = "";
  beforeEach(() => {
    const blob = here("hash-object", "-w", "a.txt");
    here("switch", "-q", "up");
    expect(tryGit(ws, ["update-index", "--index-info"], Array.from({ length: FILES }, (_, i) => `100644 ${blob}\td${i % 40}/f${i}\n`).join("")).code).toBe(0);
    to = here("commit-tree", here("write-tree"), "-p", "up", "-m", "many");
    here("reset", "-q", "--hard");
    here("switch", "-q", "work");
    here("update-ref", "refs/remotes/origin/up", to);
    from = here("rev-parse", "up");
  });
  /** As it was before the call. A git that finds a lock, or files that another is still writing, fails here. */
  function again(): void {
    here("reset", "-q", "--hard", "work");
    here("switch", "-q", "work");
    here("clean", "-q", "-f", "-d", "--", "d*");
    here("branch", "-q", "-f", "up", from);
    here("branch", "-q", "--set-upstream-to=origin/up", "up");
  }
  const switches = (args: readonly string[]): boolean => holds(args, SWITCH);
  /**
   * git makes the lock's file first and notes it for its signal handler after that (tempfile.c, create_tempfile_mode), so one that is asked to end in between
   * leaves it. One moment may hit that. Only a git that went at once was in that gap: after two seconds it was killed, which would be our doing.
   */
  class Stops {
    #gaps = 0;
    /** When it was stopped. */
    at = 0;
    readonly events: Event[] = [];
    /** Asks whether git left its lock, and takes it away where that is git's own doing. @param said what the call told of what git left */
    unlocked(ms: number, said: string): void {
      if (!locked()) return;
      const end = this.events.findLast(e => e.type === "process.completed" && (e.body["timedOut"] === true || e.body["cancelled"] === true)),
        took = end ? Date.parse(end.ts) - this.at : NaN;
      const what = `after ${ms} ms git left its lock; its end took ${took} ms; the call said: ${said}`;
      console.log(what);
      expect(said, what).toContain(".git/index.lock is there: another git is running, or one that was stopped left it.");
      expect(took, what).toBeLessThan(2000);
      expect(++this.#gaps, "more than one moment: " + what).toBe(1);
      rmSync(ws + "/.git/index.lock");
    }
  }

  test("by its time", async () => {
    const ends = new Set<string>(), stops = new Stops();
    for (const ms of stopped) {
      const g = await git({ events: stops.events, waiting: async (ended, args, all) => {
        const inTime = await within(ended, switches(args) ? ms : all);
        if (!inTime) stops.at = Date.now();
        return inTime;
      } });
      const r = await run(g, UPDATE), what = `after ${ms} ms: ${r.output}`;
      const on = HEAD() === "ref: refs/heads/up\n";
      stops.unlocked(ms, r.output);
      expect(here("rev-parse", "up"), what).toBe(on ? to : from);
      if (r.timedOut) says(r, on ? ["HEAD is on up, so the switch was made.", "up is now at " + to.slice(0, 12)]
        : ["HEAD is on work, and files may be half changed", "up was left at " + from.slice(0, 12)]);
      else expect([r.exitCode, on], what).toEqual([0, true]);
      if (on) expect(here("status", "--porcelain"), what).toBe("");
      ends.add(r.timedOut ? on ? "late" : "stopped" : "done");
      again();
    }
    expect(ends, "some were stopped, or this asked nothing").toContain("stopped");
  });

  test("by Esc", async () => {
    const stops = new Stops();
    for (const ms of stopped) {
      const stop = new AbortController(), left: Left[] = [], g = await git({ events: stops.events, waiting: (ended, args, all) => {
        if (switches(args)) setTimeout(() => { stops.at = Date.now(); stop.abort(); }, ms);
        return within(ended, all);
      } });
      const said = await Cancel.by(stop.signal, () => g.run(UPDATE, () => false, null, null, l => { left.push(l); })).then(r => r.output, e => e as Error);
      if (typeof said !== "string") expect(said, `after ${ms} ms`).toBeInstanceOf(Interrupted);
      stops.unlocked(ms, left.map(l => l.user).join("\n"));
      again();
    }
  });
});
