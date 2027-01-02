// Which of git's answers JHarness believes, and what it does with the others: cut, odd, late, failed without a word, or given while .git became another one.
// git runs without the sandbox here (test/support/baregit.ts), and where a test needs an answer that no git gives on demand, it puts one in its place.
import { afterEach, beforeEach, describe, expect, spyOn, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { Interrupted } from "../../src/process/cancel.ts";
import type { Left } from "../../src/process/gitclosing.ts";
import type { GitOperations } from "../../src/process/gitoperations.ts";
import { GitRuns } from "../../src/process/gitruns.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import type { ProcessResult } from "../../src/process/runner.ts";
import { bareGit, type Instead, type Said } from "../support/baregit.ts";
import { commitFile, holds, identity, ok, repository, sh, tryGit } from "../support/git.ts";
import { GitServer } from "../support/gitserver.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";

// Many of these start dozens of gits, each in the sandbox, which takes a slow machine long.
setDefaultTimeout(30_000);
afterEach(cleanUp);
let tmp: string, ws: string;
beforeEach(() => { tmp = temp(); ws = repository(tmp + "/ws"); commitFile(ws, "a.txt"); });
const NONE = (): boolean => false, UNCHECKED = "JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: ";
const here = (...args: string[]): string => sh(ws, ...args);
const says = (words: string, said: Said): Instead => r => holds(r.args, words) ? said : undefined;
/** The message of a call that is refused. */
async function refused(call: () => Promise<unknown>): Promise<string> {
  const r = await call().then(x => ({ x }), (e: unknown) => e);
  if (!(r instanceof OperationException)) throw r instanceof Error ? r : new Error("not refused: " + JSON.stringify(r));
  return r.message;
}
const ADD = { op: "add", paths: ["new.txt"] }, COMMIT = { op: "commit", message: "mine" }, SWITCH = { op: "switch", branch: "up" }, FETCH = { op: "fetch" };
const INDEX = "ls-files -s -z --full-name", HEAD = (): string => here("rev-parse", "HEAD");
/** Runs `f` with a clock that stands at 1,000 until it is set. */
async function clocked(f: (set: (ms: number) => void) => Promise<void>): Promise<void> {
  let at = 1000;
  const clock = spyOn(performance, "now").mockImplementation(() => at);
  try { await f(ms => { at = ms; }); } finally { clock.mockRestore(); }
}

describe("a list of names", () => {
  test("one that was cut, or ends inside a name, stops the commit", async () => {
    file(ws + "/new.txt");
    here("add", "new.txt");
    const before = HEAD(), line = "100644 " + "a".repeat(40) + " 0\tnew.txt";
    for (const said of [{ output: line + "\0", cut: true }, { output: line }, { output: `${line}\0${line.slice(0, 20)}` }]) {
      const b = bareGit(ws, { instead: says(INDEX, said) });
      expect(await refused(() => b.git.run(COMMIT, NONE)), JSON.stringify(said)).toBe(UNCHECKED + "git's list of names ended too early");
      expect([HEAD(), b.ran.some(r => r.work)]).toEqual([before, false]);
    }
  });
  test("as much as may wait is taken, and a byte more is not", async () => {
    const most = GitRuns.maxWaiting, names = Buffer.from("one\0two\0");
    try {
      for (const [max, ok] of [[names.length, true], [names.length - 1, false]] as const) {
        GitRuns.maxWaiting = max;
        const got: string[] = [], all = bareGit(ws, { instead: says(INDEX, { output: names }) }).runs().eachName(n => { got.push(n.toString()); }, ...INDEX.split(" "));
        if (ok) { await all; expect(got).toEqual(["one", "two"]); } else expect(await refused(() => all)).toBe(UNCHECKED + "git lists too many names");
      }
      // What went wrong first is what is told, however much comes after it.
      GitRuns.maxWaiting = 8;
      const pieces = [Buffer.from("one\0"), ...Array.from({ length: 5 }, () => Buffer.alloc(8, "x\0"))];
      const stops = bareGit(ws, { instead: says(INDEX, { pieces }) }).runs().eachName(() => { throw new OperationException("the first name is wrong"); }, ...INDEX.split(" "));
      expect(await refused(() => stops)).toBe("the first name is wrong");
    } finally { GitRuns.maxWaiting = most; }
  });
  test("working through it may take all of a check's time, and no longer", async () => {
    for (const [late, ok] of [[0, true], [1, false]] as const) await clocked(async set => {
      const g = bareGit(ws, { instead: says(INDEX, { output: "one\0two\0" }) }).runs();
      const all = g.eachName(() => { set(1000 + g.checkTime + late); }, ...INDEX.split(" "));
      if (ok) await all; else expect(await refused(() => all)).toBe(UNCHECKED + "git ran out of time");
    });
  });
});

describe("where the repository is", () => {
  test("a folder whose name git can't tell apart from its answer's lines is refused", async () => {
    const odd = repository(tmp + "/two\nlines"), at = dir(odd, "sub");
    file(at + "/new.txt");
    expect(await refused(() => bareGit(at).git.run(ADD, NONE))).toBe(UNCHECKED + "it can't tell the repository's folder");
    expect(sh(odd, "ls-files")).toBe("");
  });
  test("a folder that is called as git's answer where there is none is a repository all the same", async () => {
    const odd = repository(tmp + "/not a git repository"), at = dir(odd, "sub");
    file(at + "/new.txt");
    expect((await bareGit(at).git.run(ADD, NONE)).exitCode).toBe(0);
    expect(sh(odd, "ls-files")).toBe("sub/new.txt");
  });
  test("a .git that became another one while git answered stops the call", async () => {
    const other = repository(tmp + "/other"), own = tmp + "/own.git";
    file(ws + "/new.txt");
    const swap: Instead = r => {
      if (!holds(r.args, "rev-parse --git-dir --git-common-dir") || existsSync(own)) return;
      renameSync(ws + "/.git", own);
      renameSync(other + "/.git", ws + "/.git");
      return { output: ".git\n.git\n" };
    };
    const b = bareGit(ws, { instead: swap });
    expect(await refused(() => b.git.run(ADD, NONE))).toBe("git's own folder isn't the one that was checked any more, so git didn't start; the user looks at .git");
    expect([here("ls-files"), b.ran.some(r => r.work)]).toEqual(["", false]);
  });
  test("a repository outside counts as this folder's when its settings say so, and an answer that failed says nothing", async () => {
    const out = repository(tmp + "/out"), lost = dir(tmp, "lost"), get = "config --local --get core.worktree";
    file(lost + "/.git", `gitdir: ${out}/.git\n`);
    file(lost + "/new.txt");
    const no = `.git leads to ${out}/.git, a repository outside the workspace that doesn't name this folder as its own; git isn't let write there`;
    expect(await refused(() => bareGit(lost).git.run(ADD, NONE))).toBe(no);
    expect(await refused(() => bareGit(lost, { instead: says(get, { exitCode: 128, output: lost + "\n" }) }).git.run(ADD, NONE))).toBe(no);
    sh(out, "config", "core.worktree", lost);
    expect((await bareGit(lost).git.run(ADD, NONE)).exitCode).toBe(0);
  });
  test("its top folder is a whole path or none", async () => {
    const sub = dir(ws, "sub"), top = (said?: Said): Promise<string> => bareGit(sub, said && { instead: says("rev-parse --show-toplevel", said) }).runs().topFolder();
    expect(await top()).toBe(ws);
    for (const said of [{ output: ws + "\n", cut: true }, { output: Buffer.from("/caf\xe9\n", "latin1") }, { output: "sub\n" }, { output: ws }, { output: `${ws}\0/x\n` }, { output: "" }])
      expect(await refused(() => top(said)), JSON.stringify(said)).toBe(UNCHECKED + "it can't tell the repository's folder");
    // Where JHarness gave git the folder itself it doesn't ask for it.
    const b = bareGit(ws), g = b.runs();
    await g.checkFolder(null);
    const before = b.ran.length;
    expect([await g.topFolder(), b.ran.length]).toEqual([ws, before]);
    // It starts no filter, so other settings are no reason to refuse it.
    const from = bareGit(sub).runs();
    await from.checkFolder(null);
    await from.filtersOff(1000);
    here("config", "core.abbrev", "20");
    expect(await from.topFolder()).toBe(ws);
  });
});

describe("repositories inside this one", () => {
  const LINK = ":100644 160000 x";
  /** A repository at this path, with a filter of its own that leaves a file when it runs, and a change that git would ask it about. */
  function inside(path: string, top = ws, mark = tmp + "/ran"): string {
    const at = repository(`${top}/${path}`);
    commitFile(at, "f", "1\n");
    sh(at, "config", "filter.p.clean", `touch '${mark}'; cat`);
    file(at + "/.git/info/attributes", "* filter=p\n");
    file(at + "/f", "2\n");
    // Of another time than the index has for it, so that git reads it.
    utimesSync(at + "/f", 1, 1);
    return mark;
  }
  /** A branch `up` with these in its commit, which the current one doesn't have; what is on the disk stays. */
  function branch(...paths: string[]): void {
    here("--literal-pathspecs", "add", "-f", ...paths);
    here("commit", "-q", "-m", "up");
    here("branch", "up");
    here("reset", "-q", "HEAD~1");
  }

  // git's list has a line and a path by turns, and a path may be any text.
  test("those that the commit to switch to records are found, and git starts no program of theirs", async () => {
    const mark = inside("lib");
    file(`${ws}/${LINK}`);
    branch("lib", LINK);
    const g = bareGit(ws).runs();
    await g.checkFolder(null);
    expect(await g.nested("up")).toEqual(["lib"]);
    renameSync(`${ws}/${LINK}`, tmp + "/away");
    expect(await bareGit(ws).git.run(SWITCH, NONE)).toMatchObject({ exitCode: 0, output: "Switched to branch 'up'\n" });
    expect(existsSync(mark), "a program of the repository inside").toBeFalse();
  });
  test("each is told by its own path, whatever that is", async () => {
    inside(LINK);
    inside("zlib");
    branch(LINK, "zlib");
    const g = bareGit(ws).runs();
    await g.checkFolder(null);
    expect(await g.nested("up")).toEqual([LINK, "zlib"]);
    expect(await g.nested(null), "the index has none").toEqual([]);
  });
  test("a list that can't be read by its turns stops the call", async () => {
    inside("lib");
    branch("lib");
    const head = `:000000 160000 ${"0".repeat(40)} ${"a".repeat(40)} A`, UNREADABLE = UNCHECKED + "git's list of changes can't be read";
    const nested = async (output: string): Promise<unknown> => {
      const g = bareGit(ws, { instead: says("diff-index --cached -R --raw", { output }) }).runs();
      await g.checkFolder(null);
      return g.nested("up");
    };
    expect(await nested(`${head}\0lib\0`)).toEqual(["lib"]);
    for (const odd of [`${head}\0lib\0${head}\0`, `lib\0${head}\0`, `${head}\0lib\0a.txt\0lib\0`, "\0lib\0"]) expect(await refused(() => nested(odd)), JSON.stringify(odd)).toBe(UNREADABLE);
    // For an entry that isn't merged git names what the commit has first.
    expect(await nested(`:160000 000000 ${"a".repeat(40)} ${"0".repeat(40)} U\0lib\0`)).toEqual(["lib"]);
  });

  test("no call starts a program of one that is there", async () => {
    const mark = inside("lib"), URL = "https://git.test/x.git", plain = HEAD();
    branch("lib");
    sh(tmp, "clone", "-q", "--bare", ws, tmp + "/x.git");
    for (const [k, v] of [["remote.origin.url", URL], ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], ["branch.up.remote", "origin"], ["branch.up.merge", "refs/heads/up"]] as const) here("config", k, v);
    const quiet = async (at: string, req: Fields): Promise<string> => {
      const r = await bareGit(at, { far: tmp }).git.run(req, NONE);
      expect([r.exitCode, existsSync(mark)], `${JSON.stringify(req)}: ${r.output}`).toEqual([0, false]);
      return r.output;
    };
    await quiet(ws, FETCH);
    await quiet(ws, SWITCH);
    for (const more of [{}, { rev: "HEAD~1" }, { staged: true }, { stat: true }]) await quiet(ws, { op: "diff", ...more });
    for (const req of [{ op: "status" }, { op: "log" }, { op: "show", rev: "HEAD", stat: true }, { op: "show", rev: "HEAD:" }, { op: "branch" }]) await quiet(ws, req);
    file(ws + "/a.txt", "2\n");
    for (const req of [{ op: "add", paths: ["."] }, { op: "add", paths: ["lib"] }, { op: "restore", staged: true, paths: ["."] }, { op: "restore", paths: ["a.txt"] }, { op: "restore", paths: ["."] }]) await quiet(ws, req);
    file(ws + "/b.txt");
    await quiet(ws, { op: "add", paths: ["b.txt"] });
    await quiet(ws, COMMIT);
    await quiet(ws, { op: "push" });
    await quiet(ws, { op: "switch", branch: "new", create: true });
    // Back to where the remote's branch goes on from, by an update and by a pull.
    here("update-ref", "refs/heads/up", "up~1");
    await quiet(ws, { ...SWITCH, update: true });
    here("update-ref", "HEAD", "up~1");
    here("read-tree", "HEAD");
    renameSync(ws + "/b.txt", tmp + "/b.txt");
    await quiet(ws, { op: "pull" });
    // A first commit, and a pull into a branch that has none.
    for (const first of [COMMIT, { op: "pull", ref: "up" }]) {
      here("symbolic-ref", "HEAD", "refs/heads/first" + String(first["op"]));
      here("read-tree", first === COMMIT ? "up" : "--empty");
      if (first !== COMMIT) for (const f of ["a.txt", "b.txt"]) renameSync(`${ws}/${f}`, `${tmp}/${f}.away`);
      expect(await quiet(ws, first)).not.toBe("");
    }
    expect(HEAD()).not.toBe(plain);
    expect(here("status", "--porcelain"), "git itself looks inside").toContain("lib");
    expect(existsSync(mark)).toBeTrue();
  });
  test("nor does a pull into a branch without a commit, in the sandbox", async () => {
    const s = await GitServer.open();
    try {
      await ok(await s.ops(), { op: "clone", url: s.url(), dir: "b" });
      // The sandbox lets git write in the server's workspace, so the mark is there too.
      const other = s.ws + "/b", none = repository(s.ws + "/none"), mark = inside("lib", none, none + "/ran");
      identity(other);
      sh(none, "config", "remote.origin.url", s.url());
      sh(other, "update-index", "--add", "--cacheinfo", `160000,${sh(none + "/lib", "rev-parse", "HEAD")},lib`);
      sh(other, "commit", "-q", "-m", "link");
      await ok(await s.ops(other), { op: "push", ref: "main" });
      const r = await ok(await s.ops(none), { op: "pull", ref: "main" }, NONE);
      expect([existsSync(mark), existsSync(none + "/README.md")]).toEqual([false, true]);
      expect(r.output).toBe("Already on 'main'\n");
      expect(sh(none, "status", "--porcelain"), "git itself looks inside").not.toBe("");
      expect(existsSync(mark)).toBeTrue();
    } finally { s.close(); }
  });

  test("a file of the commit is none, though a repository is there on the disk", async () => {
    file(ws + "/x");
    file(ws + "/y");
    branch("x", "y");
    for (const f of ["x", "y"]) { renameSync(`${ws}/${f}`, `${tmp}/${f}`); inside(f); }
    const g = bareGit(ws).runs();
    await g.checkFolder(null);
    expect(await g.nested("up")).toEqual([]);
  });
});

