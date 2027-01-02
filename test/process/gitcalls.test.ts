// What an api.git call says, asks and leaves, for what git may answer. git runs here without the sandbox (test/support/baregit.ts), so each call takes
// milliseconds; that git is kept in, and what an attacker may write into a repository, have their tests in gitattacks, gitnetwork and gitrounds.
import { afterEach, beforeEach, describe, expect, spyOn, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync, symlinkSync, truncateSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { Executable } from "../../src/process/executables.ts";
import { Interrupted } from "../../src/process/cancel.ts";
import type { Left } from "../../src/process/gitclosing.ts";
import { GitOperations, withoutUserInfo, type Undo } from "../../src/process/gitoperations.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { StillRunning, type ProcessResult } from "../../src/process/runner.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { forges } from "../../src/net/forges.ts";
import { bareGit, PORT, type Bare, type Instead, type Ran, type Said } from "../support/baregit.ts";
import { commitFile, holds, identity, repository, sh, tryGit } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";

// Many of these start dozens of gits, each in the sandbox, which takes a slow machine long.
setDefaultTimeout(30_000);
afterEach(cleanUp);
let tmp: string, ws: string;
beforeEach(() => { tmp = temp(); ws = repository(tmp + "/ws"); });
const NONE = (): boolean => false, KEYS = (p: string): boolean => p.endsWith(".key");
const here = (...args: string[]): string => sh(ws, ...args), read = (p: string): string => readFileSync(`${ws}/${p}`, "utf8");
const setting = (key: string): string => tryGit(ws, ["config", "--get", key]).text.trim();
/** git's answer to the commands that hold these words. */
const says = (words: string, said: Said): Instead => r => holds(r.args, words) ? said : undefined;
const ran = (all: readonly Ran[], words: string): Ran[] => all.filter(r => holds(r.args, words));
const refused = async (call: () => Promise<unknown>): Promise<string> => {
  const r = await call().then(x => ({ x }), (e: unknown) => e);
  if (!(r instanceof OperationException)) throw r instanceof Error ? r : new Error("not refused: " + JSON.stringify(r));
  return r.message;
};
/** Runs `f` with a clock that stands at `from` until it is set. */
async function clocked<T>(from: number, f: (set: (ms: number) => void) => Promise<T>): Promise<T> {
  let at = from;
  const clock = spyOn(performance, "now").mockImplementation(() => at);
  try { return await f(ms => { at = ms; }); } finally { clock.mockRestore(); }
}
const PARTIAL = (remote: string): string => "This is a partial clone, which lacks files that JHarness doesn't let git fetch on its way. The user (not the agent) gets them all, once, with:"
  + ` git config --unset remote.${remote}.partialclonefilter; git fetch --refetch ${remote}\n`;

describe("what git answers", () => {
  test("a partial clone that lacks a file says what the user does, for the remote that has it", async () => {
    const words = `fatal: could not fetch ${"a".repeat(40)} from promisor remote\n`, run = (said: Said): Promise<ProcessResult> => bareGit(ws, { instead: says("log", said) }).git.run({ op: "log" });
    expect((await run({ exitCode: 128, output: words })).output).toBe(words + PARTIAL("origin"));
    expect((await run({ output: words })).output, "a commit's message may say the same").toBe(words);
    // The others have settings too, before and after it.
    for (const s of ["origin.prune", "upstream.promisor", "zzz.prune"]) here("config", "remote." + s, "true");
    here("config", "branch.main.remote", "origin");
    expect((await run({ exitCode: 128, output: words })).output).toBe(words + PARTIAL("upstream"));
  });

  test("a detached HEAD's line is there when git names the commit, and only then", async () => {
    commitFile(ws, "a.txt");
    const branches = async (instead?: Instead): Promise<string> => (await bareGit(ws, instead && { instead }).git.run({ op: "branch" })).output;
    expect(await branches()).toBe("* main\n");
    here("checkout", "-q", "--detach");
    expect(await branches()).toBe(`* (HEAD detached at ${here("rev-parse", "--short", "HEAD")})\n  main\n`);
    for (const said of [{ exitCode: 128, output: "fatal: bad object HEAD\n" }, { output: "warning: something else\nabcdef1\n" }, { exitCode: 1, output: "abcdef1\n" }])
      expect(await branches(says("rev-parse --short HEAD", said)), said.output).toBe("  main\n");
  });

  test("a name that the request gave stays in git's words, also as one side of a range", async () => {
    commitFile(ws, "my.key");
    // As git says for a branch and a tag of one name.
    const words = "warning: refname 'my.key' is ambiguous.\nfatal: bad revision\n", { git } = bareGit(ws, { instead: says("log", { exitCode: 128, output: words }) });
    for (const rev of ["my.key", "my.key..main", "main...my.key", "my.key.."]) expect((await git.run({ op: "log", rev }, KEYS)).output, rev).toBe(words);
    expect((await git.run({ op: "log", rev: "main.." }, KEYS)).output, "one that it didn't give goes").not.toContain("my.key");
  });

  test("a file's text without a line break at its end stays so, and a line of ours starts on its own", async () => {
    commitFile(ws, "a.txt", "no end");
    expect((await bareGit(ws).git.run({ op: "show", rev: "HEAD:a.txt" }, NONE)).output).toBe("no end");
    const words = `fatal: could not fetch ${"a".repeat(40)} from promisor remote`;
    expect((await bareGit(ws, { instead: says("log", { exitCode: 128, output: words }) }).git.run({ op: "log" })).output).toBe(`${words}\n${PARTIAL("origin")}`);
  });

  test("a hidden file stays hidden below a folder whose name has a line break", async () => {
    for (const at of ["two\nlines", "two\nlines/sub", "one/in\nside"]) {
      const top = repository(`${tmp}/${at.split("/")[0]}`), here1 = dir(tmp, at);
      for (const text of ["secret one\n", "secret two\n"]) { file(here1 + "/my.key", text); file(here1 + "/a.txt", text.slice(7)); sh(top, "add", "."); sh(top, "commit", "-q", "-m", "m"); }
      file(here1 + "/my.key", "secret three\n");
      file(here1 + "/a.txt", "three\n");
      // By its place in the workspace, and not by its name alone.
      const { git } = bareGit(here1), hidden = (p: string): boolean => p === "my.key";
      for (const req of [{ op: "status" }, { op: "diff" }, { op: "diff", rev: "HEAD~1" }, { op: "show", rev: "HEAD" }]) {
        const r = await git.run(req, hidden);
        expect([r.exitCode, r.output.includes("a.txt"), /my\.key|secret/.test(r.output)], `${JSON.stringify(at)} ${JSON.stringify(req)}`).toEqual([0, true, false]);
      }
      expect((await git.run({ op: "show", rev: "HEAD:./a.txt" }, hidden)).output).toBe("two\n");
      expect(await refused(() => git.run({ op: "show", rev: "HEAD:./my.key" }, hidden))).toContain("which the file policy hides");
    }
  });

  test("where there is no repository each call ends with git's answer, and a switch before it", async () => {
    const plain = dir(tmp, "plain"), g = bareGit(plain).git, git = tryGit(plain, ["status"]).text, unchecked = "JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: ";
    expect(git).toStartWith("fatal: not a git repository");
    for (const hidden of [null, NONE]) {
      for (const [req, after] of [[{ op: "commit", message: "m" }, ""], [{ op: "switch", branch: "x", create: true }, ""], [{ op: "add", paths: ["a"] }, "Nothing was staged.\n"],
        [{ op: "restore", paths: ["a"] }, "Nothing was restored.\n"], [{ op: "restore", staged: true, paths: ["a"] }, "Nothing was restored.\n"]] as const) {
        const r = await g.run(req, hidden);
        expect([r.exitCode, r.output], JSON.stringify(req)).toEqual([128, git + after]);
      }
      for (const more of [{}, { update: true }]) expect(await refused(() => g.run({ op: "switch", branch: "x", ...more }, hidden))).toBe(unchecked + git.trim());
    }
    // Nobody is asked about an update that can't be looked up, and the others are asked about by their words.
    expect(await refused(() => g.question({ op: "switch", branch: "x", update: true }))).toBe(unchecked + git.trim());
    for (const [req, text] of [[{ op: "switch", branch: "x" }, "git switch x"], [{ op: "switch", branch: "x", create: true }, "git switch -c x"], [{ op: "commit", message: "m" }, 'git commit "m"'],
      [{ op: "add", paths: ["a"] }, "git add a"], [{ op: "restore", paths: ["a"] }, "git restore a"]] as const) expect(await g.summary(req)).toBe(text);
  });

  test("a .git that leads nowhere is said before anyone is asked about files", async () => {
    const lost = dir(tmp, "lost");
    file(lost + "/.git", "gitdir: /nowhere/at/all\n");
    // Each git has its own words for it: that there is no repository at that place, or that the file leads to none.
    const why = tryGit(lost, ["status"]).text.trim();
    expect(why).toStartWith("fatal: ");
    for (const op of ["add", "restore"]) for (const call of ["question", "run"] as const) {
      const b = bareGit(lost);
      expect(await refused(() => b.git[call]({ op, paths: ["a"] })), `${call} ${op}`).toEndWith(": " + why);
      expect(b.ran.some(r => r.work)).toBeFalse();
    }
  });
});

describe("add, restore and commit", () => {
  test("nothing to do is no failure, and no time that ran out", async () => {
    commitFile(ws, "a.txt");
    const g = bareGit(ws).git;
    for (const req of [{ op: "add", paths: ["a.txt"] }, { op: "restore", paths: ["a.txt"] }, { op: "restore", staged: true, paths: ["a.txt"] }])
      for (const hidden of [null, NONE]) expect(await g.run(req, hidden), JSON.stringify(req)).toMatchObject({ exitCode: 0, output: "", timedOut: false });
  });

  test("what an add that git only half takes did", async () => {
    file(ws + "/.gitignore", "*.log\n");
    for (const f of ["x.log", "one", "d/1", "d/2"]) file(`${ws}/${f}`);
    for (const [paths, after] of [[["x.log"], "Nothing was staged."], [["x.log", "one"], "The other 1 file was staged."], [["x.log", "d"], "The other 2 files were staged."]] as const) {
      const r = await bareGit(ws).git.run({ op: "add", paths }, NONE);
      expect([r.exitCode, r.output.trimEnd().split("\n").at(-1)], after).toEqual([1, after]);
      expect(r.output).toStartWith("The following paths are ignored by one of your .gitignore files:\nx.log\n");
    }
  });

  // The user guide: the agent can stage and unstage project configuration, and can't change it on disk.
  test("project configuration is unstaged as any file, and no folder that holds it is restored", async () => {
    for (const f of [".jharness/a", "sub/.jharness/b", "sub/c"]) commitFile(ws, f, "1\n");
    for (const f of [".jharness/a", "sub/.jharness/b", "sub/c"]) file(`${ws}/${f}`, "2\n");
    here("add", "-f", ".");
    for (const f of [".jharness/a", "sub/.jharness/b", "sub/c"]) file(`${ws}/${f}`, "3\n");
    const g = bareGit(ws).git, only = ", JHarness project configuration, which the agent can't change; ";
    for (const [path, at] of [[".", ".jharness/a"], ["sub", "sub/.jharness/b"]] as const)
      expect(await refused(() => g.run({ op: "restore", paths: [path] })), path).toStartWith(`restoring ${path} would change .jharness/ (${at})${only}`);
    expect(await g.run({ op: "restore", staged: true, paths: ["."] })).toMatchObject({ exitCode: 0, output: "" });
    expect(here("diff", "--cached", "--name-only")).toBe("");
    expect(read(".jharness/a"), "on disk it stays").toBe("3\n");
  });

  test("the words of a git that fails are all there is when nothing was done", async () => {
    commitFile(ws, "a.txt");
    file(ws + "/a.txt", "2\n");
    const words = "error: unable to index file 'a.txt'\nfatal: updating files failed\n";
    for (const hidden of [null, NONE]) for (const [req, command] of [[{ op: "add", paths: ["a.txt"] }, "update-index --add"], [{ op: "restore", paths: ["a.txt"] }, "restore --"]] as const)
      expect(await bareGit(ws, { instead: says(command, { exitCode: 128, output: words }) }).git.run(req, hidden), command).toMatchObject({ exitCode: 128, output: words, timedOut: false });
  });

  describe("files that git gets in several groups", () => {
    // Names so long that some hundred are a group, as git's command line has an end. macOS takes a path of a thousand characters.
    const DEEP = Array.from("abc", c => c.repeat(230)).join("/"), ALL = 576, name = (i: number): string => `${DEEP}/${String(i).padStart(4, "0")}`;
    const ADD: Fields = { op: "add", paths: ["."] }, RESTORE: Fields = { op: "restore", paths: ["."] }, UNSTAGE: Fields = { op: "restore", staged: true, paths: ["."] };
    beforeEach(() => {
      fresh("1");
      here("add", ".");
      here("commit", "-q", "-m", "all");
      fresh("2");
    });
    const fresh = (text: string): void => { for (let i = 0; i < ALL; i++) file(`${ws}/${name(i)}`, text + "\n"); };
    const restored = (): number[] => [0, ALL - 1].map(i => Number(read(name(i))));
    /** What git says in place of its `n`th run that does the work, or `between`, before the lookups of that run. */
    const at = (n: number, said: () => Said | undefined | void, between = false): Instead => {
      let works = 0;
      return r => { if (r.work) works++; return (between ? !r.work && works === n - 1 && holds(r.args, "--name-only --list") : r.work && works === n) ? said() : undefined; };
    };
    /** How many files each git got that did the work. */
    const given = (b: Bare): number[] => b.ran.filter(r => r.work).map(r => r.args.length - r.args.lastIndexOf("--") - 1);
    const first = (b: Bare, done: string): string => `The first ${given(b)[0]} files were ${done}.`;

    test("all are done", async () => {
      const b = bareGit(ws);
      expect(await b.git.run(RESTORE, NONE)).toMatchObject({ exitCode: 0, output: "" });
      expect([restored(), given(b).reduce((x, y) => x + y)]).toEqual([[1, 1], ALL]);
      expect(given(b).length, "else the tests below say nothing").toBeGreaterThan(1);
    }, 30_000);
    test("git fails at a later one: its words, then what the earlier ones did", async () => {
      let n = 2;
      for (const [req, done, hidden] of [[RESTORE, "restored", NONE], [ADD, "staged", null], [UNSTAGE, "unstaged", NONE]] as const) {
        const b = bareGit(ws, { instead: at(2, () => ({ exitCode: 128, output: "fatal: the disk is full\n" })) }), r = await b.git.run(req, hidden);
        expect([r.exitCode, r.output], done).toEqual([128, `fatal: the disk is full\n${first(b, done)}\n`]);
        here("add", ".");
        fresh(String(++n));
      }
    }, 30_000);
    test("the settings can't be read, or changed, before a later one", async () => {
      const bad = { exitCode: 3, output: "fatal: bad config line 9\n" }, IGNORED = "The following paths are ignored by one of your .gitignore files:\nx.log\n";
      let b = bareGit(ws, { instead: at(2, () => bad, true) });
      expect(await refused(() => b.git.run(RESTORE, NONE))).toBe(`git config failed (exit 3): fatal: bad config line 9. ${first(b, "restored")}`);
      expect(restored()).toEqual([1, 2]);
      // What the add said before its first group is told too, whichever way a later one fails.
      file(ws + "/.gitignore", "*.log\n");
      file(ws + "/x.log");
      const MORE = { op: "add", paths: [".", "x.log"] };
      fresh("3");
      b = bareGit(ws, { instead: at(2, () => bad, true) });
      const said = await refused(() => b.git.run(MORE, NONE));
      expect(said).toStartWith(`git config failed (exit 3): fatal: bad config line 9. ${first(b, "staged")}\n${IGNORED}`);
      fresh("4");
      b = bareGit(ws, { instead: at(2, () => { here("config", "core.abbrev", "20"); }, true) });
      const r = await b.git.run(MORE, NONE);
      expect([r.exitCode, r.output.startsWith(IGNORED)]).toEqual([1, true]);
      expect(r.output).toEndWith(`the repository's settings changed while JHarness looked at it, so git didn't start; run it again.\n${first(b, "staged")}\n`);
    }, 30_000);
    test("what the agent gets is never longer than any output, however much there was to warn of", async () => {
      const MOST = 30_000, warnings = Array.from({ length: 1000 }, (_, i) => `warning: in the working copy of '${"w".repeat(50)}${i}', LF will be replaced by CRLF\n`);
      /** The first group comes with these, and then `then` has its turn. */
      const warns = (then?: Instead): Instead => { const one = at(1, () => ({ output: warnings.join("") })); return r => { const x = one(r), y = then?.(r); return x ?? y; }; };
      let b = bareGit(ws, { instead: warns(at(2, () => ({ exitCode: 3, output: "fatal: bad config line 9\n" }), true)) });
      const said = await refused(() => b.git.run(ADD, NONE)), own = `git config failed (exit 3): fatal: bad config line 9. ${first(b, "staged")}\n`;
      expect(said).toStartWith(own + "warning: in the working copy of ");
      expect(said, "the end of it, in whole lines").toEndWith(warnings.at(-1)!.trimEnd());
      expect(said.length - own.length).toBeWithin(MOST - 200, MOST + 1);
      for (const [then, ends] of [[at(2, () => ({ exitCode: 128, output: "fatal: the disk is full\n" })), true], [at(2, () => { here("config", "core.abbrev", "20"); }, true), true], [undefined, false]] as const) {
        b = bareGit(ws, { instead: warns(then) });
        const r = await b.git.run(ADD, NONE);
        expect([r.exitCode === 0, r.truncated], r.output.slice(-300)).toEqual([!ends, true]);
        expect(r.output.length).toBeLessThan(MOST + 500);
        expect(r.output).toContain(warnings.at(-1)!);
        expect(r.full, "the log has all of it").toContain(warnings[0]!);
        if (ends) expect(r.output).toEndWith(first(b, "staged") + "\n");
      }
      const line = bareGit(ws, { instead: at(1, () => ({ exitCode: 128, output: "x".repeat(2 * MOST) })) });
      expect((await line.git.run(ADD)).output, "one line that is longer is cut in it").toBe("x".repeat(MOST));
    }, 30_000);
    test("before the first one there is nothing to tell of earlier ones", async () => {
      let lists = 0;
      const changes: Instead = r => { if (holds(r.args, "--name-only --list") && ++lists === 2) here("config", "core.abbrev", "21"); };
      expect(await refused(() => bareGit(ws, { instead: changes }).git.run(RESTORE, NONE))).toBe("the repository's settings changed while JHarness looked at it, so git didn't start; run it again");
      expect(restored()).toEqual([2, 2]);
    }, 30_000);
    test("the time is over between two: the later one doesn't start", async () => {
      await clocked(0, async set => {
        const b = bareGit(ws, { instead: at(1, () => { set(60_000); }) }), r = await b.git.run(RESTORE, NONE);
        expect(r).toMatchObject({ exitCode: -1, timedOut: true });
        expect(r.output).toBe(`Time ran out (60000 ms), so git was stopped. ${given(b)[0]} files were restored for certain, and more may be: look at api.git({op: "status"}) before you go on.\n`);
        expect([restored(), b.ran.filter(x => x.work).length]).toEqual([[1, 2], 1]);
      });
    }, 30_000);
    test("what isn't a refusal ends the call as it is", async () => {
      await expect(bareGit(ws, { instead: at(2, () => { throw new Interrupted("stopped"); }) }).git.run(RESTORE, NONE)).rejects.toThrow(Interrupted);
      fresh("3");
      await expect(bareGit(ws, { instead: at(2, () => { throw new TypeError("a mistake"); }) }).git.run(RESTORE, NONE)).rejects.toThrow(TypeError);
      fresh("4");
      const goesOn = new StillRunning("git", new Promise(() => {}));
      await expect(bareGit(ws, { instead: at(2, () => { throw goesOn; }) }).git.run(RESTORE, NONE), "nobody can say yet what it leaves").rejects.toBe(goesOn);
    }, 30_000);
  });

  test("only files that change are saved for /undo, and what has no copy is told", async () => {
    for (const f of ["same", "small", "large"]) commitFile(ws, f);
    symlinkSync("same", ws + "/link");
    here("add", "link");
    here("commit", "-q", "-m", "link");
    const saves: (readonly string[])[] = [], undo: Undo = { maxFiles: 1000, maxBytes: 2 ** 20, changedSince: () => false, save: f => { saves.push(f); }, settle: () => 1 };
    const restore = async (...paths: string[]): Promise<{ out: string; files: boolean }> => {
      const left: Left[] = [], r = await bareGit(ws).git.run({ op: "restore", paths }, NONE, undo, null, l => { left.push(l); });
      expect(r.exitCode).toBe(0);
      return { out: r.output, files: left[0]!.files };
    };
    expect(await restore("same")).toEqual({ out: "", files: false });
    rmSync(ws + "/link");
    expect(await restore("link")).toEqual({ out: "/undo doesn't remove link, which came back as a link.\n", files: true });
    expect(saves, "there was nothing to save").toEqual([]);
    file(ws + "/small", "2\n");
    expect(await restore("small")).toEqual({ out: "", files: false });
    rmSync(ws + "/link");
    file(ws + "/small", "2\n");
    file(ws + "/large", "");
    truncateSync(ws + "/large", 2 ** 20 + 1);
    const both = await restore("link", "small", "large");
    expect(both.files, "/undo can't bring all of it back").toBeTrue();
    expect(both.out).toContain("/undo can't bring back large: over 1 MB, so it wasn't saved.\n");
    expect(saves.at(-1)).toContain("small");
  });

  test("a commit that fails with something staged has git's words, and one of nothing says so", async () => {
    commitFile(ws, "a.txt");
    const g = bareGit(ws).git, COMMIT = { op: "commit", message: "m" };
    expect(await g.summary(COMMIT, NONE), "no count of nothing").toBe('git commit "m"');
    for (const hidden of [NONE, null]) expect((await g.run(COMMIT, hidden)).exitCode).toBe(1);
    expect((await g.run(COMMIT, NONE)).output).toBe("Nothing is staged, so nothing was committed.\n## main\n");
    file(ws + "/b.txt");
    here("add", "b.txt");
    expect(await g.summary(COMMIT, NONE)).toBe('git commit "m" (1 file)');
    const words = "error: gpg failed to sign the data\n";
    for (const hidden of [NONE, null]) expect((await bareGit(ws, { instead: says("commit", { exitCode: 1, output: words }) }).git.run(COMMIT, hidden)).output).toBe(words);
  });

  // A repository inside this one: git would print a status then, and look into it, so JHarness doesn't start git for nothing.
  test("a commit of nothing for which something is staged meanwhile says why it made none", async () => {
    commitFile(ws, "a.txt");
    commitFile(repository(ws + "/in"), "b.txt");
    here("add", "in");
    here("commit", "-q", "-m", "link");
    const before = here("rev-parse", "HEAD");
    /** What happens when JHarness lists for the second time what is staged. */
    const commit = async (second: () => Said | undefined | void): Promise<ProcessResult> => {
      let lists = 0;
      const b = bareGit(ws, { instead: r => holds(r.args, "diff --cached --name-only") && ++lists === 2 ? second() : undefined }), r = await b.git.run({ op: "commit", message: "m" }, NONE);
      expect([lists, b.ran.some(x => x.args.includes("commit")), here("rev-parse", "HEAD")]).toEqual([2, false, before]);
      return r;
    };
    expect(await commit(() => {})).toMatchObject({ exitCode: 1, timedOut: false, output: "Nothing is staged, so nothing was committed.\n## main\n" });
    expect(await commit(() => ({ exitCode: 128, output: "fatal: index file corrupt\n" })))
      .toMatchObject({ exitCode: 1, timedOut: false, output: "What is staged couldn't be listed, so nothing was committed; run it again.\n" });
    expect(await commit(() => { file(ws + "/new.txt"); here("add", "new.txt"); }))
      .toMatchObject({ exitCode: 1, timedOut: false, output: "What is staged changed while JHarness looked at it, so nothing was committed; run it again.\n" });
  });

  test("a lookup after the work has what is left of the call's time, and a second at least", async () => {
    commitFile(ws, "a.txt");
    for (const [end, left] of [[55_000, 10_000], [64_900, 1000], [70_000, 1000]] as const) await clocked(5000, async set => {
      file(ws + "/a.txt", String(end));
      here("add", "a.txt");
      const b = bareGit(ws, { instead: r => { if (r.work) set(end); } });
      expect((await b.git.run({ op: "commit", message: "m" + end }, NONE)).exitCode).toBe(0);
      const after = b.ran.slice(b.ran.findIndex(r => r.work) + 1).map(r => r.timeoutMs);
      expect(after.length).toBeGreaterThan(0);
      expect([...new Set(after)], String(end)).toEqual([left]);
    });
  });
});

describe("remotes", () => {
  const URL = "https://git.test/x.git", UPSTREAM = { op: "push", setUpstream: true };
  let far: string, seed: string;
  const net = (instead?: Instead, more = {}): ReturnType<typeof bareGit> => bareGit(ws, { far, ...instead && { instead }, ...more });
  beforeEach(() => {
    [far, seed, ws] = [dir(tmp, "far"), repository(tmp + "/seed"), tmp + "/clone"];
    commitFile(seed, "a.txt");
    for (const r of ["x.git", "y.git"]) sh(tmp, "clone", "-q", "--bare", seed, `${far}/${r}`);
    sh(tmp, "clone", "-q", far + "/x.git", ws);
    identity(ws);
    here("config", "remote.origin.url", URL);
  });
  /** A new commit on the remote's main. */
  const theirs = (f: string): string => { commitFile(seed, f); sh(seed, "push", "-q", far + "/x.git", "main"); return sh(seed, "rev-parse", "main"); };

  test("the question names the remote, the branch and where it goes", async () => {
    here("tag", "v1");
    for (const [req, text] of [[{ op: "fetch" }, "git fetch origin"], [{ op: "fetch", ref: "main" }, "git fetch origin main"], [{ op: "pull", ref: "main" }, "git pull origin main"], [{ op: "push" }, "git push origin main"],
      [{ op: "push", ref: "v1" }, "git push origin tag v1"]] as const) expect(await net().git.summary(req)).toBe(`${text} → ${URL}`);
    expect(await net().git.summary({ op: "clone", url: URL, dir: "new" })).toBe(`git clone ${URL} into new`);
  });

  test("a push sets an upstream only for a branch, and only when it is asked to", async () => {
    here("switch", "-q", "-c", "new");
    here("tag", "v1");
    expect((await net().git.run({ op: "push" })).output).toBe(`To ${URL}\n * [new branch]      new -> new\n`);
    expect((await net().git.run({ ...UPSTREAM, ref: "v1" })).output).toBe(`To ${URL}\n * [new tag]         v1 -> v1\n`);
    expect([setting("branch.new.remote"), setting("branch.v1.remote")]).toEqual(["", ""]);
    here("config", "branch.autoSetupRebase", "always");
    const b = net();
    expect((await b.git.run(UPSTREAM)).output).toContain("branch 'new' set up to track 'origin/new'");
    expect(ran(b.ran, "config --local --replace-all"), "git has set it, so JHarness doesn't once more").toEqual([]);
    expect([setting("branch.new.remote"), setting("branch.new.merge"), setting("branch.new.rebase")], "as git's own push --set-upstream sets it").toEqual(["origin", "refs/heads/new", "true"]);
    expect(here("config", "--list")).not.toContain("jharness-");
  });

  test("a push whose upstream can't be set is done all the same, and says why", async () => {
    // The remote's fetch lines bring main alone, so there is no origin/new here to follow.
    here("config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
    here("switch", "-q", "-c", "new");
    const done = `To ${URL}\n * [new branch]      new -> new\n`, up = "branch 'new' set up to track 'origin/new'.\n";
    for (const [said, after] of [[{ timedOut: true }, "git ran out of time"], [{ exitCode: 255, output: "error: could not lock config file .git/config: File exists\n" }, "error: could not lock config file .git/config: File exists"]] as const) {
      const r = await net(says("config --local --replace-all", said)).git.run(UPSTREAM, NONE);
      expect([r.exitCode, r.output]).toEqual([0, `${done}The push is done, but its upstream couldn't be set: ${after}\n`]);
      sh(far + "/x.git", "branch", "-q", "-D", "new");
    }
    expect((await net().git.run(UPSTREAM)).output).toBe(done + up);
    expect([setting("branch.new.remote"), setting("branch.new.merge")]).toEqual(["origin", "refs/heads/new"]);
    await expect(net(r => { if (holds(r.args, "branch --set-upstream-to=origin/new")) throw new Interrupted("stopped"); }).git.run(UPSTREAM), "the user's stop is no upstream that failed").rejects.toThrow(Interrupted);
  });

  test("a pull without a ref follows the current branch's own upstream", async () => {
    // Another branch follows another remote, and its settings come later in the file.
    for (const [k, v] of [["remote.other.url", "https://git.test/y.git"], ["remote.other.fetch", "+refs/heads/*:refs/remotes/other/*"], ["branch.zed.remote", "other"], ["branch.zed.merge", "refs/heads/main"]] as const) here("config", k, v);
    const to = theirs("b.txt");
    expect((await net().git.run({ op: "pull" })).exitCode).toBe(0);
    expect(here("rev-parse", "HEAD")).toBe(to);
    expect(await refused(() => net().git.run({ op: "pull", remote: "other" })), "which is not the other remote's").toContain("git can't tell which one branch to pull into this one");
  });

  test("a list of what was fetched is read up to 64 MB", async () => {
    const to = theirs("b.txt"), at = ws + "/.git/FETCH_HEAD", from = here("rev-parse", "HEAD"), MOST = 64 * 2 ** 20;
    here("fetch", "-q", far + "/x.git", "main");
    const pull = (size: number): Promise<ProcessResult> => net(r => {
      if (!r.work || !r.args.includes("fetch")) return;
      file(at, `${to}\t\tbranch 'main' of ${URL}\n`);
      truncateSync(at, size);
      return {};
    }).git.run({ op: "pull" });
    expect(await refused(() => pull(MOST + 1))).toContain("git can't tell which one branch to pull into this one");
    expect(here("rev-parse", "HEAD")).toBe(from);
    expect((await pull(MOST)).exitCode).toBe(0);
    expect(here("rev-parse", "HEAD")).toBe(to);
  });

  test("git's words name the remote and its URL, never the name that one run has for it", async () => {
    const alias = (r: Ran): string => r.args.find(a => a.startsWith("jharness-"))!;
    for (const op of ["fetch", "push"]) {
      const r = await net(x => x.work && x.args.includes(op) ? { exitCode: 128, output: `fatal: unable to access '${alias(x)}://url': Could not resolve host\nerror: ${alias(x)} did not answer\n` } : undefined).git.run({ op }, NONE);
      expect(r.output, op).toBe(`fatal: unable to access '${URL}': Could not resolve host\nerror: origin did not answer\n`);
    }
    // And what JHarness sets for a remote is set for that name, as git knows the remote by no other then.
    const b = net();
    await b.git.run({ op: "fetch" });
    const f = b.ran.find(r => r.work)!, set = Object.entries(f.env).filter(([k, v]) => k.startsWith("GIT_CONFIG_KEY_") && v.startsWith("remote.")).map(([, v]) => v);
    expect(set).toContain(`remote.${alias(f)}.proxy`);
    expect(set.filter(k => !k.startsWith(`remote.${alias(f)}.`))).toEqual([]);
  });

  test("how certificates are checked is the user's to say, and nobody else's", async () => {
    const asked = async (req: Fields, settings: string): Promise<boolean> => {
      const user = file(tmp + "/gitconfig", settings), b = net(undefined, { user });
      await b.git.run(req);
      return Object.values(b.ran.find(r => r.work)!.env).includes(`http.${URL}.sslVerify`);
    };
    expect(await asked({ op: "fetch" }, ""), "JHarness asks for the check").toBeTrue();
    expect(await asked({ op: "fetch" }, "[http]\n\tsslVerify = false\n"), "the user's own setting stands").toBeFalse();
    expect(await asked({ op: "fetch" }, "[other]\n\tsslVerify = false\n"), "one of another program says nothing of git").toBeTrue();
    expect(await asked({ op: "fetch" }, "[http]\n\tpostBuffer = 1000000\n"), "nor does another setting").toBeTrue();
    expect(await asked({ op: "clone", url: URL, dir: "new" }, ""), "a clone goes by the user's settings alone").toBeFalse();
  });

  test("a refusal of the proxy's port is tried again, and no other failure", async () => {
    for (const [words, runs] of [[`Failed to connect to 127.0.0.1 port ${PORT} after 0 ms: Couldn't connect to server`, 2], [`connect to 127.0.0.1 port ${PORT} failed: Operation not permitted`, 2],
      [`Failed to connect to 127.0.0.1 port ${PORT}1 after 0 ms: Couldn't connect to server`, 1], ["Could not resolve host: git.test", 1]] as const) {
      let n = 0;
      const b = net(r => r.work && ++n === 1 ? { exitCode: 128, output: `fatal: unable to access '${URL}': ${words}\n` } : undefined), r = await b.git.run({ op: "fetch" });
      expect([b.ran.filter(x => x.work).length, r.exitCode], words).toEqual([runs, runs === 2 ? 0 : 128]);
    }
  });

  test("what the installed git reads is asked until it answers, and then no more", async () => {
    here("config", "shiny.program", "x");
    let answer: Said = { exitCode: 1, output: "error: no help here\n" };
    const b = net(says("help -c", { get exitCode() { return answer.exitCode ?? 0; }, get output() { return answer.output ?? ""; } }));
    expect((await b.git.run({ op: "fetch" })).exitCode, "a setting that no git is known to read").toBe(0);
    answer = { output: "core.abbrev\nshiny.program\n" };
    for (let i = 0; i < 2; i++) expect(await refused(() => b.git.run({ op: "fetch" }))).toContain("the repository's own config sets shiny.program");
    expect(ran(b.ran, "help -c")).toHaveLength(2);
  });

  test("a URL that is none, and a path that the host's product has no repository for", async () => {
    const g = bareGit(ws, { tokens: { "github.com/a": "tok-a", "github.com": "tok" } }).git;
    expect(() => g.tokenFor("https://exa mple/x")).toThrow("the remote's URL isn't a valid URL (Illegal character in authority)");
    for (const [url, target] of [["https://github.com/a/b.git", { host: "github.com", owner: "a", repo: "b" }], ["https://github.com/a/b/c", { host: "github.com", owner: "a", repo: null }]] as const)
      expect(g.gitTarget(url), url).toEqual(target);
    expect(g.tokenFor("https://github.com/a/b/c")).toBe("tok-a");
  });

  test("a user name in a remote's URL is refused, and an @ further on isn't one", async () => {
    for (const [url, bad] of [["https://u:pw@git.test/x.git", true], ["https://@git.test/x.git", true], ["https://u@git.test", true], ["https://git.test/a@b/x.git", false], ["https://git.test", false]] as const) {
      here("config", "remote.origin.url", url);
      const r = await net().git.remoteUrl("origin", false, 1000).then(u => u, (e: Error) => e.message);
      if (!bad) expect(r).toBe(url);
      else expect(r, url).toStartWith("remote \"origin\"'s URL has a user name or password in it");
      expect(r).not.toContain("pw");
    }
    for (const [url, shown] of [["https://u:p@h/x", "https://h/x"], ["https://@h/x", "https://h/x"], ["https://h/x@y", "https://h/x@y"], ["u@h", "h"], ["/srv/a@b", "/srv/a@b"], ["://u:p@h/x", "://h/x"], ["https://u:p@h", "https://h"]] as const)
      expect(withoutUserInfo(url), url).toBe(shown);
  });

  describe("pull requests", () => {
    const token = { tokens: { "github.com": "tok" } }, PR = { op: "pr", title: "T", base: "main" };
    beforeEach(() => { here("config", "remote.origin.url", "https://github.com/o/read.git"); });

    test("they go to the repository that a push goes to", async () => {
      here("config", "remote.origin.pushurl", "https://github.com/o/write.git");
      here("switch", "-q", "-c", "work");
      const { git } = bareGit(ws, token);
      expect((await git.pullTarget({ op: "prList" })).repo.path).toEqual(["o", "write"]);
      expect(await git.pullRequest(PR)).toMatchObject({ head: "work", base: "main", repo: { host: "github.com", path: ["o", "write"] } });
      expect(await git.summary(PR)).toBe("GitHub pull request on o/write: work → main: T");
    });
    test("without a branch there is no head to open one from", async () => {
      here("checkout", "-q", "--detach");
      const { git } = bareGit(ws, token), none = "no current branch to open a pull request from; pass \"head\" or switch to a branch";
      expect(await refused(() => git.pullRequest(PR))).toBe(none);
      expect((await git.pullRequest({ ...PR, head: "work" })).head).toBe("work");
      for (const said of [{ exitCode: 128, output: "main\n" }, { output: "warning: odd\nmain\n" }]) expect(await refused(() => bareGit(ws, { ...token, instead: says("rev-parse --abbrev-ref HEAD", said) }).git.pullRequest(PR))).toBe(none);
    });
    test("another call is no pull request", async () => {
      const { git } = bareGit(ws, token);
      for (const op of ["status", "push", "prList"]) await expect(git.pullRequest({ op }), op).rejects.toThrow(RangeError);
      for (const op of ["status", "pr"]) await expect(git.pullTarget({ op }), op).rejects.toThrow(RangeError);
      expect(await refused(() => git.run(PR))).toBe("git pr opens a pull request through GitHub, not git");
    });
  });

  test("a missing or refused token is told for the host that the call went to", async () => {
    here("config", "remote.origin.url", "https://read.test/o/r.git");
    here("config", "remote.origin.pushurl", "https://write.test/o/r.git");
    const failed = { exitCode: 128, output: "", full: "fatal: Authentication failed for 'https://x'\n", truncated: false, fullTruncated: false, timedOut: false, durationMs: 1, unlisted: [] };
    for (const [op, host] of [["fetch", "read.test"], ["pull", "read.test"], ["push", "write.test"]] as const) {
      expect(await bareGit(ws).git.credentialHint({ op }, failed), op).toMatchObject({ target: host + "/o/r", key: null, refused: false });
      for (const [names, where] of [[{}, "the secret"], [{ [host]: "MY_TOKEN" }, "MY_TOKEN"]] as const) {
        const h = (await bareGit(ws, { tokens: { [host]: "tok-123" }, secretNames: names }).git.credentialHint({ op }, failed))!;
        expect(h, op).toMatchObject({ key: host, refused: true });
        expect(h.message).toContain(`was refused with the token in ${where} (git.credentials key "${host}")`);
        expect(h.message).toContain(`puts a new token in ${where} in ~/.jharness/secrets`);
        expect(h.notice).toContain(`the token in ${where} (key "${host}")`);
        expect(JSON.stringify(h)).not.toContain("tok-123");
      }
    }
  });
});

test("only git is taken for git", () => {
  expect(() => new GitOperations({} as never, new Executable("sh", "/bin/sh"), new Workspace(ws), { timeoutMs: 1000, forges: forges() })).toThrow(/^not git: .*\/bin\/sh/);
  expect(existsSync(ws)).toBeTrue();
});
