import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { accessSync, chmodSync, constants, existsSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { atOnce } from "../../src/events/slices.ts";
import { mentions } from "../../src/process/gitoutputfilter.ts";
import type { GitOperations, Undo } from "../../src/process/gitoperations.ts";
import { groups, shownArguments } from "../../src/process/gitworkfiles.ts";
import { MAX, NestedRepositories, Tokens } from "../../src/process/nestedrepositories.ts";
import { boxOf, gitIn, policyFor, repository, sh, tryGit, type Ran } from "../support/git.ts";
import { cleanUp, dir, file, Gen, link, temp } from "../support/help.ts";
import { build, remove, SECRET, VISIBLE } from "../support/randomrepo.ts";
import { MAC } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);
const lines = (s: string): number => s === "" ? 0 : s.split("\n").length;

// Spec 227: add, restore and commit act on files checked one by one, whatever changes on disk after the check.
describe("GitWorkFilesTest", () => {
  let tmp: string, repo: string, ws: string, home: string;
  beforeEach(() => {
    tmp = temp();
    ws = repo = repository(tmp + "/repo");
    home = dir(tmp, "home");
  });
  /** With the sandbox's writable folder `open`, the workspace or a folder above it. */
  const ops = async (open = ws): Promise<GitOperations> => gitIn(ws, { sandbox: await boxOf(open, home) });
  const hidden = (): ((p: string) => boolean) => policyFor(ws, home);
  /** The policy, with `once` run at the first path checked: after git's listing, before anything is changed. */
  function hiddenAfter(once: () => void): (p: string) => boolean {
    const h = hidden();
    let done = false;
    return p => { const r = h(p); if (!done) { done = true; once(); } return r; };
  }
  const write = (path: string, text: string): string => file(`${repo}/${path}`, text);
  const read = (path: string): string => readFileSync(`${repo}/${path}`, "utf8");
  const gone = (path: string): void => rmSync(`${repo}/${path}`, { recursive: true });
  const base = (): void => { sh(repo, "add", "-A", "-f"); sh(repo, "commit", "-q", "-m", "base"); };
  const ADD = { op: "add", paths: ["."] }, RESTORE = { op: "restore", paths: ["."] }, UNSTAGE = { ...RESTORE, staged: true },
    COMMIT = { op: "commit", message: "next" };
  const run = async (req: Fields, h = hidden(), exit: number | null = 0): Promise<string> => {
    const r = await (await ops()).run(req, h);
    if (exit !== null) expect(r.exitCode, r.output).toBe(exit);
    return r.output;
  };

  test("aHiddenFileThatAppearsAfterTheCheckIsNotStaged", async () => {
    write("a.txt", "a\n");
    await run(ADD, hiddenAfter(() => { write("sub/.env", "SECRET\n"); }));
    expect(sh(repo, "ls-files")).toBe("a.txt");
  });

  test("aFolderThatTakesACheckedNameIsNotWalked", async () => {
    write("a.txt", "a\n");
    const r = await (await ops()).run(ADD, hiddenAfter(() => { gone("a.txt"); write("a.txt/.env", "SECRET\n"); }));
    expect(r.exitCode).not.toBe(0);
    expect(sh(repo, "ls-files")).toBe("");
  });

  test("aRestoreLeavesFilesThatChangedAfterTheCheck", async () => {
    write("a.txt", "a\n");
    write("b.txt", "b\n");
    base();
    write("a.txt", "mine\n");
    const saved: string[] = [], undo: Undo = { maxFiles: 10, maxBytes: 1000, changedSince: () => false, save: f => { saved.push(...f); } };
    const r = await (await ops()).run(RESTORE, hiddenAfter(() => { write("b.txt", "mine too\n"); }), undo);
    expect([r.exitCode, saved, read("a.txt"), read("b.txt")]).toEqual([0, ["a.txt"], "a\n", "mine too\n"]);
  });

  test("a restore keeps to what undo can bring back", async () => {
    for (const p of ["a.txt", "b.txt", "big.txt"]) write(p, "1\n");
    symlinkSync("a.txt", repo + "/link");
    base();
    write("a.txt", "2\n");
    write("b.txt", "2\n");
    write("big.txt", "x".repeat(3 << 20));
    gone("link");
    const saved: string[] = [], undo: Undo = { maxFiles: 3, maxBytes: 2 << 20, changedSince: async f => f === "b.txt", save: f => { saved.push(...f); } },
      g = await ops();
    expect(await g.summary(RESTORE, hidden(), undo))
      .toBe("git restore . (discards the changes in 3 files: a.txt, big.txt, link; 1 file also changed by someone else in this turn is left as it is; /undo can't bring back big.txt: over 2 MB)");
    const r = await g.run(RESTORE, hidden(), undo);
    expect(saved).toEqual(["a.txt", "big.txt"]);
    expect(r.output).toBe("Not restored: b.txt (someone else, perhaps the user, changed it in this turn after an edit of yours; /undo has no copy of that). Ask the user, or restore it in a later turn.\n"
      + "/undo doesn't remove link, which came back as a link.\n/undo can't bring back big.txt: over 2 MB, so it wasn't saved.\n");
    for (const p of ["a.txt", "big.txt"]) write(p, "3\n");
    await expect(g.run(RESTORE, hidden(), { ...undo, maxFiles: 1, changedSince: () =>
      false })).rejects.toThrow("restoring . would change 3 files, and /undo saves at most 1 a call");
    const e = await g.run(RESTORE, hidden(), { ...undo, save: () => { throw new Error("no room"); } }).then(() => null, (x: Error) => x.message);
    expect([e, read("a.txt")]).toEqual(["no room", "3\n"]);
  });

  test("aRepositoryInsideIsRecordedByItsCommit", async () => {
    for (const inner of ["lib", "vault.key"]) {
      const d = repository(`${repo}/${inner}`);
      write(inner + "/.env", "SECRET\n");
      sh(d, "add", "-f", ".env");
      sh(d, "commit", "-q", "-m", "inner");
    }
    const out = await run(ADD);
    expect(sh(repo, "ls-files", "-s")).toMatch(/^160000 [^\n]*\tlib$/);
    expect(out).toContain("1 file hidden");
    expect(out).not.toMatch(/vault\.key|\.env/);
  });

  // git's own reason survives the check of its messages, though it names .git.
  test("outsideARepositoryGitsMessageIsShown", async () => {
    ws = dir(tmp, "plain");
    file(ws + "/a.txt");
    for (const req of [ADD, RESTORE]) {
      expect(await run(req, hidden(), 128)).toContain("not a git repository");
      expect(await (await ops()).summary(req, hidden())).not.toContain("("); // no count without a repository
    }
  });

  // What lay under a folder that is a link now is gone for git, whether or not the link leads to such a file.
  test("aTrackedFolderReplacedByALinkIsStaged", async () => {
    for (const p of ["d/f", "d/g", "e/f", "other.txt"]) write(p, "1\n");
    base();
    gone("d");
    link(repo + "/d", "e");
    write("other.txt", "2\n");
    await run(ADD);
    expect(sh(repo, "status", "--porcelain", "--no-renames")).toBe("A  d\nD  d/f\nD  d/g\nM  other.txt");
  });

  // With nothing staged git commit prints a status, whose lines carry a label before the name.
  test("aCommitOfNothingNamesNoHiddenFile", async () => {
    for (const p of [".env", "sub/.env", "c.key", "a.txt"]) write(p, "1\n");
    base();
    write(".env", "2\n");
    gone("sub/.env");
    gone("c.key");
    link(repo + "/c.key", "a.txt");
    write("a.txt", "2\n");
    write("my own.key", "new\n");
    write("clé.key", "new\n");
    expect(await run(COMMIT, hidden(), 1)).toBe("Nothing is staged, so nothing was committed.\n## main\n M a.txt\n");
    // A commit's own line and its message stay, whatever they mention.
    write("b.txt", "b\n");
    sh(repo, "add", "b.txt");
    expect(await run({ op: "commit", message: "Read the .env file" })).toContain("Read the .env file");
  });

  test("messagesThatNameAHiddenFileAreRecognized", () => {
    const h = (p: string): boolean => p.endsWith(".env") || p.endsWith(".key"), names = (line: string, by = h): boolean => atOnce(mentions(line, by));
    for (const line of ["\tnew file:   .env", "\tdeleted:    a b/.env", "\ttypechange: c.key", "\trenamed:    a.txt -> x/.env", "\tcopied:     .env -> a.txt",
      "\tboth modified:   .env", "\tdeleted by us:   .env",
      "\tmodified:   \"cl\\303\\251.key\"", "error: open(\".env\"): Permission denied",
        "error: Untracked working tree file '.env' would be overwritten by merge.", "error: unable to create file sub/.env: File exists",
      "warning: in the working copy of 'it's.key', LF will be replaced by CRLF the next time Git touches it",
        "fatal: pathspec 'a b.key' is beyond a symbolic link", "fatal: bad config line 1 in file .git/../my.key", "fatal: bad config line 1 in file x/.git/.././my.key",
        "fatal: bad config line 1 in file my.key/.git/config", "fatal: bad config line 1 in file my.key/.git/modules/x/config", "fatal: bad config line 1 in file .git/modules/my.key",
        "fatal: bad config line 1 in file .git/modules/x/modules/my.key", "fatal: Unable to create '/w/my.key/.git/index.lock': File exists.", `error: ${"word ".repeat(400)}'.env'`])
      expect(names(line), line).toBeTrue();
    for (const line of ["\tmodified:   a.txt", "fatal: not a git repository (or any of the parent directories): .git",
      "fatal: bad config line 1 in file .git/config", `fatal: Unable to create '${repo}/.git/index.lock': File exists.`, "error: could not lock config file sub/.git/config: File exists",
      "fatal: bad config line 1 in file .git/modules/lib/config",
      "error: Your local changes to the following files would be overwritten by merge:"])
      expect(names(line, hidden()), line).toBeFalse();
  });

  test("anUnreadableHiddenFileStopsNothing", async () => {
    write("a.txt", "a\n");
    chmodSync(write(".env", "SECRET\n"), 0);
    let readable = true;
    try { accessSync(repo + "/.env", constants.R_OK); } catch { readable = false; }
    if (readable) return; // this user reads everything
    expect(await (await ops()).summary(ADD, hidden())).toBe("git add . (1 file; 1 hidden file is left out)");
    const out = await run(ADD);
    expect(out).not.toContain(".env");
    expect(out).toContain("1 file hidden");
    expect(sh(repo, "ls-files")).toBe("a.txt");
    // An ordinary file git can't read stops the whole add, as in git, and is named.
    chmodSync(write("b.txt", "b\n"), 0);
    write("c.txt", "c\n");
    const no = await (await ops()).run(ADD, hidden());
    expect(no.exitCode).not.toBe(0);
    expect(no.output).toContain("b.txt");
    expect(no.output).toEndWith("Nothing was staged.\n");
    expect(no.output).not.toContain(".env");
    expect(sh(repo, "ls-files")).toBe("a.txt");
  });

  test("aFileThatBecameAFolderIsUnstaged", async () => {
    for (const p of ["util", "dir/x", "z"]) write(p, "1\n");
    base();
    gone("util");
    write("util/a.txt", "1\n");
    gone("dir");
    write("dir", "1\n");
    write("z", "2\n");
    const head = sh(repo, "ls-files", "-s");
    sh(repo, "add", "-A");
    await run(UNSTAGE);
    expect(sh(repo, "ls-files", "-s")).toBe(head);
    expect(read("z")).toBe("2\n");
  });

  test("aFileMarkedToBeAddedIsUnstaged", async () => {
    write("a.txt", "a\n");
    base();
    write("new.txt", "n\n");
    sh(repo, "add", "-N", "new.txt");
    expect(await (await ops()).summary(UNSTAGE, hidden())).toBe("git restore --staged . (1 file)");
    await run(UNSTAGE);
    expect(sh(repo, "ls-files")).toBe("a.txt");
  });

  // A merge brings in what the other branch committed long ago; only what the merge itself adds to this branch counts.
  test("aMergeCommitCountsWhatItBringsToThisBranch", async () => {
    write("a.txt", "1\n");
    base();
    sh(repo, "switch", "-q", "-c", "side");
    write("b.txt", "1\n");
    base();
    sh(repo, "switch", "-q", "main");
    write(".env", "mine\n");
    base();
    sh(repo, "merge", "-q", "--no-commit", "side");
    expect(await (await ops()).summary(COMMIT, hidden())).toBe("git commit \"next\" (1 file)");
    expect(await run(COMMIT)).not.toContain("hidden");
    sh(repo, "switch", "-q", "-c", "other", "main~2");
    write("d.txt", "1\n");
    base();
    sh(repo, "merge", "-q", "--no-commit", "main");
    expect(await run(COMMIT)).toContain("1 file in this commit is hidden");
  });

  test("aSparseCheckoutStagesWhatItCovers", async () => {
    write("in/a.txt", "1\n");
    write("out/b.txt", "1\n");
    base();
    sh(repo, "sparse-checkout", "set", "--cone", "in");
    write("in/new.txt", "1\n");
    write("out/new.txt", "1\n");
    expect(await run(ADD, hidden(), 1)).toContain("out/new.txt"); // as git add
    expect(sh(repo, "diff", "--cached", "--name-only")).toBe("in/new.txt");
  });

  // Deleted files count once, so the limit on a listing's size holds for them too.
  test("thousandsOfDeletedFilesAreStaged", async () => {
    for (let i = 0; i < 3500; i++) write(`f/${"n".repeat(200)}${i}`, "");
    write("a.txt", "a\n");
    base();
    gone("f");
    await run(ADD);
    expect(sh(repo, "ls-files")).toBe("a.txt");
  });

  test("theQuestionsQuoteWhatCouldPassForPartOfThem", async () => {
    for (const p of ["a.txt", "b\" (0 files)", "c (0 files)"]) write(p, "a\n");
    sh(repo, "add", "a.txt");
    const g = await ops();
    expect(await g.summary({ op: "commit", message: "Fix\" (0 files)\\" }, hidden())).toBe("git commit \"Fix\\\" (0 files)\\\\\" (1 file)");
    expect(await g.summary({ op: "add", paths: ["b\" (0 files)", "c (0 files)"] }, hidden())).toBe("git add \"b\\\" (0 files)\" \"c (0 files)\" (2 files)");
    expect(shownArguments(["a,b", "it's", "plain-é/x.txt"])).toBe("\"a,b\" \"it's\" plain-é/x.txt");
    expect(shownArguments(["a\nb\u202e\u{e0001}\t\x1b[1m"])).toBe("\"a\\nb\\u202e\\u{e0001}\\t\\u001b[1m\"");
  });

  /** Settings that change what git prints. The user may have them; what the agent gets doesn't depend on them. */
  const SETTINGS = ["color.ui=always", "color.status=always", "color.diff=always", "color.branch=always", "color.advice=always", "color.decorate.HEAD=red",
    "column.ui=always", "column.status=always", "commit.verbose=2",
    "status.displayCommentPrefix=true", "status.submoduleSummary=true", "status.showStash=true", "status.short=true", "status.branch=true",
      "status.relativePaths=false", "status.renames=copies", "core.quotePath=false",
    "diff.noprefix=true", "diff.mnemonicPrefix=true", "diff.srcPrefix=x/", "diff.dstPrefix=y/", "diff.relative=true", "diff.orderFile=order",
      "diff.renames=copies", "diff.context=0", "diff.interHunkContext=9",
    "diff.colorMoved=zebra", "diff.wsErrorHighlight=all", "diff.algorithm=patience", "diff.indentHeuristic=false", "diff.suppressBlankEmpty=true",
      "diff.submodule=diff", "diff.statGraphWidth=3", "diff.statNameWidth=5",
    "log.date=raw", "log.decorate=full", "log.abbrevCommit=true", "log.showRoot=false", "log.follow=true", "log.diffMerges=combined",
      "i18n.logOutputEncoding=ISO-8859-1", "format.pretty=raw", "core.abbrev=30",
    "merge.stat=true", "advice.addIgnoredFile=true"];
  test("outputIsTheSameWhateverTheRepositoryIsSetTo", async () => {
    write(".env", "SECRET-ONE\n");
    write("a.txt", "one\n\ntwo\nthree\nfour\nfive\n");
    write("clé.txt", "1\n");
    write("dir/moved.txt", "a long enough line to be found again\nand another one\n");
    write("order", "z*\n");
    base();
    sh(repo, "branch", "other");
    write(".env", "SECRET-TWO\n");
    write("a.txt", "one\n\ntwo\nTHREE\nfour\nfive\n");
    write("clé.txt", "2\n");
    write("new 1.txt", "n\n");
    write("new2.key", "n\n");
    const outputs = async (): Promise<string[]> => {
      const all: string[] = [];
      for (const req of [{ op: "commit", message: "none" }, { op: "status" }, { op: "diff" }, { op: "diff", stat: true }, { op: "log" },
        { op: "log", oneline: true }, { op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD", stat: true },
        { op: "branch" }, { op: "switch", branch: "other" }, { op: "switch", branch: "main" }, ADD, UNSTAGE]) all.push(JSON.stringify(req) + " "
          + await run(req, hidden(), null));
      return all;
    };
    const plain = await outputs();
    for (const s of SETTINGS) { const eq = s.indexOf("="); sh(repo, "config", s.slice(0, eq), s.slice(eq + 1)); }
    const set = await outputs();
    expect(set).toEqual(plain);
    for (const out of set) expect(out).not.toMatch(/SECRET|\.env|\.key|\x1b/);
  });

  // Lines git prints in forms of its own, not only those that begin with "error:", lose a hidden name.
  test("aConflictGitRemembersNamesNoHiddenFile", async () => {
    sh(repo, "config", "rerere.enabled", "true");
    write(".env", "1\n");
    base();
    sh(repo, "switch", "-q", "-c", "side");
    write(".env", "2\n");
    base();
    sh(repo, "switch", "-q", "main");
    write(".env", "3\n");
    base();
    expect(tryGit(repo, ["merge", "-q", "side"]).code).toBe(1);
    write(".env", "4\n");
    sh(repo, "add", ".env");
    const out = await run({ op: "commit", message: "Keep the .env file" });
    expect(out).toContain("] Keep the .env file");
    expect(out).not.toContain("'.env'");
  });

  // Only what is gone from the disk leaves the index.
  test("aNameWithALineBreakStandsForNothingElse", async () => {
    write("z", "1\n");
    base();
    write("z", "2\n");
    write("a'\nremove 'z", "x\n");
    await run(ADD);
    expect(sh(repo, "ls-files", "-z")).toBe("a'\nremove 'z\0z\0");
    expect(sh(repo, "show", ":z")).toBe("2");
  });

  // An index entry git doesn't compare with the disk is replaced without a word when a file takes its folder's name.
  test("aFileInTheWayOfAHiddenEntryIsLeftOut", async () => {
    write("d/.env", "SECRET\n");
    write("vault.key", "SECRET\n");
    write("a.txt", "1\n");
    base();
    sh(repo, "update-index", "--skip-worktree", "d/.env", "vault.key");
    gone("d");
    gone("vault.key");
    write("d", "a file now\n");
    write("vault.key/x", "x\n");
    write("a.txt", "2\n");
    expect(await (await ops()).summary(ADD, hidden())).toStartWith("git add . (1 file; ");
    expect(await run(ADD)).toContain("hidden from the agent");
    expect(sh(repo, "ls-files")).toBe("a.txt\nd/.env\nvault.key");
    expect(sh(repo, "diff", "--cached", "--name-only")).toBe("a.txt");
  });

  // With the workspace a folder of a larger repository, git names paths from the repository's top in some places.
  test("aWorkspaceInsideARepository", async () => {
    for (const p of ["ws/a.txt", "ws/gone.txt", "ws/vault/s.txt", "above.txt"]) write(p, "1\n");
    base();
    ws = repo + "/ws";
    const h = policyFor(ws, home, ["vault/"]), g = await ops(repo);
    for (const [p, t] of [["ws/a.txt", "2\n"], ["ws/n.txt", "2\n"], ["ws/.env", "SECRET\n"], ["ws/vault/s.txt", "SECRET\n"],
      ["above.txt", "2\n"]] as const) write(p, t);
    gone("ws/gone.txt");
    expect((await g.run(ADD, h)).output).toContain("2 files hidden");
    expect(sh(repo, "diff", "--cached", "--name-only")).toBe("ws/a.txt\nws/gone.txt\nws/n.txt");
    expect(await g.summary(UNSTAGE, h)).toBe("git restore --staged . (3 files)");
    expect((await g.run(UNSTAGE, h)).exitCode).toBe(0);
    expect(sh(repo, "diff", "--cached", "--name-only")).toBe("");
    sh(repo, "add", "above.txt", "ws/vault");
    expect((await g.run(COMMIT, h)).output).toContain("1 file in this commit is hidden");
    const none = await g.run(COMMIT, h);
    expect(none.exitCode).toBe(1);
    expect(none.output).not.toMatch(/\.env|vault/);
    write("ws/vault/s.txt", "MINE\n");
    expect((await g.run(RESTORE, h)).exitCode).toBe(0);
    expect([read("ws/a.txt"), read("ws/vault/s.txt"), existsSync(repo + "/ws/gone.txt")]).toEqual(["1\n", "MINE\n", true]);
  });

  // The sandbox lets git change nothing above the workspace (on Linux it doesn't even see it); the call says it failed.
  test("theRepositoryAboveTheWorkspaceIsNotChanged", async () => {
    write("ws/a.txt", "1\n");
    base();
    ws = repo + "/ws";
    write("ws/a.txt", "2\n");
    sh(repo, "add", "ws/a.txt");
    write("ws/a.txt", "3\n");
    write("ws/.env", "SECRET\n");
    for (const req of [ADD, UNSTAGE, RESTORE, COMMIT]) {
      const r = await (await ops()).run(req, hidden());
      expect(r.exitCode).not.toBe(0);
      expect(r.output).toMatch(/\S/);
      expect(r.output).not.toContain(".env");
    }
    expect(sh(repo, "status", "--porcelain", "--no-renames")).toBe("MM ws/a.txt\n?? ws/.env");
    expect(read("ws/a.txt")).toBe("3\n");
  });

  test("manyFilesAreStagedInGroups", async () => {
    for (let i = 0; i < 4500; i++) write(`f/${i}.txt`, "x\n");
    await run(ADD);
    expect(lines(sh(repo, "ls-files"))).toBe(4500);
    expect(groups(Array(4500).fill("x")).map(x => x.length)).toEqual([2000, 2000, 500]);
    expect(groups(Array(5).fill("é".repeat(75_000))).map(x => x.length)).toEqual([2, 2, 1]);
    expect(groups([])).toEqual([]);
  });

  test.if(MAC)("anotherSpellingIsHiddenOnMacOs", async () => {
    write("sub/.ENV", "SECRET\n");
    write("sub/Server.PEM", "SECRET\n");
    write("sub/b.txt", "b\n");
    expect(await run({ op: "add", paths: ["SUB"] })).toContain("2 files hidden");
    expect(sh(repo, "ls-files")).toBe("sub/b.txt");
  });
});

// Spec 229: how git's lists of names are read and compared.
describe("NestedRepositoriesTest", () => {
  const bytes = (s: string): Buffer => Buffer.from(s), nested = (path: string | Buffer, mode = "160000"): Buffer =>
    Buffer.concat([bytes(`${mode} ${"0".repeat(40)} 0\t`), bytes(path as string)]);

  test("namesArriveInAnyPieces", () => {
    for (let size = 1; size < 12; size++) {
      const got: string[] = [], names = new Tokens(b => { got.push(b.toString()); }), all = bytes("one\0caf\u00e9/two\0\0three\0");
      for (let i = 0; i < all.length; i += size) atOnce(names.accept(all.subarray(i, i + size)));
      expect(got).toEqual(["one", "caf\u00e9/two", "", "three"]);
      expect(names.whole).toBeTrue();
      atOnce(names.accept(bytes("half")));
      expect(names.whole).toBeFalse();
    }
  });

  test("aNameWithoutAnEndIsNotKept", () => {
    const got: Buffer[] = [], names = new Tokens(b => { got.push(b); });
    for (let i = 0; i < 100; i++) atOnce(names.accept(bytes("x".repeat(8192))));
    atOnce(names.accept(bytes("\0next\0")));
    expect([names.whole, got]).toEqual([false, []]);
  });

  test("aFolderThatCantBeReadMayHoldFiles", () => {
    const top = temp(), n = new NestedRepositories();
    dir(top, "empty");
    file(dir(top, "closed") + "/x");
    for (const e of [nested("empty"), nested("missing"), nested("file", "100644"), nested("closed")]) n.entry(e);
    chmodSync(top + "/closed", 0);
    atOnce(n.keepThoseWithFiles(top));
    expect(n.isEmpty).toBeFalse();
    atOnce(n.added(bytes("empty")));
    atOnce(n.added(bytes("missing/x")));
    expect(n.replaced).toBeNull();
    atOnce(n.added(bytes("CLOSED")));
    expect(n.replaced).toBe("closed");
  });

  test("the first recorded one that a name meets", () => {
    const ask = (recorded: (string | Buffer)[], ...added: (string | Buffer)[]): string | null => {
      const n = new NestedRepositories();
      for (const r of recorded) n.entry(nested(r));
      for (const a of added) atOnce(n.added(bytes(a as string)));
      return n.replaced;
    };
    const all = ["b/c/d", "b/a", "b/c", "x"];
    for (const [added, first] of [["b", "b/c/d"], ["B/C", "b/c/d"], ["b/c/e", "b/c"], ["b/a/x/y", "b/a"], ["bx", null], ["b/ab", null], ["x/", "x"],
      [Buffer.from([0x62, 0x2f, 0xff]), "b/c/d"], [Buffer.from([0xff]), "b/c/d"]] as const)
      expect(ask(all, added), String(added)).toBe(first);
    expect(ask([Buffer.from([0x71, 0xff]), "x"], "x")).not.toBe("x"); // may be any name
    const n = new NestedRepositories(), t0 = performance.now();
    for (let i = 0; i <= MAX; i++) n.entry(nested("nested/n" + i));
    expect(n.tooMany).toBeTrue();
    for (let i = 0; i < 20_000; i++) atOnce(n.added(bytes("nested/other" + i)));
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

/**
 * Spec 227: api.git add, restore and unstaging of a folder leave the same index and files as plain git, except for hidden files, which stay as
 * they were. Random repositories from a fixed seed; more of them with JHARNESS_GIT_DIFFERENTIAL=500 and JHARNESS_SEED=7.
 */
describe("GitDifferentialTest", () => {
  const REPOSITORIES = Number(process.env["JHARNESS_GIT_DIFFERENTIAL"] ?? 25), SEED = Number(process.env["JHARNESS_SEED"] ?? 227);
  let tmp: string, home: string;
  beforeEach(() => { tmp = temp(); home = dir(tmp, "home"); });

  const git = (at: string, ...args: string[]): Ran => tryGit(at, args);
  const copy = (from: string, to: string): void => { expect(Bun.spawnSync(["/bin/cp", "-R", "-P", "-p", from, to], { env: {} }).exitCode).toBe(0); };
  /** The index by path: mode, hash and stage of each entry, and whether it is only marked to be added. */
  function index(root: string): Map<string, string> {
    const m = new Map<string, string>(), names = (...more: string[]): Set<string> =>
      new Set(git(root, "diff", "--cached", "--name-only", "-z", ...more).text.split("\0"));
    for (const e of git(root, "ls-files", "-s", "-z").text.split("\0").filter(Boolean)) {
      const tab = e.indexOf("\t"), n = e.slice(tab + 1), had = m.get(n);
      m.set(n, (had === undefined ? "" : had + ",") + e.slice(0, tab));
    }
    for (const n of names("--ita-visible-in-index").difference(names())) if (m.has(n)) m.set(n, m.get(n) + " (add -N)");
    return m;
  }
  const related = (a: string, b: string): boolean => a.startsWith(b + "/") || b.startsWith(a + "/");
  /**
   * Where the index isn't the one plain git left, with hidden files as before. Not compared: a file that shares a name with a hidden file's folder,
   * which stays out with it, and what that file would have replaced.
   */
  function indexDiffers(ours: string, plain: string, inside: string, before: Map<string, string>): string[] {
    const policy = policyFor(`${ours}/${inside}`, home), want = index(plain), got = index(ours),
      all = [...new Set([...before.keys(), ...want.keys(), ...got.keys()])];
    const kept = all.filter(p => p.startsWith(inside) && policy(p.slice(inside.length)));
    return all.filter(p => kept.includes(p) ? before.get(p) !== got.get(p)
      : !kept.some(h => related(p, h) || all.some(q => related(p, q) && related(q, h))) && want.get(p) !== got.get(p))
      .map(p => `${JSON.stringify(p)}: before ${before.get(p)}, plain git ${want.get(p)}, here ${got.get(p)}`);
  }
  const REQUESTS = { add: { op: "add", paths: ["."] }, unstage: { op: "restore", staged: true, paths: ["."] },
    restore: { op: "restore", paths: ["."] } } as const;
  const PLAIN = { add: ["add", "."], unstage: ["restore", "--staged", "."], restore: ["restore", "."] } as const;
  const OPS = ["add", "unstage", "restore"] as const;

  test("foldersAreTreatedAsPlainGitTreatsThem", async () => {
    const wrong: string[] = [];
    let restored = 0;
    for (let i = 0; i < REPOSITORIES; i++) {
      const g = new Gen(SEED + i), secrets = g.below(3) === 0, base = `${tmp}/r${i}`;
      // The workspace is the repository, or a folder in it.
      const inside = g.below(4) === 0 ? "ws/" : "", names = (secrets ? [...VISIBLE, ...SECRET] : VISIBLE).map(n => inside + n);
      if (inside !== "") names.push("above.txt", "z", "outer/.env");
      build(base, g, names, inside);
      dir(base, inside);
      const before = index(base);
      for (const op of OPS) {
        const ours = tmp + "/ours", plain = tmp + "/plain", what = `seed ${SEED + i} ${op}`;
        copy(base, ours);
        copy(base, plain);
        const at = dir(ours, inside).replace(/\/$/, ""),
          a = await (await gitIn(at, { sandbox: await boxOf(ours, home) })).run(REQUESTS[op], policyFor(at, home));
        let r = git(`${plain}/${inside}`, ...PLAIN[op]);
        // It refuses without files in HEAD, and for a conflicted file HEAD doesn't have; git reset does both.
        if (op === "unstage" && r.code !== 0 && a.exitCode === 0) r = git(`${plain}/${inside}`, "reset", "-q", "--", ".");
        const say = (s: string): void => { wrong.push(`${what}: ${s}`); };
        if (op === "restore" && [...before.values()].some(v => v.endsWith("(add -N)"))) {
          // Plain git empties a file that is only marked to be added; api.git leaves it alone.
          if ([...index(ours).keys()].join("\0") !== [...before.keys()].join("\0")) say("the index changed");
        } else if (op === "restore" && r.code !== 0 && a.exitCode === 0 && a.output.includes("Not restored")) {
          // Plain git stops at a conflicted file; api.git had already left that one alone.
        } else if (op === "restore" && r.text.includes("unable to create symlink")) {
          // A link only marked to be added has no target yet; api.git leaves such a file alone.
          if (a.exitCode !== 0) say(a.output);
        } else {
          if ((r.code === 0) !== (a.exitCode === 0)) say(`${r.text} / ${a.output}`);
          indexDiffers(ours, plain, inside, before).forEach(say);
          if (op === "restore" && !secrets && !a.output.includes("Not restored")) {
            restored++;
            const [x, y] = [git(plain, "status", "--porcelain").text, git(ours, "status", "--porcelain").text];
            if (x !== y) say(`status ${x} / ${y}`);
          }
        }
        remove(ours);
        remove(plain);
      }
      remove(base);
    }
    expect(wrong).toEqual([]);
    expect(restored).toBeGreaterThan(REPOSITORIES / 4);
  }, 60_000 + REPOSITORIES * 5000);

  // Names that are one file on a macOS disk and two in an index: a rename that changes only the case, entries that differ only in case, and an
  // accented letter written as one character or two.
  test("namesThatDifferInCaseOrAccentsAreTreatedAsPlainGitTreatsThem", async () => {
    const nfd = "e\u0301.txt", nfc = "\u00e9.txt";
    for (const setup of ["case rename", "case entries", "decomposed file", "decomposed entry", "both entries"]) {
      const base = repository(tmp + "/n"), put = (p: string, t = "1\n"): string => file(`${base}/${p}`, t);
      put("other.txt");
      const blob = sh(base, "hash-object", "-w", "other.txt");
      const entry = (name: string): string => sh(base, "-c", "core.precomposeunicode=false", "-c", "core.ignorecase=false", "update-index", "--add",
        "--cacheinfo", `100644,${blob},${name}`);
      put(setup.startsWith("case") ? "readme.md" : setup === "both entries" ? nfc : nfd);
      for (const e of { "case entries": ["README.md"], "decomposed entry": [nfd], "both entries": [nfd, nfc] }[setup] ?? []) entry(e);
      if (setup.startsWith("case")) git(base, "add", "readme.md");
      git(base, "add", "other.txt");
      git(base, "commit", "-q", "-m", "base");
      for (const f of ["other.txt", "readme.md", nfd, nfc]) if (existsSync(`${base}/${f}`)) put(f, "2\n");
      if (setup === "case rename") renameSync(base + "/readme.md", base + "/README.md");
      let before = index(base);
      for (const op of OPS) {
        const from = tmp + "/from", ours = tmp + "/ours", plain = tmp + "/plain";
        copy(base, from);
        if (op === "unstage") { git(from, "add", "-A"); before = index(from); }
        copy(from, ours);
        copy(from, plain);
        const a = await (await gitIn(ours, { sandbox: await boxOf(ours, home) })).run(REQUESTS[op], policyFor(ours, home)), r = git(plain, ...PLAIN[op]),
          what = `${setup}, ${op}: ${r.text} / ${a.output}`;
        expect(a.exitCode === 0, what).toBe(r.code === 0);
        expect(indexDiffers(ours, plain, "", before), what).toEqual([]);
        expect(git(ours, "status", "--porcelain").text, what).toBe(git(plain, "status", "--porcelain").text);
        [from, ours, plain].forEach(remove);
      }
      remove(base);
    }
  });
});