describe("a call that goes to the remote first", () => {
  const MOVED = "git's own folder isn't the one that was checked any more, so git didn't start; the user looks at .git";
  let srv: GitServer, mine: string, other: string;
  /** Two clones, and a commit that the remote has and they don't. */
  async function clones(): Promise<void> {
    srv = await GitServer.open();
    const g = await srv.ops();
    for (const name of ["theirs", "mine", "other"]) { await ok(g, { op: "clone", url: srv.url(), dir: name }); identity(`${srv.ws}/${name}`); }
    [mine, other] = [srv.ws + "/mine", srv.ws + "/other"];
    commitFile(srv.ws + "/theirs", "new.txt");
    await ok(await srv.ops(srv.ws + "/theirs"), { op: "push", ref: "main" });
  }
  const at = (repo: string): string[] => [sh(repo, "rev-parse", "HEAD"), sh(repo, "for-each-ref")];
  /** Git in the sandbox, where `then` happens each time that a git with these words has ended. */
  const after = (words: string, then: () => void): Promise<GitOperations> => srv.ops(mine, { runner: r => {
    const real = r.run.bind(r), apart = r.runSeparate.bind(r);
    r.run = async (...a) => { const x = await real(...a); if (holds(a[1], words)) then(); return x; };
    r.runSeparate = async (...a) => { const x = await apart(...a); if (holds(a[1], words)) then(); return x; };
  } });
  const swap = (): void => {
    if (existsSync(srv.ws + "/own")) return;
    renameSync(mine + "/.git", srv.ws + "/own");
    file(mine + "/.git", `gitdir: ${other}/.git\n`);
  };
  const back = (): void => { if (!existsSync(srv.ws + "/own")) return; rmSync(mine + "/.git"); renameSync(srv.ws + "/own", mine + "/.git"); };

  test("a pull merges nothing with other settings than were looked at", async () => {
    await clones();
    try {
      let n = 0;
      const head = at(mine)[0], g = await after("--name-only --list", () => {
        if (!existsSync(mine + "/.git/FETCH_HEAD")) return;
        sh(mine, "config", `filter.f${++n}.smudge`, `touch '${mine}/ran'; cat`);
        file(mine + "/.git/info/attributes", `* filter=f${n}\n`);
      });
      expect(await refused(() => g.run({ op: "pull", ref: "main" }, NONE))).toBe("the repository's settings changed while JHarness looked at it, so git didn't start; run it again");
      expect([n > 0, existsSync(mine + "/ran"), existsSync(mine + "/new.txt"), at(mine)[0]]).toEqual([true, false, false, head]);
    } finally { srv.close(); }
  });
  test("each goes on only in the repository that it began in", async () => {
    await clones();
    try {
      const before = at(other), head = at(mine)[0];
      // While the remote is asked, and after the last look at the settings; and for a fetch and a push before git goes to the remote.
      let lists = 0;
      for (const [req, words, when] of [[{ op: "pull", ref: "main" }, "--no-prune-tags", () => true], [{ op: "pull", ref: "main" }, "--name-only --list", () => existsSync(mine + "/.git/FETCH_HEAD") && ++lists > 2],
        [FETCH, "symbolic-ref --quiet HEAD", () => true], [FETCH, "--name-only --list", () => ++lists > 2], [{ op: "push", ref: "main" }, "symbolic-ref --quiet HEAD", () => true]] as const) {
        lists = 0;
        const what = `${req.op} ${words}`, g = await after(words, () => { if (when()) swap(); });
        expect(await refused(() => g.run(req, NONE)), what).toBe(MOVED);
        expect(existsSync(srv.ws + "/own"), what).toBeTrue();
        back();
        expect([at(other), existsSync(other + "/.git/FETCH_HEAD"), at(mine)[0], existsSync(mine + "/new.txt")], what).toEqual([before, false, head, false]);
      }
      // Nothing of it stays: the next pull does all.
      await ok(await srv.ops(mine), { op: "pull", ref: "main" }, NONE);
      expect(existsSync(mine + "/new.txt")).toBeTrue();
    } finally { srv.close(); }
  });
  test("a pull into a branch without a commit says that files changed, with and without a repository inside", async () => {
    const URL = "https://git.test/x.git";
    sh(tmp, "clone", "-q", "--bare", ws, tmp + "/x.git");
    for (const [name, lib] of [["plain", false], ["inside", true]] as const) {
      const none = repository(`${tmp}/${name}`), left: Left[] = [], pull = (): Promise<ProcessResult> => bareGit(none, { far: tmp }).git.run({ op: "pull", ref: "main" }, NONE, null, null, l => { left.push(l); });
      sh(none, "config", "remote.origin.url", URL);
      if (lib) { const at = repository(none + "/lib"); commitFile(at, "f"); sh(none, "-c", "advice.addEmbeddedRepo=false", "add", "lib"); }
      expect(await pull(), name).toMatchObject({ exitCode: 0, output: lib ? expect.stringContaining("Already on 'main'\n") : "Already on 'main'\n" });
      expect(existsSync(none + "/a.txt"), name).toBeTrue();
      await pull();
      expect(left.map(l => l.files), `${name}: the second has nothing to do`).toEqual([true, false]);
    }
  });
});

