import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, linkSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { isFile } from "../../src/events/files.ts";
import { kind, type GitOperations } from "../../src/process/gitoperations.ts";
import { HIDDEN_LINE, MESSAGE_CHARS } from "../../src/process/gitwords.ts";
import { NOT_SHOWN } from "../../src/process/namechecks.ts";
import { MAX } from "../../src/process/nestedrepositories.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import type { ProcessResult } from "../../src/process/runner.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { argvs, boxOf, commitFile, gitIn, holds, identity, ok, policyFor, refusal, repository, sh, stub, tryGit, type Setup } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { failure } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(180_000);

let tmp: string, ws: string;
beforeEach(() => { tmp = temp(); ws = repository(tmp + "/repo"); });
const read = (p: string): string => readFileSync(`${ws}/${p}`, "utf8");
const here = (...args: string[]): string => sh(ws, ...args);
const FILE = "100644", LINK = "120000", SWITCH = { op: "switch", branch: "other" }, NONE = "0 " + "0".repeat(40);
const update = (branch: string): Fields => ({ op: "switch", branch, update: true });
/** A remote whose branches are set by hand, as after a fetch. */
function origin(): void {
  here("config", "remote.origin.url", "https://example.invalid/x.git");
  here("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
}
function follows(branch: string, at: string): void {
  here("update-ref", "refs/remotes/origin/" + branch, at);
  here("config", `branch.${branch}.remote`, "origin");
  here("config", `branch.${branch}.merge`, "refs/heads/" + branch);
}
/** Makes a branch of the current commit with what `entries` changes in the index, which then is as it was. */
function branchWith(name: string, entries: () => void): void {
  const index = here("write-tree");
  entries();
  here("branch", "-f", name, here("commit-tree", here("write-tree"), "-p", "HEAD", "-m", name));
  here("read-tree", index);
  tryGit(ws, ["update-index", "-q", "--refresh"]);
}

// Spec 229: a check that gets no answer refuses the call, and a repository nested in this one is never replaced with a file.
describe("GitSwitchChecksTest", () => {
  const UNCHECKED = "couldn't check that .jharness/ stays as it is", CONFIG = "sub/.jharness/settings.json", PLAIN = { op: "switch", branch: "plain" },
    GUESS = { op: "switch", branch: "far" }, UPDATE = update("main");
  let sandbox: Setup["sandbox"];
  beforeEach(async () => {
    sandbox = await boxOf(ws);
    commitFile(ws, "A.java", "class A {}\n");
    commitFile(ws, CONFIG, "{}\n");
  });
  const git = (o: Setup = {}): Promise<GitOperations> => gitIn(ws, { sandbox: sandbox!, ...o });
  const stubbed = (command: string, instead: string, timeoutMs = 60_000): Promise<GitOperations> => git({ exe: stub(ws, command, instead), timeoutMs });

  /** Branch `other` changes the folder's project configuration, and so does main's upstream; `plain` doesn't. */
  function changedElsewhere(): void {
    here("branch", "plain");
    here("switch", "-q", "-c", "other");
    commitFile(ws, CONFIG, "{\"other\": 1}\n");
    origin();
    here("update-ref", "refs/remotes/origin/far", "HEAD");
    here("switch", "-q", "main");
    follows("main", "other");
  }
  const unchanged = (what: string): void => { expect([read(CONFIG), here("symbolic-ref", "HEAD")], what).toEqual(["{}\n", "refs/heads/main"]); };

  test("aCheckThatFailsRefusesTheCall", async () => {
    changedElsewhere();
    const commit = (ref: string): string => `rev-parse --verify --quiet ${ref}^{commit}`;
    for (const [req, command] of [[SWITCH, commit("refs/heads/other")], [SWITCH, commit("HEAD")], [SWITCH, "diff --name-only"], [PLAIN, "ls-files"],
      [GUESS, commit("refs/heads/far")], [GUESS, "remote"],
      [GUESS, commit("refs/remotes/origin/far")], [UPDATE, commit("refs/heads/main")], [UPDATE, "for-each-ref"], [UPDATE, commit("refs/remotes/origin/main")],
        [UPDATE, "diff --name-only"]] as const)
      for (const instead of ["kill -9 $$", "echo broken >&2; exit 1", "echo broken >&2; exit 128"]) {
        const what = `${JSON.stringify(req)} ${command} ${instead}`, said = await refusal(await stubbed(command, instead), req);
        expect(said, what).toContain(UNCHECKED);
        expect(said.includes("broken"), what).toBe(instead.includes("broken"));
        unchanged(what);
      }
  });

  // Where the branch being moved stands decides how it may move.
  test("anUpdateThatCantTellWhereItStandsMovesNothing", async () => {
    here("branch", "behind");
    commitFile(ws, "B.java");
    origin();
    follows("behind", "HEAD");
    const at = here("rev-parse", "behind");
    for (const command of ["symbolic-ref --quiet HEAD", "worktree list --porcelain"]) {
      await refusal(await stubbed(command, "echo broken >&2; exit 1"), update("behind"));
      expect(here("rev-parse", "behind"), command).toBe(at);
    }
  });

  test("aCheckThatRunsOutOfTimeRefusesTheCall", async () => {
    changedElsewhere();
    for (const command of ["rev-parse --verify", "diff --name-only", "ls-files"]) {
      const said = await refusal(await stubbed(command, "exec sleep 60", 3000), PLAIN);
      expect(said).toContain(UNCHECKED);
      expect(said).toContain("time");
      unchanged(command);
    }
  });

  // The call's own timeoutMs is for git's work; the checks before it have JHarness's limit.
  test("theCallsTimeoutIsntTheChecks", async () => {
    changedElsewhere();
    for (const req of [SWITCH, GUESS, UPDATE]) {
      expect(await refusal(await git(), { ...req, timeoutMs: 1 })).toContain(`would change .jharness/ (${CONFIG})`);
      unchanged(JSON.stringify(req));
    }
    file(ws + "/A.java", "class A { }\n");
    expect(await (await git()).summary({ op: "restore", paths: ["A.java"], timeoutMs: 1 })).toContain("discards the changes in 1 file: A.java");
  });

  test("aRestoreThatCantBeCheckedIsRefused", async () => {
    file(`${ws}/${CONFIG}`, "{\"mine\": 1}\n");
    for (const instead of ["kill -9 $$", "echo broken >&2; exit 1"]) expect(await refusal(await stubbed("diff --name-only", instead),
      { op: "restore", paths: ["."] })).toContain(UNCHECKED);
    expect(read(CONFIG)).toBe("{\"mine\": 1}\n");
  });

  // Without a commit the target is compared with an empty tree, but only once git has said that there is none.
  test("aBranchWithoutACommitIsCheckedToo", async () => {
    changedElsewhere();
    here("switch", "-q", "--orphan", "new");
    expect(existsSync(ws + "/sub")).toBeFalse();
    expect(await refusal(await git(), SWITCH)).toContain(CONFIG);
    for (const command of ["hash-object", "diff --name-only"]) expect(await refusal(await stubbed(command, "echo broken >&2; exit 1"), SWITCH),
      command).toContain(UNCHECKED);
    expect(existsSync(ws + "/sub")).toBeFalse();
  });

  test("gitStillAnswersForABranchItDoesntKnow", async () => {
    const r = await (await git()).run({ op: "switch", branch: "nope" });
    expect(r.exitCode).not.toBe(0);
    expect(r.output).toContain("invalid reference: nope");
  });

  // A branch no check found isn't one git may look for elsewhere.
  test("gitDoesntGuessABranchThatWasntChecked", async () => {
    changedElsewhere();
    here("config", "remote.origin.fetch", "+refs/heads/*:refs/kept/*");
    here("update-ref", "refs/kept/far", "other");
    here("update-ref", "-d", "refs/remotes/origin/far");
    expect((await (await git()).run(GUESS)).exitCode).not.toBe(0);
    unchanged("far");
  });

  // ---- A repository nested in this one ----

  function nested(at: string): string {
    const s = `${ws}/${at}`;
    file(s + "/.jharness/settings.json", "{}\n");
    repository(s);
    sh(s, "add", ".");
    sh(s, "commit", "-q", "-m", "nested");
    file(s + "/notes.txt", "not committed\n");
    return s;
  }
  function record(at: string): string {
    const s = nested(at);
    here("add", at);
    here("commit", "-q", "-m", "nested");
    return s;
  }
  const blob = (): string => here("hash-object", "-w", "A.java");
  /** Branch `other`: the current commit without `gone`, with an entry of this mode at `at`. */
  const other = (gone: string | null, mode: string, at: string): void => branchWith("other", () => {
    if (gone !== null) here("update-index", "--force-remove", gone);
    if (at !== "") here("update-index", "--add", "--cacheinfo", `${mode},${blob()},${at}`);
  });
  const kept = (s: string, what: string): void =>
    expect([".jharness/settings.json", "notes.txt"].map(f => readFileSync(`${s}/${f}`, "utf8")), what).toEqual(["{}\n", "not committed\n"]);
  async function refusedToReplace(req: Fields, named: string, s: string, what: string): Promise<void> {
    const head = here("rev-parse", "HEAD"), said = await refusal(await git(), req);
    for (const part of [named, "repository of its own", "ask the user"]) expect(said, what).toContain(part);
    kept(s, what);
    expect(here("rev-parse", "HEAD"), what).toBe(head);
  }

  test("aSwitchDoesntReplaceANestedRepository", async () => {
    const s = nested("dir/nested");
    for (const committed of [false, true]) {
      here("add", "dir/nested");
      if (committed) here("commit", "-q", "-m", "nested");
      for (const at of ["dir/nested", "dir"]) for (const mode of [FILE, LINK]) {
        other("dir/nested", mode, at);
        const what = `${mode} ${at} ${committed ? "committed" : "staged"}`;
        if (committed || at === "dir") { await refusedToReplace(SWITCH, "dir/nested", s, what); continue; }
        // JHarness or git: a file where something else is staged is refused either way.
        try { expect((await (await git()).run(SWITCH)).exitCode, what).not.toBe(0); }
        catch (e) { expect((e as Error).message).toContain("repository of its own"); }
        kept(s, what);
      }
    }
  });

  // Refused in every spelling on every system, though only some file systems take them for one name.
  test("norOneUnderAnotherSpelling", async () => {
    const s = record("dir/nested");
    for (const at of ["dir/NESTED", "DIR", "DIR/nested"]) for (const gone of ["dir/nested", null]) {
      other(gone, FILE, at);
      await refusedToReplace(SWITCH, "dir/nested", s, `${at}${gone === null ? " beside it" : " in its place"}`);
    }
  });

  test("norOneWithAccentsInAnotherSpelling", async () => {
    const composed = "caf\u00e9", decomposed = "cafe\u0301", s = nested("dir/" + composed), c = sh(s, "rev-parse", "HEAD");
    const exactly = (...a: string[]): string => here("-c", "core.precomposeunicode=false", ...a);
    for (const recorded of [composed, decomposed, "CAF\u00c9"].filter(r => existsSync(`${ws}/dir/${r}`))) { // not this folder's name here
      here("read-tree", "HEAD");
      exactly("update-index", "--add", "--cacheinfo", `160000,${c},dir/${recorded}`);
      for (const at of [composed, decomposed, "CAF\u00c9", "CAFE\u0301"]) {
        branchWith("other", () => {
          exactly("update-index", "--force-remove", "dir/" + recorded);
          exactly("update-index", "--add", "--cacheinfo", `${FILE},${blob()},dir/${at}`);
        });
        for (const precompose of ["true", "false"]) {
          here("config", "core.precomposeunicode", precompose);
          expect(await refusal(await git(), SWITCH), at).toContain("repository of its own");
          kept(s, at);
        }
      }
    }
  });

  // What the target has below the folder takes the place of what the nested repository has there.
  test("norAFolderOfANestedRepository", async () => {
    const s = nested("dir/nested"), deep = file(s + "/lib/deep.txt", "mine\n");
    here("add", "dir/nested");
    here("commit", "-q", "-m", "nested");
    // Refused whether or not a folder stands there.
    for (const mode of [FILE, LINK]) for (const at of ["dir/nested/lib", "DIR/nested/LIB", "dir/nested/none/more.txt"]) {
      other("dir/nested", mode, at);
      await refusedToReplace(SWITCH, "dir/nested", s, `${mode} ${at}`);
      expect(readFileSync(deep, "utf8")).toBe("mine\n");
    }
  });

  // The whole repository counts, as a switch changes all of it, wherever in it the workspace is.
  test("norOneSeenFromAFolderOfTheRepository", async () => {
    const s = record("dir/nested");
    other("dir/nested", FILE, "dir/nested");
    for (const folder of ["dir", "sub"]) {
      const said = await refusal(await gitIn(`${ws}/${folder}`, { sandbox: sandbox! }), SWITCH);
      expect(said).toContain("dir/nested");
      expect(said).toContain("repository of its own");
      kept(s, folder);
    }
  });

  // With its data in the outer repository, or without its .git, the folder holds what git can't bring back.
  test("norOneWithoutItsOwnGitFolder", async () => {
    const s = nested("nested");
    file(ws + "/.gitmodules", "[submodule \"n\"]\n\tpath = nested\n\turl = ./n\n\tignore = all\n");
    here("add", "nested", ".gitmodules");
    here("commit", "-q", "-m", "nested");
    here("config", "submodule.n.url", "n");
    here("submodule", "absorbgitdirs");
    expect(isFile(s + "/.git")).toBeTrue();
    other("nested", FILE, "nested");
    await refusedToReplace(SWITCH, "nested", s, "absorbed");
    rmSync(s + "/.git");
    await refusedToReplace(SWITCH, "nested", s, "without .git");
  });

  // What git does without losing anything stays allowed.
  test("aNestedRepositoryThatIsOnlyForgottenStays", async () => {
    const s = record("nested"), moved = sh(s, "commit-tree", "HEAD^{tree}", "-m", "moved");
    for (const to of ["gone", "unchanged", "moved"]) {
      if (to === "gone") other("nested", FILE, "");
      else if (to === "unchanged") other(null, FILE, "nestedToo/more.txt");
      else branchWith("other", () => { here("update-index", "--cacheinfo", `160000,${moved},nested`); });
      await ok(await git(), SWITCH);
      kept(s, to);
      here("switch", "-q", "-f", "main");
    }
    // Nothing in the folder: a submodule that was never fetched.
    here("rm", "-q", "-r", "-f", "--cached", "nested");
    here("update-index", "--add", "--cacheinfo", `160000,${sh(s, "rev-parse", "HEAD")},empty`);
    here("commit", "-q", "-m", "empty");
    dir(ws, "empty");
    other("empty", FILE, "empty");
    await ok(await git(), SWITCH);
    expect(isFile(ws + "/empty")).toBeTrue();
  });

  test("anUpdateDoesntReplaceANestedRepository", async () => {
    const s = nested("nested");
    dir(s, "lib/deep");
    here("add", "nested");
    here("commit", "-q", "-m", "nested");
    origin();
    here("branch", "behind");
    for (const at of ["nested", "nested/lib"]) {
      other("nested", FILE, at);
      for (const b of ["main", "behind"]) {
        follows(b, "other");
        await refusedToReplace(update(b), "nested", s, `${b} ${at}`);
      }
    }
  });

  /** Adds entries to the index, each "MODE HASH<TAB>path" in ISO-8859-1, so that a name may be any bytes. */
  const index = (entries: string[]): void =>
    { expect(tryGit(ws, ["update-index", "-z", "--index-info"], Buffer.from(entries.join("\0") + "\0", "latin1")).code).toBe(0); };
  const otherWith = (entries: string[]): void => branchWith("other", () => index(entries));

  // The names a target adds are read as they come, so their number is no reason to refuse.
  test("aSwitchThatAddsVeryManyFilesRuns", async () => {
    const b = blob(), many = Array.from({ length: 20_000 }, (_, i) => `${FILE} ${b}\tmodules/module${i % 40}/src/main/java/org/example/File${i}.java`);
    otherWith(many);
    await ok(await git(), SWITCH);
    expect(isFile(ws + "/modules/module39/src/main/java/org/example/File19999.java")).toBeTrue();
    // Beside a nested repository too, and one of the last names still counts.
    here("switch", "-q", "main");
    const s = record("nested");
    otherWith(many);
    await ok(await git(), SWITCH);
    here("switch", "-q", "-f", "main");
    otherWith([...many, NONE + "\tnested", `${FILE} ${b}\tnested/notes.txt/x`]);
    await refusedToReplace(SWITCH, "nested", s, "after many");
  });

  test("moreNestedRepositoriesThanCanBeCheckedRefuseTheSwitch", async () => {
    here("branch", "plain");
    const c = here("rev-parse", "HEAD");
    index(Array.from({ length: MAX + 1 }, (_, i) => `160000 ${c}\tnested/n${i}`));
    const said = await refusal(await git(), PLAIN);
    expect(said).toContain("too many");
    expect(said).toContain("ask the user");
    expect(here("symbolic-ref", "HEAD")).toBe("refs/heads/main");
  });

  // A name that isn't UTF-8 may be any name where it can't be read, and is itself nowhere else.
  test("namesThatCantBeReadAreComparedToo", async () => {
    const s = record("dir/nested"), b = blob();
    for (const at of ["dir/n\u00e9sted", "d\u00efr", "d\u00efr/nested/x", "dir/nested/\u00e9"]) {
      otherWith([NONE + "\tdir/nested", `${FILE} ${b}\t${at}`]);
      await refusedToReplace(SWITCH, "dir/nested", s, at);
    }
    otherWith([`${FILE} ${b}\tdocs/\u00e9`, `${FILE} ${b}\tdir/other/\u00e9`]);
    // Not JHarness's to refuse; macOS has no such names, and git says so.
    await (await git()).run(SWITCH);
    kept(s, "elsewhere");
    here("switch", "-q", "-f", "main");
    // One recorded under such a name: no path can be made of it, so its folder counts as having files.
    here("rm", "-q", "--cached", "dir/nested");
    index([`160000 ${sh(s, "rev-parse", "HEAD")}\tdir/n\u00e9`]);
    here("commit", "-q", "-m", "a name that can't be read");
    otherWith([`${FILE} ${b}\tdir/any`]);
    expect(await refusal(await git(), SWITCH)).toContain("repository of its own");
  });

  // What is compared with what a nested repository holds is checked as the rest is.
  test("aListOfNamesThatFailsOrIsCutRefusesTheCall", async () => {
    const s = record("nested");
    here("branch", "plain");
    for (const command of ["ls-files", "rev-parse --show-toplevel", "diff --cached"])
      for (const instead of ["kill -9 $$", "echo broken >&2; exit 1", "printf 'half a name'; exit 0", "exec sleep 60"]) {
        const what = `${command} ${instead}`, timeoutMs = instead.includes("sleep") ? 3000 : 60_000;
        // In the repository's own folder JHarness knows where that is; below it git is asked.
        const g = command.includes("toplevel") ? await gitIn(dir(ws, "low"), { sandbox: sandbox!, exe: stub(ws, command, instead), timeoutMs }) : await stubbed(command, instead, timeoutMs);
        expect(await refusal(g, PLAIN), what).toContain(UNCHECKED);
        kept(s, what);
        expect(here("symbolic-ref", "HEAD"), what).toBe("refs/heads/main");
      }
  });

  // ---- A branch made from a remote one ----

  // What git makes the branch from is the ref that was checked, whatever its own search would find.
  test("aBranchIsMadeFromTheRemoteOneThatWasChecked", async () => {
    changedElsewhere();
    here("update-ref", "refs/remotes/origin/fine", "plain");
    await ok(await git(), { op: "switch", branch: "fine" });
    expect([here("symbolic-ref", "HEAD"), here("for-each-ref", "--format=%(upstream)", "refs/heads/fine")]).toEqual(["refs/heads/fine",
      "refs/remotes/origin/fine"]);
    here("switch", "-q", "main");
    // Checked under refs/remotes/old, while git's search follows origin's own setting to another commit.
    here("config", "remote.origin.fetch", "+refs/heads/*:refs/kept/*");
    here("update-ref", "-d", "refs/remotes/origin/far");
    here("update-ref", "refs/kept/far", "other");
    here("config", "remote.old.url", "https://example.invalid/y.git");
    here("update-ref", "refs/remotes/old/far", "plain");
    await (await git()).run(GUESS);
    expect(read(CONFIG)).toBe("{}\n");
  });

  test("aBranchOnSeveralRemotesIsMadeOnlyFromTheDefaultOne", async () => {
    changedElsewhere();
    here("config", "remote.second.url", "https://example.invalid/y.git");
    here("config", "remote.second.fetch", "+refs/heads/*:refs/remotes/second/*");
    for (const r of ["origin", "second"]) here("update-ref", `refs/remotes/${r}/both`, "plain");
    const both = { op: "switch", branch: "both" };
    expect(await refusal(await git(), both)).toContain("matched multiple (2) remote tracking branches (origin, second)");
    unchanged("both");
    here("config", "checkout.defaultRemote", "second");
    await ok(await git(), both);
    expect(here("for-each-ref", "--format=%(upstream)", "refs/heads/both")).toBe("refs/remotes/second/both");
  });

  // ---- Hidden names (spec 233) ----

  /** What the file policy hides here: all of `vault`, and files with "secret" in their name. */
  const hides = (p: string): boolean => p === "vault" || p.startsWith("vault/") || p.includes("secret");
  async function refusalWithoutNames(g: GitOperations, req: Fields, what: string): Promise<string> {
    const said = await refusal(g, req, hides);
    expect(said, what).not.toMatch(/vault|secret/);
    return said;
  }
  /** What a call answers, a refusal too, once nothing hidden is in it. */
  async function answerWithoutNames(g: GitOperations, req: Fields, what: string): Promise<string> {
    let said: string;
    try { said = (await g.run(req, hides)).full; }
    catch (e) { if (!(e instanceof OperationException)) throw e; said = e.message; }
    expect(said, what).not.toMatch(/vault|secret/);
    return said;
  }
  const RESTORE = { op: "restore", paths: ["."] };

  test("aRefusalNamesAProjectFileOnlyWhenTheAgentMaySeeIt", async () => {
    for (const [n, f] of ["vault/.jharness/settings.json", "sub/.jharness/secret.txt",
      // git ends each name with a NUL: a line of this one alone would look like a file the agent may see.
      "vault/.a\n.jharness/x.json"].entries()) {
      commitFile(ws, f, "{}\n");
      here("switch", "-q", "-c", "other" + n);
      commitFile(ws, f, "{\"other\": 1}\n");
      here("switch", "-q", "main");
      expect(await refusalWithoutNames(await git(), { op: "switch", branch: "other" + n }, f)).toContain("would change .jharness/ (a file hidden from the agent)");
      file(`${ws}/${f}`, "{\"mine\": 1}\n");
      expect(await refusalWithoutNames(await git(), RESTORE, f)).toContain("would change .jharness/ (a file hidden from the agent)");
      here("restore", ".");
    }
    changedElsewhere();
    expect(await refusalWithoutNames(await git(), SWITCH, "one it may see")).toContain("would change .jharness/ (sub/.jharness/settings.json)");
  });

  test("aRefusalNamesANestedRepositoryOnlyWhenTheAgentMaySeeIt", async () => {
    for (const at of ["vault/repo", "dir/nested"]) {
      const s = record(at), hidden = at.startsWith("vault");
      other(at, FILE, at);
      const said = hidden ? await refusalWithoutNames(await git(), SWITCH, at) : await refusal(await git(), SWITCH, hides);
      expect(said).toContain((hidden ? "the place of a folder hidden from the agent" : "dir/nested/") + ", a repository of its own");
      kept(s, at);
    }
  });

  /** Makes `plain` differ from main by one file, with a repository in both. */
  function plainBeside(at: string): string {
    const s = record(at);
    here("branch", "-f", "plain");
    here("switch", "-q", "plain");
    commitFile(ws, "Plain.java", "class Plain {}\n");
    return s;
  }
  // git's own words about a check that failed may name any file, and the names it had listed come before them.
  test("aFailedChecksMessageNamesNoHiddenFile", async () => {
    changedElsewhere();
    const fails = "printf 'vault/.jharness/x\\000.secret\\000'; echo 'error: open(\"vault/x\"): Permission denied' >&2; echo 'fatal: broken' >&2; exit 1";
    plainBeside("dir/nested");
    here("switch", "-q", "main");
    for (const command of ["diff --name-only -z --relative", "ls-files -s", "diff --cached", "ls-files -v"]) {
      const said = await refusalWithoutNames(await stubbed(command, fails), PLAIN, command);
      for (const part of [UNCHECKED, "fatal: broken"]) expect(said, command).toContain(part);
    }
    const said = await refusalWithoutNames(await stubbed("diff --name-only -z --relative", fails), RESTORE, "restore");
    for (const part of [UNCHECKED, "fatal: broken"]) expect(said).toContain(part);
  });

  // Whatever JHarness asks git before a call, a failure's words go through the file policy.
  test("aFailedLookupsMessageNamesNoHiddenFile", async () => {
    changedElsewhere();
    plainBeside("dir/nested");
    other("dir/nested", FILE, "dir/nested");
    here("switch", "-q", "main");
    here("branch", "behind");
    follows("behind", "plain");
    const behind = update("behind");
    for (const [req, command] of [[PLAIN, "rev-parse --verify"], [SWITCH, "ls-files -s"], [RESTORE, "rev-parse --git-dir"], [PLAIN, "config --show-scope"], [GUESS, "remote"],
      [behind, "for-each-ref"], [behind, "rev-list --count"], [behind, "symbolic-ref --quiet HEAD"], [behind, "worktree list --porcelain"], [behind, "update-ref"], [behind, "config --show-scope"],
      [{ op: "log" }, "log"], [{ op: "branch" }, "for-each-ref"], [{ op: "status" }, "rev-parse --show-toplevel"], [{ op: "prList" }, "remote get-url"]] as const)
      for (const f of [".git/../vault/gitconfig", ws + "/vault/gitconfig", ".git/modules/vault/repo/config"]) {
        const g = await stubbed(command, `echo 'fatal: bad config line 1 in file ${f}' >&2; echo 'fatal: broken' >&2; exit 128`), what = `${JSON.stringify(req)} ${command} ${f}`;
        const said = req.op === "prList" ? (await failure(() => g.pullTarget(req, hides))).message : await answerWithoutNames(g, req, what);
        expect(said, what).not.toContain("vault");
        for (const part of ["fatal: broken", HIDDEN_LINE]) expect(said, what).toContain(part);
      }
  });

  // The settings of a repository may lie in a file of the user's that is hidden.
  test("brokenSettingsNameNoHiddenFile", async () => {
    here("branch", "plain");
    const config = ws + "/.git/config", own = readFileSync(config, "utf8");
    file(ws + "/vault/gitconfig", "[bad\n");
    for (const path of ["../vault/gitconfig", ws + "/vault/gitconfig"]) {
      file(config, `${own}[include]\n\tpath = ${path}\n`);
      for (const req of [PLAIN, RESTORE, UPDATE, { op: "status" }, { op: "log" }, { op: "branch" }, { op: "diff" }, { op: "commit", message: "m" }, { op: "add", paths: ["A.java"] }])
        expect(await answerWithoutNames(await git(), req, JSON.stringify(req)), JSON.stringify(req)).toMatch(/hidden from the agent|exit code/);
    }
    // The repository's own file is no secret.
    file(config, own + "[bad\n");
    for (const req of [PLAIN, RESTORE]) expect(await answerWithoutNames(await git(), req, JSON.stringify(req))).toContain(".git/config");
  });

  // git looks into a repository inside this one, and names its folder when that is broken, wherever it is kept.
  test("aBrokenHiddenRepositoryIsntNamed", async () => {
    here("branch", "plain");
    const s = plainBeside("vault/repo"), config = s + "/.git/config", own = readFileSync(config, "utf8"), all = [PLAIN, RESTORE, { op: "switch", branch: "main" }];
    here("switch", "-q", "main");
    file(config, own + "[bad\n");
    for (const req of all) await answerWithoutNames(await git(), req, "in it: " + JSON.stringify(req));
    file(config, own + "[core]\n\tworktree = ../../../../vault/repo\n[bad\n");
    dir(ws, ".git/modules/vault");
    renameSync(s + "/.git", ws + "/.git/modules/vault/repo");
    file(s + "/.git", "gitdir: ../../.git/modules/vault/repo\n");
    for (const req of all) await answerWithoutNames(await git(), req, "in .git/modules: " + JSON.stringify(req));
  });

  // Only the end of what git said is repeated, in whole lines, also when what stands for a line is longer than it.
  test("aFailuresMessageStaysShort", async () => {
    changedElsewhere();
    for (const line of ["warning: a line about nothing much", "a.secret"]) {
      const said = await refusalWithoutNames(await stubbed("diff --name-only -z --relative", `yes '${line}' | head -n 20000 >&2; echo 'fatal: broken' >&2; exit 1`), SWITCH, line);
      const words = said.slice(said.indexOf("go on: ") + "go on: ".length);
      expect(words.length).toBeLessThanOrEqual(MESSAGE_CHARS);
      expect(words.length).toBeGreaterThan(20_000);
      expect(words).toEndWith("fatal: broken");
      for (const l of new Set(words.split("\n"))) expect([line, HIDDEN_LINE, "fatal: broken"].includes(l) || l.endsWith(NOT_SHOWN + ")"), l).toBeTrue();
    }
  });

  // New here, as the original doesn't look at git's own folder: whoever made the link chose where it leads.
  test("a link in git's folder is refused without the hidden place it leads to", async () => {
    file(ws + "/vault/notes.txt", "x\n");
    file(ws + "/notes.txt", "x\n");
    for (const [to, says] of [["../vault/notes.txt", "a place hidden from the agent"], ["../notes.txt", "../notes.txt"]] as const) {
      rmSync(ws + "/.git/FETCH_HEAD", { force: true });
      symlinkSync(to, ws + "/.git/FETCH_HEAD");
      expect(await refusalWithoutNames(await git(), { op: "add", paths: ["notes.txt"] }, to)).toContain(`.git/FETCH_HEAD is a link to ${says}, and git`);
    }
  });
  test("nor does it name the working tree or the repository that git's folder is in when that is hidden", async () => {
    const top = temp(), box = await boxOf(top), main = repository(top + "/vault"), other = repository(top + "/other"), home = dir(top, "home");
    for (const repo of [main, other]) commitFile(repo, "x");
    sh(main, "worktree", "add", "-q", "-b", "w", top + "/one");
    sh(other, "worktree", "add", "-q", "-b", "w", top + "/prod.key");
    renameSync(top + "/prod.key", top + "/two");
    sh(other, "worktree", "repair", top + "/two");
    for (const [at, own] of [[top + "/one", main + "/.git/worktrees/one"], [top + "/two", other + "/.git/worktrees/prod.key"]] as const) {
      const g = await gitIn(at, { sandbox: box }), said = async (): Promise<string> =>
        (await failure(() => g.run({ op: "commit", message: "x" }, policyFor(at, home, ["vault"])))).message;
      rmSync(own + "/ORIG_HEAD", { force: true });
      symlinkSync("/etc/hostname", own + "/ORIG_HEAD");
      expect(await said()).toStartWith("ORIG_HEAD in a place hidden from the agent is a link to /etc/hostname, and git would write through it");
      rmSync(own + "/ORIG_HEAD");
      linkSync(own + "/HEAD", own + "/FETCH_HEAD");
      expect(await said()).toStartWith("FETCH_HEAD in a place hidden from the agent is another name of a file elsewhere (a hard link)");
      rmSync(own + "/FETCH_HEAD");
      file(own + "/gitdir", "/nowhere/.git\n");
      expect(await said()).toStartWith(".git leads to a place hidden from the agent, a repository outside the workspace");
    }
  });
});

// Spec 136: update fast-forwards the branch to its upstream, then switches; the .jharness/ check sees the end state. The remote is a local bare
// repository, set up with plain git; the operation itself reads only local refs.
describe("GitSwitchUpdateTest", () => {
  let up: string, git: GitOperations, events: Event[];
  beforeEach(async () => {
    up = tmp + "/up.git";
    events = [];
    sh(tmp, "init", "-q", "--bare", "-b", "main", up);
    here("remote", "add", "origin", up);
    git = await gitIn(ws, { events });
  });
  const rev = (ref: string): string => here("rev-parse", ref), branch = (): string => here("rev-parse", "--abbrev-ref", "HEAD");
  const refused = (req: Fields): Promise<string> => refusal(git, req);
  /** Another person's clone, which pushes this. */
  function pushed(path: string, text: string): void {
    const other = tmp + "/other";
    sh(tmp, "clone", "-q", up, other);
    identity(other);
    commitFile(other, path, text, "theirs");
    sh(other, "push", "-q", "origin", "main");
    here("fetch", "-q", "origin");
  }
  /**
   * Local main is from before .jharness/ existed; a pull request that added it was merged into origin/main and fetched; the agent is on that pull
   * request's branch. Returns local main's commit.
   */
  function mergedPullRequest(): string {
    commitFile(ws, "A.java");
    here("push", "-q", "-u", "origin", "main");
    const old = rev("main");
    here("switch", "-q", "-c", "feature");
    commitFile(ws, ".jharness/agents/tester/agent.json", "{\"name\":\"tester\"}\n");
    commitFile(ws, "B.java");
    here("push", "-q", "origin", "feature:main");
    here("fetch", "-q", "origin");
    return old;
  }

  test("updateFastForwardsThenSwitches", async () => {
    const old = mergedPullRequest(), req = update("main");
    expect(await git.summary(req)).toBe("git switch main (fast-forward to origin/main: 2 commits)");
    expect(kind(req)).toBe("git-write");
    const r = await ok(git, req);
    expect([rev("main"), branch(), existsSync(ws + "/.jharness/agents/tester/agent.json")]).toEqual([rev("origin/main"), "main", true]);
    expect(r.output).toContain(`Fast-forwarded main from ${old.slice(0, 12)} to ${rev("main").slice(0, 12)} (2 commits, origin/main).\n`);
    expect(await git.summary(req)).toBe("git switch main (already at origin/main)");
    await ok(git, req); // nothing to move
  });

  test("plainSwitchSuggestsUpdateWhenTheUpstreamMatches", async () => {
    const old = mergedPullRequest(), said = await refused({ op: "switch", branch: "main" });
    for (const part of ["ask the user to switch", "main is 2 commits behind origin/main", "update: true"]) expect(said).toContain(part);
    expect([rev("main"), branch()]).toEqual([old, "feature"]);
  });

  test("updateNeverChangesProjectConfigurationAndMovesNoRef", async () => {
    mergedPullRequest();
    pushed(".jharness/agents/tester/agent.json", "{\"name\":\"tester\",\"mode\":\"auto\"}\n");
    const at = [rev("main"), rev("HEAD"), branch(), read(".jharness/agents/tester/agent.json")], said = await refused(update("main"));
    expect(said).toContain(".jharness/agents/tester/agent.json");
    expect(said).toContain("ask the user");
    expect([rev("main"), rev("HEAD"), branch(), read(".jharness/agents/tester/agent.json")]).toEqual(at);
    expect(await refused({ op: "switch", branch: "main" })).not.toContain("update"); // no hint when the upstream changes .jharness/ too
    expect(argvs(events).some(a => a.includes("update-ref"))).toBeFalse();
  });

  test("updateNeverMovesADivergedOrAheadBranch", async () => {
    commitFile(ws, "A.java");
    here("push", "-q", "-u", "origin", "main");
    commitFile(ws, "L.java");
    const ahead = rev("main");
    here("switch", "-q", "-c", "side");
    const said = await refused(update("main"));
    expect(said).toContain("1 commit that origin/main doesn't have");
    expect(said).toContain("only fast-forwards");
    expect(rev("main")).toBe(ahead);
    pushed("R.java", "theirs\n");
    await expect(git.summary(update("main"))).rejects.toThrow("only fast-forwards"); // refused before asking
    expect(await refused(update("main"))).toContain("only fast-forwards");
    expect([rev("main"), branch()]).toEqual([ahead, "side"]);
  });

  test("updateNeedsAnUpstreamAndAnExistingBranch", async () => {
    commitFile(ws, "A.java");
    here("branch", "lone");
    expect(await refused(update("lone"))).toContain("lone has no upstream");
    here("config", "branch.lone.remote", "origin");
    here("config", "branch.lone.merge", "refs/heads/lone");
    expect(await refused(update("lone"))).toContain("lone's upstream origin/lone isn't here yet; fetch it first");
    here("config", "branch.lone.remote", ".");
    here("config", "branch.lone.merge", "refs/heads/main");
    expect(await refused(update("lone"))).toContain("not a remote branch");
    expect(() => git.args({ ...update("x"), create: true })).toThrow("create");
    expect(() => git.args({ op: "switch", branch: "x", update: "yes" })).toThrow(OperationException);
    expect(branch()).toBe("main");
  });

  test("forceIsNeverReachable", async () => {
    for (const bad of ["-f", "--force", "-B", "+main", "main:main", "origin/main..main", "main@{u}", "-"]) expect(() => git.args(update(bad)),
      bad).toThrow(OperationException);
    for (const extra of ["force", "remote", "upstream", "start"]) expect(() => git.args({ ...update("main"), [extra]: true }),
      extra).toThrow(OperationException);
    const old = mergedPullRequest();
    await ok(git, update("main"));
    expect(rev("main")).not.toBe(old);
    for (const a of argvs(events)) {
      expect(a.filter(x => x.startsWith("+") || ["-f", "--force", "-B", "-C", "--ignore-other-worktrees", "--discard-changes", "-d",
        "--no-deref"].includes(x))).toEqual([]);
      if (!a.includes("update-ref")) continue;
      const u = a.slice(a.indexOf("update-ref") + 1);
      expect(u).toHaveLength(5); // -m and its text; ref, new value, old value
      expect(u[2]).toStartWith("refs/heads/");
      expect(u[4]).toMatch(/^[0-9a-f]{40,64}$/);
    }
  });

  test("withoutUpdateNothingChanges", async () => {
    expect(git.args({ op: "switch", branch: "main", update: false })).toEqual(["switch", "--no-overwrite-ignore", "main"]);
    expect(await git.summary({ op: "switch", branch: "main" })).toBe("git switch main");
    mergedPullRequest();
    await ok(git, update("main"));
    expect(argvs(events).some(a => a.includes("update-ref"))).toBeTrue();
    events.length = 0;
    here("switch", "-q", "-c", "same");
    await ok(git, { op: "switch", branch: "main" });
    expect(argvs(events).some(a => a.includes("update-ref"))).toBeFalse();
  });

  test("localChangesStopTheSwitchAndTheBranchGoesBack", async () => {
    const old = mergedPullRequest();
    here("switch", "-q", "-c", "work", "origin/main~1");
    file(ws + "/B.java", "mine\n");
    const r = await git.run(update("main"));
    expect(r.exitCode).not.toBe(0);
    expect(r.output).toContain("B.java");
    expect(r.output).toContain(`main was left at ${old.slice(0, 12)}; nothing was switched.`);
    expect([rev("main"), branch(), read("B.java")]).toEqual([old, "work", "mine\n"]);
  });

  test("updateOnTheCurrentBranchFastForwardsIt", async () => {
    commitFile(ws, "A.java");
    here("push", "-q", "-u", "origin", "main");
    pushed("R.java", "theirs\n");
    expect(await git.summary(update("main"))).toBe("git switch main (fast-forward to origin/main: 1 commit)");
    await ok(git, update("main"));
    expect([rev("main"), read("R.java"), here("status", "--porcelain")]).toEqual([rev("origin/main"), "theirs\n", ""]);
  });

  test("aBranchInAnotherWorktreeIsNotMoved", async () => {
    const old = mergedPullRequest();
    here("worktree", "add", "-q", tmp + "/wt", "main");
    expect(await refused(update("main"))).toContain("another worktree");
    expect(rev("main")).toBe(old);
  });

  const blob = (text: string): string => here("hash-object", "-w", file(tmp + "/blob.txt", text));
  /** In the index only, so that a test needs no such folder on disk. */
  const entry = (path: string, text = "{}\n"): string => here("update-index", "--add", "--cacheinfo", `${FILE},${blob(text)},${path}`);

  // Spec 228: a branch that holds the project's folder in another spelling, which macOS takes for the same one, is the user's to switch to.
  test("anotherSpellingOfTheProjectFolderIsRefusedToo", async () => {
    commitFile(ws, "A.java");
    here("push", "-q", "-u", "origin", "main");
    for (const [i, name] of [".JHARNESS", ".jharne\u017fs", "\u200c.jharness"].entries()) {
      const b = "other" + i;
      branchWith(b, () => entry(name + "/settings.json"));
      here("push", "-q", "origin", b);
      here("branch", "-q", "-D", b);
      here("fetch", "-q", "origin");
      expect(await refused({ op: "switch", branch: b }), name).toContain("would change .jharness/");
      expect(branch()).toBe("main");
    }
  });

  // A folder of the repository may be a workspace of its own, so its .jharness/ is the user's to change too.
  test("aProjectFolderAtAnyDepthIsTheUsersToChange", async () => {
    commitFile(ws, "A.java");
    commitFile(ws, "sub/.jharness/settings.json", "{}\n");
    for (const [i, path] of ["sub/.jharness/settings.json", "sub/.jharness/hooks/h.js", "a/b/.JHARNESS/x", "a/\u200c.jharness/x"].entries()) {
      branchWith("deep" + i, () => entry(path, `{"n": ${i}}\n`));
      expect(await refused({ op: "switch", branch: "deep" + i }), path).toContain("would change .jharness/");
    }
    // A branch that leaves it as it is stays open, as does a restore that names other files.
    here("switch", "-q", "-c", "same");
    commitFile(ws, "sub/B.java", "class B {}\n");
    here("switch", "-q", "main");
    await ok(git, { op: "switch", branch: "same" });
    file(ws + "/sub/.jharness/settings.json", "{\"user\": 1}\n");
    file(ws + "/sub/B.java", "changed\n");
    for (const p of [".", "sub", "sub/.jharness"]) expect(await refused({ op: "restore", paths: [p] }), p).toContain("would change .jharness/");
    await ok(git, { op: "restore", paths: ["sub/B.java"] });
    expect([read("sub/B.java"), read("sub/.jharness/settings.json")]).toEqual(["class B {}\n", "{\"user\": 1}\n"]);
  });

  // Before the first commit here, everything a branch holds in such a folder is new.
  test("anEmptyBranchTakesNoProjectFolderFromFurtherDown", async () => {
    commitFile(ws, "A.java");
    here("branch", "plain");
    commitFile(ws, "sub/.jharness/settings.json");
    here("branch", "config");
    here("switch", "-q", "--orphan", "empty");
    expect(await refused({ op: "switch", branch: "config" })).toContain("would change .jharness/");
    await ok(git, { op: "switch", branch: "plain" });
  });

  test("aRestoreKeepsTheProjectFolderInAnotherSpelling", async () => {
    commitFile(ws, "A.java");
    entry(".JHARNESS/settings.json");
    here("commit", "-q", "-m", "config");
    file(ws + "/.JHARNESS/settings.json", "{\"user\": 1}\n");
    for (const p of [".", ".JHARNESS"]) expect(await refused({ op: "restore", paths: [p] }), p).toContain("would change .jharness/");
    expect(read(".JHARNESS/settings.json")).toBe("{\"user\": 1}\n");
  });

  // The list of files a restore acts on, which the question shows, refuses the folder by itself in every spelling too.
  test("theQuestionForARestoreRefusesTheProjectFolderInAnotherSpelling", async () => {
    commitFile(ws, "A.java");
    for (const folder of [".jharness", ".JHARNESS", ".jharne\u017fs"]) {
      entry(folder + "/settings.json");
      here("commit", "-q", "-m", "config");
      await expect(git.summary({ op: "restore", paths: ["."] }, () => false), folder).rejects.toThrow("/settings.json");
      here("update-index", "--force-remove", folder + "/settings.json");
      here("commit", "-q", "-m", "no config");
    }
  });

  // A plain switch to a branch that exists only as origin/open made git create it from the remote one, unchecked.
  test("plainSwitchChecksTheRemoteBranchGitWouldUse", async () => {
    commitFile(ws, "A.java");
    commitFile(ws, ".jharness/network.rules", "default ask\n");
    here("push", "-q", "-u", "origin", "main");
    here("switch", "-q", "-c", "open");
    commitFile(ws, ".jharness/network.rules", "default allow\n");
    here("push", "-q", "origin", "open", "main:same");
    here("switch", "-q", "main");
    here("branch", "-q", "-D", "open");
    here("fetch", "-q", "origin");
    for (const req of [{ op: "switch", branch: "open" }, update("open")]) expect(await refused(req)).toContain(".jharness/network.rules");
    expect([read(".jharness/network.rules"), branch(), here("branch", "--list", "open")]).toEqual(["default ask\n", "main", ""]);
    await ok(git, { op: "switch", branch: "same" }); // a remote branch with the same .jharness/ still works
    expect(branch()).toBe("same");
  });
});

// Spec 230: on a disk that takes two spellings for one name, a name that a branch adds may take the place of a file or folder with another. On a disk
// that tells them apart JHarness is told that they are one, so the checks run everywhere; what git itself does is seen only where they are.
describe("OtherSpellingsTest", () => {
  let oneName: boolean, sandbox: Setup["sandbox"];
  beforeEach(async () => {
    sandbox = await boxOf(ws);
    for (const f of ["sub/s.txt", "sub/deep/d.txt", "conf/.jharness/settings.json", "a.txt", ".env"]) file(`${ws}/${f}`, "committed\n");
    here("add", "-f", ".");
    here("commit", "-q", "-m", "first");
    oneName = existsSync(ws + "/.GIT");
  });
  const asHere = (o: Setup = {}, at = ws): Promise<GitOperations> => gitIn(at, { sandbox: sandbox!, ...o });
  /** As on a disk where spellings are one name. */
  const git = (o: Setup = {}, at = ws): Promise<GitOperations> => asHere({ ...oneName ? {} : { samePlace: Spelling.same }, ...o }, at);
  /** Branch `other`: the current commit with one more entry at `at`. */
  const other = (mode: string, at: string): void => branchWith("other", () => {
    here("read-tree", "HEAD");
    here("-c", "core.precomposeunicode=false", "update-index", "--add", "--cacheinfo", `${mode},${here("hash-object", "-w", "a.txt")},${at}`);
  });
  const mine = (path: string): string => file(`${ws}/${path}`, "mine\n");
  async function refused(req: Fields, what: string, hidden: ((p: string) => boolean) | null = null): Promise<string> {
    const head = here("rev-parse", "HEAD"), said = await refusal(await git(), req, hidden);
    expect(said, what).toContain("the same name on this disk");
    expect(said, what).toContain("ask the user");
    expect([here("rev-parse", "HEAD"), here("symbolic-ref", "HEAD")], what).toEqual([head, "refs/heads/main"]);
    return said;
  }
  const run = async (g: GitOperations, req: Fields): Promise<ProcessResult> => ok(g, req);

  test("aProjectFolderIsNeverReplaced", async () => {
    for (const mode of [FILE, LINK]) for (const at of ["CONF", "Conf"]) {
      other(mode, at);
      const said = await refused(SWITCH, `${mode} ${at}`);
      expect(said).toContain(`would put ${at} in the place of conf,`);
      expect(said).toContain("delete conf/.jharness/settings.json");
      expect(read("conf/.jharness/settings.json")).toBe("committed\n");
    }
  });

  test("uncommittedChangesArentLost", async () => {
    for (const [changed, at, place, by] of [["sub/s.txt", "SUB", "sub", "SUB"], ["sub/deep/d.txt", "SUB", "sub", "SUB"],
      ["sub/deep/d.txt", "sub/DEEP", "sub/deep", "sub/DEEP"],
      ["sub/s.txt", "SUB/S.TXT", "sub/s.txt", "SUB/S.TXT"], ["a.txt", "A.TXT", "a.txt", "A.TXT"], ["a.txt", "A.TXT/x", "a.txt", "A.TXT"]] as const)
      for (const how of ["changed", "staged", "assume-unchanged", "skip-worktree"]) {
        const what = `${changed} ${at} ${how}`, marked = how !== "changed" && how !== "staged";
        other(FILE, at);
        mine(changed);
        if (how === "staged") here("add", changed);
        if (marked) here("update-index", "--" + how, changed);
        const said = await refused(SWITCH, what);
        expect(said, what).toContain(`would put ${by} in the place of ${place},`);
        expect(said, what).toContain("lose the uncommitted changes in " + changed);
        expect(read(changed), what).toBe("mine\n");
        if (marked) here("update-index", "--no-" + how, changed);
        here("reset", "-q", "--hard");
      }
    // A file that is only marked to be added.
    other(FILE, "SUB");
    mine("sub/new.txt");
    here("add", "-N", "sub/new.txt");
    expect(await refused(SWITCH, "add -N")).toContain("changes in sub/new.txt");
    expect(read("sub/new.txt")).toBe("mine\n");
  });

  test("otherLettersThatAreOneNameCountToo", async () => {
    commitFile(ws, "\u00e9t\u00e9/x.txt");
    mine("\u00e9t\u00e9/x.txt");
    for (const at of ["e\u0301te\u0301", "\u00c9T\u00c9"]) {
      other(FILE, at);
      await refused(SWITCH, at);
      expect(read("\u00e9t\u00e9/x.txt")).toBe("mine\n");
    }
  });

  test("anUpdateIsCheckedToo", async () => {
    origin();
    here("branch", "behind");
    for (const at of ["CONF", "SUB"]) {
      other(FILE, at);
      mine("sub/s.txt");
      for (const b of ["main", "behind"]) {
        follows(b, "other");
        const was = here("rev-parse", b);
        await refused(update(b), `${b} ${at}`);
        expect([here("rev-parse", b), read("sub/s.txt"), read("conf/.jharness/settings.json")]).toEqual([was, "mine\n", "committed\n"]);
      }
    }
  });

  // From a folder of the repository the whole of it counts, as a switch changes all of it.
  test("theWholeRepositoryCounts", async () => {
    other(FILE, "SUB");
    mine("sub/s.txt");
    expect(await refusal(await git({}, ws + "/conf"), SWITCH)).toContain("uncommitted changes in sub/s.txt");
    expect(read("sub/s.txt")).toBe("mine\n");
  });

  test("aHiddenFileIsntNamed", async () => {
    other(FILE, ".ENV");
    mine(".env");
    expect((await refused(SWITCH, ".ENV", p => p.toLowerCase() === ".env")).toLowerCase()).not.toContain(".env");
    expect(read(".env")).toBe("mine\n");
  });

  // Nothing uncommitted, or nothing in the way: the switch is git's.
  test("whatLosesNothingRuns", async () => {
    other(FILE, "SUB");
    await run(await git(), SWITCH);
    // Back, and there again: what isn't on the disk can't be lost.
    await run(await git(), { op: "switch", branch: "main" });
    await run(await git(), SWITCH);
    here("switch", "-q", "-f", "main");
    here("reset", "-q", "--hard");
    other(FILE, "SUB/new.txt");
    mine("sub/s.txt");
    await run(await git(), SWITCH);
    expect([read("sub/s.txt"), existsSync(ws + "/SUB/new.txt")]).toEqual(["mine\n", true]);
    here("switch", "-q", "main");
    other(FILE, "CONF/x.txt");
    await run(await git(), SWITCH);
    expect(read("conf/.jharness/settings.json")).toBe("committed\n");
  });

  test("whereSpellingsAreTwoNamesBothMayStand", async () => {
    if (oneName) return; // this disk takes them for one
    for (const at of ["SUB", "CONF", "A.TXT", "SUB/S.TXT"]) {
      other(FILE, at);
      mine("sub/s.txt");
      mine("a.txt");
      await run(await asHere(), SWITCH);
      expect([isFile(`${ws}/${at}`), read("sub/s.txt"), read("a.txt"), read("conf/.jharness/settings.json")],
        at).toEqual([true, "mine\n", "mine\n", "committed\n"]);
      here("switch", "-q", "-f", "main");
    }
  });

  test("aCheckThatGetsNoAnswerRefuses", async () => {
    other(FILE, "SUB");
    mine("sub/s.txt");
    for (const command of ["diff --cached", "ls-files -v", "diff --name-only -z --no-renames"]) for (const instead of ["echo broken >&2; exit 1",
      "printf 'half a name'; exit 0"]) {
      expect(await refusal(await asHere({ exe: stub(ws, command, instead) }), SWITCH), command).toContain("couldn't check");
      expect(read("sub/s.txt")).toBe("mine\n");
    }
  });

  // Spec 262: the lookup of what changed on disk reads the files.
  test("aFilterThatComesBeforeTheLookupDoesNotRun", async () => {
    commitFile(ws, ".gitattributes", "* filter=late\n");
    other(FILE, "SUB");
    mine("sub/s.txt");
    const program = file(ws + "/.git/late.sh", `#!/bin/sh\ntouch '${ws}/.git/ran'\ncat\n`), events: Event[] = [];
    chmodSync(program, 0o755);
    let came = false;
    const g = await asHere({ events, runner: r => { r.beforeStart = () => {
      if (came || !holds(argvs(events).at(-1)!, "diff --name-only -z --no-renames")) return;
      came = true;
      here("config", "filter.late.clean", program);
    }; } });
    expect(await refusal(g, SWITCH)).toStartWith("the repository's settings changed while JHarness looked at it");
    expect([came, existsSync(ws + "/.git/ran"), read("sub/s.txt")]).toEqual([true, false, "mine\n"]);
  });

  // A restore leaves a file out when a folder stands at its place under another spelling.
  test("aRestoreTakesNoOtherSpellingsPlace", async () => {
    const b = here("hash-object", "-w", "a.txt");
    for (const at of ["SUB", "CONF"]) here("update-index", "--add", "--cacheinfo", `${FILE},${b},${at}`);
    mine("sub/s.txt");
    await (await asHere()).run({ op: "restore", paths: ["."] }, () => false);
    expect([read("sub/s.txt"), read("sub/deep/d.txt"), read("conf/.jharness/settings.json")]).toEqual(Array(3).fill("committed\n"));
    expect(isFile(ws + "/SUB")).toBe(!oneName);
  });
});