describe("an answer that is none", () => {
  test("settings that git can't list are no settings that start nothing", async () => {
    file(ws + "/new.txt");
    const before = here("ls-files");
    for (const exitCode of [1, 128]) {
      expect(await refused(() => bareGit(ws, { instead: says("--name-only --list", { exitCode }) }).git.run(ADD, NONE)), String(exitCode)).toStartWith(`git config failed (exit ${exitCode}): `);
      expect(here("ls-files")).toBe(before);
    }
  });
  test("a remote without fetch lines has none, and one whose lines can't be read stops the call", async () => {
    here("config", "remote.origin.url", "https://git.test/x.git");
    sh(tmp, "clone", "-q", "--bare", ws, tmp + "/x.git");
    const fetch = (said?: Said): Promise<unknown> => bareGit(ws, { far: tmp, ...said && { instead: says("--get-regexp", said) } }).git.run(FETCH, NONE);
    expect(await fetch()).toMatchObject({ exitCode: 0 });
    expect(await refused(() => fetch({ exitCode: 128, output: "fatal: bad config\n" }))).toBe("git config failed (exit 128): fatal: bad config");
    expect(await refused(() => fetch({ timedOut: true }))).toContain("ran out of time");
  });
  test("too many branches to look through stop a fetch", async () => {
    here("config", "remote.origin.url", "https://git.test/x.git");
    expect(await refused(() => bareGit(ws, { instead: says("for-each-ref", { output: "\n", cut: true }) }).git.run(FETCH, NONE))).toBe(UNCHECKED + "there are too many branches in refs/remotes/origin/");
  });
  test("only exit code 1 without a word is a no", async () => {
    here("config", "remote.origin.url", "https://git.test/x.git");
    const push = (said: Said): Promise<string> => refused(() => bareGit(ws, { instead: says("rev-parse --verify --quiet", said) }).git.run({ op: "push", ref: "gone" }, NONE));
    expect(await push({ exitCode: 1 })).toBe("there is no branch or tag gone here to push");
    expect(await push({ exitCode: 128 })).toBe(UNCHECKED + "git ended with exit code 128");
    expect(await push({ exitCode: 1, output: "error: object file is empty\n" })).toBe(UNCHECKED + "error: object file is empty");
    expect(await push({ timedOut: true })).toBe(UNCHECKED + "git ran out of time");
  });
  test("a commit is named by a whole hash and nothing else", async () => {
    here("branch", "up");
    const b = bareGit(ws, { instead: says("rev-parse --verify --quiet refs/heads/up^{commit}", { output: `warning: refname 'up' is ambiguous.\n${HEAD()}\n` }) });
    expect(await refused(() => b.git.run(SWITCH, NONE))).toStartWith(UNCHECKED + "warning: refname 'up' is ambiguous.");
    expect([here("branch", "--show-current"), b.ran.some(r => r.work)]).toEqual(["main", false]);
  });
});

describe("time and the user's stop", () => {
  test("every git is asked to end before it is killed, as it may hold a lock", async () => {
    here("branch", "up");
    here("config", "remote.origin.url", "https://git.test/x.git");
    sh(tmp, "clone", "-q", "--bare", ws, tmp + "/x.git");
    file(ws + "/new.txt");
    const b = bareGit(ws, { far: tmp });
    for (const req of [ADD, COMMIT, { op: "status" }, { op: "log" }, SWITCH, FETCH, { op: "clone", url: "https://git.test/x.git", dir: "new" }]) expect(await b.git.run(req, NONE), req.op).toMatchObject({ exitCode: 0 });
    expect(b.ran.filter(r => !r.askFirst)).toEqual([]);
  });
  test("lookups that share a call's time end with it", async () => {
    for (const late of [0, 1]) await clocked(async set => {
      let n = 0;
      // The settings are listed first, and the next one takes all the time there is.
      const b = bareGit(ws, { instead: r => { if (n > 0 && ++n === 2) set(61_000 + late); else if (holds(r.args, "--name-only --list")) n = 1; } });
      expect(await refused(() => b.git.run({ op: "show", rev: "HEAD" }, NONE))).toBe("git show ran out of time (60000 ms)");
      expect(n, "no git started after that one").toBe(2);
    });
  });
  test("what somebody sets while the commit is made is no reason to doubt what it holds", async () => {
    file(ws + "/new.txt");
    here("add", "new.txt");
    const r = await bareGit(ws, { instead: x => { if (x.work) here("config", "core.abbrev", "20"); } }).git.run(COMMIT, NONE);
    expect(r.exitCode).toBe(0);
    expect(r.output).not.toContain("couldn't all be listed");
  });
  test("a look at what is left that fails is told, and one that the user stops ends the call", async () => {
    here("branch", "up");
    const late = (said: () => Said): Promise<unknown> => bareGit(ws, { instead: r => r.work ? { timedOut: true } : holds(r.args, "symbolic-ref --quiet HEAD") ? said() : undefined }).git.run(SWITCH, NONE);
    const STATUS = "look at api.git({op: \"status\"}) before you go on.\n";
    expect(await late(() => ({ exitCode: 128, output: "fatal: bad\n" }))).toMatchObject({ timedOut: true, output: `Time ran out (60000 ms), so git was stopped. Where HEAD is couldn't be read, and files may be half changed: ${STATUS}` });
    expect(await late(() => ({ output: "refs/heads/main\n" }))).toMatchObject({ output: `Time ran out (60000 ms), so git was stopped. HEAD is on main, and files may be half changed: ${STATUS}` });
    await expect(late(() => { throw new Interrupted("stopped"); })).rejects.toThrow(Interrupted);
  });
});

describe("what a call that ran out of time left", () => {
  const TIME = "Time ran out (60000 ms), so git was stopped. ";
  /** A call whose own git does `first`, and then has no time left. */
  const late = async (req: Fields, first: (cwd: string) => void, more?: Instead): Promise<string> => {
    const b = bareGit(ws, { far: tmp, instead: r => { if (!r.work) return more?.(r); first(r.cwd); return { timedOut: true }; } }), r = await b.git.run(req, NONE);
    expect([r.exitCode, r.timedOut]).toEqual([-1, true]);
    expect(r.output).toStartWith(TIME);
    return r.output.slice(TIME.length).trimEnd();
  };

  test("a commit: whether it was made, by its message and what it is on", async () => {
    file(ws + "/new.txt");
    here("add", "new.txt");
    expect(await late(COMMIT, () => {})).toBe("No commit was made.");
    const other = await late(COMMIT, () => { here("commit", "-q", "-m", "somebody else's"); });
    expect(other).toBe(`HEAD moved to ${HEAD().slice(0, 12)} meanwhile, and that commit isn't known to be this call's: look at api.git({op: "log"}) before you commit again.`);
    const commit = (): void => { here("commit", "-q", "--allow-empty", "-m", "mine"); };
    expect(await late(COMMIT, commit)).toBe(`The commit was made: ${HEAD().slice(0, 12)}.`);
    expect(await late(COMMIT, commit, says("log -1", { output: "no such format\n" })), "an answer without a message tells nothing").toContain("isn't known to be this call's");
  });

  test("a clone: what there is of its folder", async () => {
    sh(tmp, "clone", "-q", "--bare", ws, tmp + "/x.git");
    let n = 0;
    const clone = async (first: (at: string) => void, more?: Instead): Promise<string> => {
      const name = "c" + ++n, r = await late({ op: "clone", url: "https://git.test/x.git", dir: name }, cwd => { first(`${cwd}/${name}`); }, more);
      expect(r).toStartWith(name + " is");
      return r.slice(name.length + 1);
    };
    const made = (at: string): void => { sh(tmp, "clone", "-q", tmp + "/x.git", at); };
    const UNKNOWN = "is there; it may be complete or unfinished: ask the user to look before you clone again.";
    expect(await clone(() => {})).toBe("isn't there: nothing was cloned.");
    // What git wasn't done with stays away from the workspace, and so does what git never makes.
    for (const unfinished of [(at: string): void => { mkdirSync(at); }, (at: string): void => { mkdirSync(at); symlinkSync(ws + "/.git", at + "/.git"); }, (at: string): void => { symlinkSync(ws, at); },
      (at: string): void => { repository(at); }]) {
      expect(await clone(unfinished)).toBe("isn't there: nothing was cloned.");
      expect(existsSync(`${ws}/c${n}`)).toBeFalse();
    }
    expect(await clone(made)).toBe("is there and complete, so the clone was made.");
    expect(await clone(at => { made(at); sh(at, "read-tree", "--empty"); })).toBe("is there with its commits, but not all its files are checked out: ask the user to run git reset --hard in it.");
    for (const words of ["--work-tree=. rev-parse --verify", "--work-tree=. diff-index"]) expect(await clone(made, says(words, { exitCode: 128, output: "fatal: bad\n" })), words).toBe(UNKNOWN);
    expect(await clone(made, says("--work-tree=. rev-parse", { timedOut: true }))).toBe(UNKNOWN);
  });

  test("an update: where its branch is", async () => {
    const from = HEAD();
    commitFile(ws, "b.txt");
    const to = HEAD();
    for (const [k, v] of [["remote.origin.url", "https://git.test/x.git"], ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], ["branch.up.remote", "origin"], ["branch.up.merge", "refs/heads/up"]] as const) here("config", k, v);
    here("update-ref", "refs/remotes/origin/up", to);
    here("branch", "up", from);
    const b = bareGit(ws, { instead: r => r.work && r.args.includes("switch") ? { timedOut: true } : undefined });
    expect((await b.git.run({ ...SWITCH, update: true }, NONE)).output).toContain(`up was left at ${from.slice(0, 12)}`);
    expect(here("rev-parse", "up")).toBe(from);
    expect(await b.runs().branch("up")).toBe(from);
    expect(await b.runs().branch("gone")).toBeNull();
    expect(await bareGit(ws, { instead: says("rev-parse --verify --quiet", { exitCode: 128 }) }).runs().branch("up")).toBeUndefined();
  });

  test("a lock on the index that stays is named, and only when one is there", async () => {
    file(ws + "/new.txt");
    const lock = ws + "/.git/index.lock", fails = (more?: Instead): Instead => r => r.work ? { exitCode: 128, output: "fatal: no\n" } : more?.(r), add = async (i: Instead): Promise<string> => (await bareGit(ws, { instead: i }).git.run(ADD, NONE)).output;
    expect(await add(fails())).toBe("fatal: no\n");
    for (const said of [{ output: "\n" }, { exitCode: 128, output: "a.txt\n" }]) expect(await add(fails(says("rev-parse --git-path index.lock", said))), "an answer that names no lock").toBe("fatal: no\n");
    file(lock);
    expect(await add(fails())).toContain("\n.git/index.lock is there: another git is running, or one that was stopped left it.");
    expect(tryGit(ws, ["add", "new.txt"]).code, "as it says").toBe(128);
  });
});
