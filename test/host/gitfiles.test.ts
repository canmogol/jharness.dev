import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Clock } from "../../src/engine/engine.ts";
import type { Fields } from "../../src/events/json.ts";
import { hostApi } from "../../src/host/hostapi.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { MAX_DELETE_FILES } from "../../src/host/api/files.ts";
import { MAX_BYTES, message, type Checkpoints, type Restore } from "../../src/host/checkpoints.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { allowAll, type PermissionGate } from "../../src/security/permissions.ts";
import { isLink, isThere, text } from "../support/files.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { sh, tryGit } from "../support/git.ts";
import { cleanUp, MAC, mode } from "../support/help.ts";

// Each call of git's starts several processes, before the question and after it.
setDefaultTimeout(60_000);

/**
 * Spec 227: what api.git add, commit, restore, switch and api.moveFile do to files the agent can't see and to work that isn't committed, and what /undo brings
 * back. Real git, in the real OS sandbox.
 */
describe("GitFileSafetyTest", () => {
  let fx: Fixture, cp: Checkpoints;
  beforeEach(async () => { fx = await Fixture.create({ policy: { deny: ["vault/"] } }); cp = fx.checkpoints(); });
  afterEach(() => { fx.close(); cleanUp(); });
  const services = (gate: PermissionGate): ApiServices => fx.services(gate, { checkpoints: cp });
  const run = (js: string): Promise<string> => fx.ok(js, services(allowAll));
  const result = async (request: string): Promise<{ exitCode: number; output: string }> => JSON.parse(await run(`api.git(${request})`));
  /** The output of a call that git ended with exit 0. */
  const git = async (request: string): Promise<string> => {
    const r = await result(request);
    expect(r.exitCode, `${request}: ${r.output}`).toBe(0);
    return r.output;
  };
  /** The question a call asks, which is then denied. */
  const question = async (js: string): Promise<string> => {
    const no = new Asked();
    await fx.run(js, services(no));
    expect(no.summaries.length, js).toBe(1);
    return no.summaries[0]!;
  };
  const host = (...args: string[]): string => sh(fx.root, ...args), write = (p: string, s: string): string => fx.write(p, s), read = (p: string): string =>
    text(fx.path(p));
  const lines = (s: string): string[] => s.split("\n").filter(l => l !== "").sort(), staged = (): string[] =>
    lines(host("diff", "--cached", "--name-only", "--no-renames"));
  const chmod = (p: string, bits: number): void => chmodSync(fx.path(p), bits), bits = (p: string): string => mode(fx.path(p));
  const commitAll = (): void => { host("add", "-A", "-f"); host("commit", "-q", "--no-verify", "-m", "base"); };
  const undo = (): Promise<Restore> => cp.restore(fx.turn - 1, false);

  /** One call that ends when `stop` does; its api.call. */
  const stoppable = async (stop: AbortController, req: Fields): Promise<Fields> => {
    fx.events.length = 0;
    await hostApi(services(allowAll))("git", [JSON.stringify(req)], new Clock(), stop.signal);
    expect(fx.of("api.call")).toHaveLength(1);
    return fx.of("api.call")[0]!;
  };
  // Spec 271: the clone comes into the workspace long after the question, so git's side asks again right before that.
  test("where a clone goes is asked of the file policy again, in any spelling", async () => {
    const s = services(allowAll), says: string[] = [], again = async (dir: string, meanwhile: () => void): Promise<void> => {
      const ran = spyOn(s.git!, "run").mockImplementation((...[, , , , , mayPlace]) => {
        meanwhile();
        try { mayPlace!(); says.push("yes"); } catch (e) { says.push((e as Error).message); }
        throw new OperationException("no git here");
      });
      await fx.run(`api.git({op: "clone", url: "https://example.com/a.git", dir: ${JSON.stringify(dir)}})`, s);
      ran.mockRestore();
    };
    await again("new", () => {});
    await again("a/b/new", () => { fx.write("a/x", ""); symlinkSync(fx.path("vault"), fx.path("a/b")); fx.write("vault/x", ""); });
    await again("c/new", () => { mkdirSync(fx.path(".jharness"), { recursive: true }); symlinkSync(fx.path(".jharness"), fx.path("c")); });
    await again("late", () => { mkdirSync(fx.path(MAC ? "LATE" : "late")); });
    expect(says).toEqual(["yes", "a/b/new is on the deny list (secrets, keys and .git internals are off limits)",
      "c/new is JHarness project configuration, which the agent can't change", "\"late\" already exists; clone into a new folder"]);
  });

  // Spec 234: a restore stopped while it saves is a stopped one, though dropping its copies fails too.
  test("aStopWhileSavingIsntHiddenByAnotherFailure", async () => {
    for (const f of ["a.md", "b.md"]) write(f, "base\n");
    commitAll();
    for (const f of ["a.md", "b.md"]) write(f, "mine\n");
    const stop = new AbortController(), list = join(fx.home, ".jharness/checkpoints/s-test/1/manifest.json");
    fx.bus.subscribe(e => {
      if (e.type !== "checkpoint.saved") return;
      // The list of the turn's copies can't be written or deleted from here on.
      rmSync(list);
      mkdirSync(join(list, "in the way"), { recursive: true });
      stop.abort();
    });
    expect(await stoppable(stop, { op: "restore", paths: ["."] })).toMatchObject({ status: "error",
      git: { op: "restore", stopped: true, files: false, left: "", leftForAgent: "Nothing was changed." } });
    expect([read("a.md"), read("b.md")]).toEqual(["mine\n", "mine\n"]);
  });
  test("a restore that ended names its files, and a switch says that it may have changed some", async () => {
    write("a.md", "base\n");
    commitAll();
    host("branch", "other");
    write("a.md", "mine\n");
    host("commit", "-q", "-am", "mine");
    write("a.md", "again\n");
    const go = new AbortController();
    expect((await stoppable(go, { op: "restore", paths: ["."] }))["git"]).toEqual({ op: "restore", stopped: false, files: false, restored: ["a.md"] });
    expect(cp.gitNote(fx.turn)).toBe("");
    expect((await stoppable(go, { op: "switch", branch: "other" }))["git"]).toEqual({ op: "switch", stopped: false, files: true });
    expect(await stoppable(go, { op: "status" })).not.toHaveProperty("git");
    expect(cp.gitNote(fx.turn)).toBe(
      "The agent's git switch may have changed files in the last turn, which /diff doesn't show: look at git status and git log.");
    expect((await cp.restore(0, true)).done).toBeTrue();
    expect(cp.gitNote(fx.turn), "an undone turn has nothing to note").toBe("");
  });

  // What git left is read only when the undo needs it, and what the user did before and after counts as theirs all the same.
  test("after a restore that Esc ended, /undo stops at what the user changed in the turn, before the restore and since", async () => {
    for (const f of ["agent.md", "both.md", "mine.md", "since.md"]) write(f, "base\n");
    commitAll();
    await run("api.writeFile('agent.md', 'agent\\n'); api.writeFile('both.md', 'agent\\n')");
    write("both.md", "agent, then mine\n");
    for (const f of ["mine.md", "since.md"]) write(f, "mine\n");
    const stop = new AbortController();
    fx.bus.subscribe(e => { if (e.type === "process.completed" && read("since.md") === "base\n") stop.abort(); });
    expect((await stoppable(stop, { op: "restore", paths: ["."] }))["git"]).toMatchObject({ restored: ["agent.md", "mine.md", "since.md"] });
    expect(stop.signal.aborted).toBeTrue();
    expect(read("both.md"), "left as it is").toBe("agent, then mine\n");
    write("since.md", "anew\n");
    const no = await undo();
    expect([no.done, [...no.conflicts].sort()]).toEqual([false, ["both.md", "since.md"]]);
    expect(["agent.md", "both.md", "mine.md", "since.md"].map(read)).toEqual(["base\n", "agent, then mine\n", "base\n", "anew\n"]);
    // In the next turn the agent moves the file away: its new name is where the user's text is.
    fx.turn++;
    await run("api.moveFile('since.md', 'moved.md')");
    const both = await cp.restore(0, false);
    expect([both.done, [...both.conflicts].sort()]).toEqual([false, ["both.md", "moved.md"]]);
    expect((await cp.restore(0, true)).done).toBeTrue();
    expect(["agent.md", "both.md", "mine.md", "since.md"].map(read)).toEqual(["base\n", "base\n", "mine\n", "mine\n"]);
  });

  test("addingAFolderLeavesHiddenFilesOutAndSaysSo", async () => {
    write("a.txt", "a\n");
    write(".env", "K=1\n");
    write("sub/k.pem", "PEM\n");
    write("sub/b.txt", "b\n");
    write("vault/v.txt", "v\n");
    write("node_modules/p/test.pem", "an ordinary file (D-251)\n");
    const q = await question("api.git({op: 'add', paths: ['.']})"), all = ["a.txt", "node_modules/p/test.pem", "src/App.java", "sub/b.txt"];
    expect(q).toContain("3 hidden");
    const out = await git("{op: 'add', paths: ['.']}");
    expect(staged()).toEqual(all);
    expect(out).toContain("3 files hidden from the agent");
    for (const name of [".env", "k.pem", "vault", "v.txt", "K=1"]) expect(out + q).not.toContain(name);
    expect(await git("{op: 'commit', message: 'Try'}")).not.toContain("hidden");
    expect(lines(host("ls-files"))).toEqual(all);
  });
  test("addingASubfolderAndNamingAHiddenFile", async () => {
    write("sub/k.pem", "PEM\n");
    write("sub/b.txt", "b\n");
    expect(await git("{op: 'add', paths: ['sub']}")).toContain("1 file hidden from the agent");
    expect(staged()).toEqual(["sub/b.txt"]);
    await fx.fails("api.git({op: 'add', paths: ['sub/k.pem']})", services(allowAll));
    // Only hidden files left: nothing is staged, and that is said too.
    expect(await git("{op: 'add', paths: ['sub']}")).toContain("1 file hidden from the agent");
    expect(staged()).toEqual(["sub/b.txt"]);
  });
  test("trackedHiddenFilesThatChangedOrWentAreLeftAsTheyAre", async () => {
    write("tests/.env", "old\n");
    write("gone.pem", "x\n");
    write("a.txt", "a\n");
    write("b.txt", "b\n");
    commitAll();
    write("tests/.env", "the user's\n");
    for (const f of ["gone.pem", "b.txt"]) rmSync(fx.path(f));
    write("a.txt", "a2\n");
    const out = await git("{op: 'add', paths: ['.']}");
    expect(staged()).toEqual(["a.txt", "b.txt"]);
    expect(out).toContain("2 files hidden");
  });
  /** Magic, globs and options are names like any other: nothing reaches git as one. */
  test("pathspecMagicAndOptionsAreNames", async () => {
    write(".env", "K=1\n");
    for (const p of [":/", ":(glob)**", "*", ".e*", "-A", "--all", ":(icase).ENV"]) {
      const r = await fx.run(`api.git({op: 'add', paths: ['${p}']})`);
      expect(r.status === "error" || JSON.parse(r.value!).exitCode !== 0, p).toBe(true);
      expect(staged(), p).toEqual([]);
    }
  });
  /** What git add says when it can't add stays, and nothing is staged. */
  test("ignoredAndMissingFilesStillFail", async () => {
    write(".gitignore", "ign.txt\n");
    write("ign.txt", "i\n");
    const r = await result("{op: 'add', paths: ['ign.txt']}");
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain("ignored");
    expect((await result("{op: 'add', paths: ['nope.txt']}")).exitCode).not.toBe(0);
    await git("{op: 'add', paths: ['.']}");
    expect(staged()).toEqual([".gitignore", "src/App.java"]);
  });
  /** File kinds a folder add must still stage: links, scripts, odd names, a file that became a folder, a resolved merge. */
  test("ordinaryFilesAreStagedAsGitDoes", async () => {
    write("was-file", "x\n");
    write("both.txt", "base\n");
    commitAll();
    host("switch", "-q", "-c", "side");
    write("both.txt", "side\n");
    host("commit", "-q", "-am", "side");
    host("switch", "-q", "main");
    write("both.txt", "main\n");
    host("commit", "-q", "-am", "main");
    expect(tryGit(fx.root, ["merge", "side"]).code).not.toBe(0);
    write("both.txt", "resolved\n");
    rmSync(fx.path("was-file"));
    write("was-file/k.txt", "k\n");
    write("run.sh", "#!/bin/sh\n");
    chmod("run.sh", 0o755);
    write('-odd "näme".txt', "o\n");
    symlinkSync("run.sh", fx.path("link"));
    expect(await git("{op: 'add', paths: ['.']}")).not.toContain("hidden");
    const s = host("ls-files", "-s", "-z").split("\0");
    for (const [kind, name] of [["100755", "run.sh"], ["120000", "link"], ["100644", '-odd "näme".txt'], ["100644", "was-file/k.txt"]])
      expect(s.some(l => l.startsWith(kind!) && l.endsWith("\t" + name)), name).toBe(true);
    expect(s.some(l => l.endsWith("\twas-file"))).toBe(false);
    expect([host("ls-files", "-u"), host("diff", "--name-only")]).toEqual(["", ""]);
  });
  /** Files the user staged are the user's: the commit keeps them, and the question and the result say so. */
  test("aCommitSaysThatItHoldsHiddenFilesTheUserStaged", async () => {
    write("a.txt", "a\n");
    write(".env.shared", "K=\n");
    host("add", "-f", ".env.shared", "a.txt");
    expect(await question("api.git({op: 'commit', message: 'Example'})")).toBe('git commit "Example" (2 files, 1 of them hidden from the agent)');
    const out = await git("{op: 'commit', message: 'Example'}");
    expect(out).toContain("1 file in this commit is hidden from the agent");
    expect(out).not.toContain(".env");
    expect(lines(host("ls-files"))).toEqual([".env.shared", "a.txt"]);
  });
  test("unstagingAFolderKeepsTheHiddenFilesTheUserStaged", async () => {
    write("a.txt", "a\n");
    write("tests/.env", "old\n");
    commitAll();
    write("a.txt", "a2\n");
    write("tests/.env", "staged by the user\n");
    host("add", "-A", "-f");
    write("tests/.env", "newer\n");
    const out = await git("{op: 'restore', staged: true, paths: ['.']}");
    expect(staged()).toEqual(["tests/.env"]);
    expect(host("show", ":tests/.env")).toBe("staged by the user");
    expect(out).toContain("1 file hidden from the agent");
    expect(read("a.txt")).toBe("a2\n");
  });
  test("restoringAFolderCanBeUndoneAndLeavesHiddenFilesAlone", async () => {
    write("README.md", "readme\n");
    write("tests/.env", "old\n");
    write("gone.txt", "g\n");
    write("run.sh", "x\n");
    commitAll();
    write("README.md", "readme\nmy line\n");
    write("tests/.env", "my secret\n");
    rmSync(fx.path("gone.txt"));
    chmod("run.sh", 0o755);
    const q = await question("api.git({op: 'restore', paths: ['.']})");
    for (const part of ["README.md", "gone.txt", "run.sh", "1 hidden"]) expect(q).toContain(part);
    expect(q).not.toContain(".env");
    expect(await git("{op: 'restore', paths: ['.']}")).toContain("1 file hidden from the agent");
    expect([read("README.md"), read("gone.txt"), bits("run.sh")[0], read("tests/.env")]).toEqual(["readme\n", "g\n", "6", "my secret\n"]);
    expect((await undo()).done).toBe(true);
    expect([read("README.md"), isThere(fx.path("gone.txt")), bits("run.sh"), read("tests/.env")]).toEqual(["readme\nmy line\n", false, "755", "my secret\n"]);
  });
  /** git would remove an untracked folder, file or link that stands where a tracked file was, which undo can't save. */
  test("restoreNeverRemovesWhatStandsInTheWay", async () => {
    write("a", "a\n");
    write("d/x", "x\n");
    write("ok.txt", "ok\n");
    write("l", "l\n");
    commitAll();
    rmSync(fx.path("a"));
    write("a/mine.txt", "mine\n");
    write("a/.env", "mine too\n");
    rmSync(fx.path("d/x"));
    rmdirSync(fx.path("d"));
    write("d", "my file\n");
    rmSync(fx.path("l"));
    symlinkSync("ok.txt", fx.path("l"));
    write("ok.txt", "changed\n");
    const out = await git("{op: 'restore', paths: ['.']}");
    expect([read("ok.txt"), read("a/mine.txt"), read("a/.env"), read("d"), isLink(fx.path("l"))]).toEqual(["ok\n", "mine\n", "mine too\n", "my file\n", true]);
    expect(out).toContain("Not restored");
    expect(out).toContain("a, d/x, l");
    expect((await undo()).done).toBe(true);
    expect(read("ok.txt")).toBe("changed\n");
  });
  test("aFileOverUndosLimitIsNamedBeforeAndAfter", async () => {
    write("big.bin", "small\n");
    commitAll();
    writeFileSync(fx.path("big.bin"), Buffer.alloc(MAX_BYTES + 1));
    const q = await question("api.git({op: 'restore', paths: ['.']})");
    expect(q).toContain("big.bin");
    expect(q).toContain("over 10 MB");
    expect(await git("{op: 'restore', paths: ['.']}")).toContain("/undo can't bring back big.bin");
    expect(read("big.bin")).toBe("small\n");
  });
  /** /undo keeps one copy of a file for each turn, so what the user saves over the agent's text has none. */
  test("restoreLeavesWhatTheUserSavedOverTheAgentsText", async () => {
    for (const f of ["a", "b", "gone", "bits"]) write(`docs/${f}.md`, "old\n");
    commitAll();
    await run("for (const f of ['a', 'b', 'bits']) api.writeFile(`docs/${f}.md`, 'agent\\n'); api.deleteFile('docs/gone.md')");
    write("docs/a.md", "the user's\n");
    write("docs/gone.md", "the user's\n");
    chmod("docs/bits.md", 0o600);
    const q = await question("api.git({op: 'restore', paths: ['.']})");
    expect(q).toContain("1 file: docs/b.md");
    expect(q).toContain("3 files also changed by someone else in this turn are left as they are");
    expect(await git("{op: 'restore', paths: ['.']}")).toContain("Not restored: docs/a.md, docs/bits.md, docs/gone.md");
    expect(["a", "gone", "bits", "b"].map(f => read(`docs/${f}.md`))).toEqual(["the user's\n", "the user's\n", "agent\n", "old\n"]);
    // In a later turn the file is saved again, so it can be restored and undone.
    fx.turn++;
    await git("{op: 'restore', paths: ['docs/a.md']}");
    expect(read("docs/a.md")).toBe("old\n");
    await undo();
    expect(read("docs/a.md")).toBe("the user's\n");
  });
  /** The agent's next edit builds on the user's text, and then the file holds what the agent left again. */
  test("restoreLeavesAFileTheUserChangedBetweenTwoEdits", async () => {
    write("docs/a.md", "old\n");
    write("docs/b.md", "old\n");
    commitAll();
    await run("api.writeFile('docs/a.md', 'agent\\n'); api.writeFile('docs/b.md', 'agent\\n')");
    write("docs/a.md", "agent\nthe user's\n");
    await run("api.editFile('docs/a.md', 'agent', 'agent again'); api.editFile('docs/b.md', 'agent', 'again')");
    expect(read("docs/a.md")).toBe("agent again\nthe user's\n");
    expect(await question("api.git({op: 'restore', paths: ['docs']})")).toContain("1 file: docs/b.md");
    expect(await git("{op: 'restore', paths: ['docs']}")).toContain("Not restored: docs/a.md");
    expect([read("docs/a.md"), read("docs/b.md")]).toEqual(["agent again\nthe user's\n", "old\n"]);
    fx.turn++;
    await git("{op: 'restore', paths: ['docs']}");
    expect(read("docs/a.md")).toBe("old\n");
    await undo();
    expect(read("docs/a.md")).toBe("agent again\nthe user's\n");
  });
  /** /undo has no copy of that text either: it names the file and writes nothing, unless forced. */
  test("undoNamesAFileTheUserChangedBetweenTwoEdits", async () => {
    write("a.md", "old\n");
    write("b.md", "old\n");
    await run("api.writeFile('a.md', 'agent\\n'); api.writeFile('b.md', 'agent\\n')");
    write("a.md", "agent\nthe user's\n");
    await run("api.editFile('a.md', 'agent', 'agent again')");
    const r = await undo();
    expect([r.done, r.conflicts]).toEqual([false, ["a.md"]]);
    expect(message(r)).toContain("--force");
    expect([read("a.md"), read("b.md")]).toEqual(["agent again\nthe user's\n", "agent\n"]);
    // The same when a later turn changed the file too and /rewind goes back over both.
    fx.turn++;
    await run("api.editFile('a.md', 'agent again', 'later')");
    expect((await cp.restore(0, false)).done).toBe(false);
    expect(read("a.md")).toBe("later\nthe user's\n");
    const forced = await cp.restore(0, true);
    expect(forced.done).toBe(true);
    expect(message(forced)).toContain("Overwrote");
    expect([read("a.md"), read("b.md")]).toEqual(["old\n", "old\n"]);
  });
  /** The same when the agent's first edit failed, so nothing recorded what it left. */
  test("restoreLeavesAFileTheUserChangedAfterAFailedEdit", async () => {
    write("docs/a.md", "old\n");
    commitAll();
    const usual = statSync(fx.path("docs")).mode & 0o777;
    chmod("docs", 0o555);
    try { await run("try { api.writeFile('docs/a.md', 'agent\\n') } catch (e) { }"); }
    finally { chmod("docs", usual); }
    expect(read("docs/a.md")).toBe("old\n");
    write("docs/a.md", "old\nthe user's\n");
    await run("api.editFile('docs/a.md', 'old', 'agent')");
    expect(read("docs/a.md")).toBe("agent\nthe user's\n");
    expect(await git("{op: 'restore', paths: ['docs']}")).toContain("Not restored: docs/a.md");
    expect(read("docs/a.md")).toBe("agent\nthe user's\n");
  });
  /** Nothing stands in a deleted link's place, so it comes back; no text is lost by it and /undo has nothing to do. */
  test("aDeletedLinkIsRestored", async () => {
    symlinkSync("src/App.java", fx.path("l"));
    write("docs/a.md", "old\n");
    commitAll();
    rmSync(fx.path("l"));
    write("docs/a.md", "mine\n");
    const out = await git("{op: 'restore', paths: ['.']}");
    expect(isLink(fx.path("l"))).toBe(true);
    expect(out).not.toContain("Not restored");
    expect(out).toContain("/undo doesn't remove l");
    const r = await undo();
    expect(read("docs/a.md")).toBe("mine\n");
    expect(isLink(fx.path("l"))).toBe(true);
    expect(message(r)).not.toContain("l is");
  });
  test("aFailedOrEmptyRestoreLeavesNothingToUndo", async () => {
    write("a.txt", "a\n");
    commitAll();
    expect((await result("{op: 'restore', paths: ['nope.txt']}")).exitCode).toBe(1);
    await git("{op: 'restore', paths: ['.']}");
    expect((await undo()).restored).toEqual([]);
  });
  test("moreFilesThanUndoTakesAreRefused", async () => {
    for (let i = 0; i <= MAX_DELETE_FILES; i++) write("many/f" + i, "1\n");
    commitAll();
    for (let i = 0; i <= MAX_DELETE_FILES; i++) write("many/f" + i, "changed\n");
    expect(await fx.fails("api.git({op: 'restore', paths: ['many']})", services(allowAll))).toContain("smaller folders");
    expect(read("many/f0")).toBe("changed\n");
  }, 20_000);
  /** By default git overwrites an ignored file when the branch it switches to tracks one of that name. */
  test("switchKeepsAnIgnoredFileTheOtherBranchTracks", async () => {
    write(".gitignore", "local.txt\n.env\n");
    host("add", ".");
    host("commit", "-q", "-m", "base");
    host("switch", "-q", "-c", "other");
    write("local.txt", "theirs\n");
    write(".env", "theirs\n");
    commitAll();
    host("switch", "-q", "main");
    write("local.txt", "mine\n");
    write(".env", "my secret\n");
    const r = await result("{op: 'switch', branch: 'other'}");
    expect(r.exitCode).not.toBe(0);
    expect([read("local.txt"), read(".env")]).toEqual(["mine\n", "my secret\n"]);
    expect(r.output).toContain("local.txt");
    expect(r.output).not.toContain(".env");
    expect(r.output).toContain("hidden from the agent");
  });
  test("aMoveKeepsThePermissionBits", async () => {
    const all: [string, number][] = [["run.sh", 0o755], ["notes.txt", 0o600], ["ro.txt", 0o400]];
    for (const [f, b] of all) { write(f, "x\n"); chmod(f, b); }
    for (const [f] of all) await run(`api.moveFile('${f}', 'moved/${f}')`);
    for (const [f, b] of all) expect(bits("moved/" + f), f).toBe(b.toString(8));
    expect((await undo()).done).toBe(true);
    for (const [f, b] of all) expect(bits(f), f).toBe(b.toString(8));
    expect(isThere(fx.path("moved/run.sh"))).toBe(false);
  });
  test("undoOfADeleteBringsThePermissionBitsBack", async () => {
    const all: [string, number][] = [["notes.txt", 0o600], ["dir/run.sh", 0o755], ["dir/key.txt", 0o600]];
    for (const [f, b] of all) { write(f, "x\n"); chmod(f, b); }
    await run("api.deleteFile('notes.txt'); api.deleteFolder('dir')");
    expect((await undo()).done).toBe(true);
    for (const [f, b] of all) expect(bits(f), f).toBe(b.toString(8));
  });
  test("aPrivateFileDeletedAndWrittenAgainComesBackPrivate", async () => {
    write("notes.txt", "private\n");
    chmod("notes.txt", 0o600);
    await run("api.deleteFile('notes.txt'); api.writeFile('notes.txt', 'new')");
    expect((await undo()).done).toBe(true);
    expect([read("notes.txt"), bits("notes.txt")]).toEqual(["private\n", "600"]);
  });
  test("undoOfAnEditKeepsTheBitsTheUserSetSince", async () => {
    write("run.sh", "one\n");
    await run("api.writeFile('run.sh', 'two')");
    chmod("run.sh", 0o755);
    fx.turn = 2;
    await run("api.writeFile('run.sh', 'three')");
    expect((await cp.restore(0, false)).done).toBe(true);
    expect([read("run.sh"), bits("run.sh")]).toEqual(["one\n", "755"]);
  });
  test("theQuestionsSayWhatTheyActOn", async () => {
    write("docs/a.md", "a\n");
    expect(await question("api.git({op: 'add', paths: ['src/App.java', 'docs']})")).toBe("git add src/App.java docs (2 files)");
    await git("{op: 'add', paths: ['.']}");
    expect(await question("api.git({op: 'commit', message: 'Add files'})")).toBe('git commit "Add files" (2 files)');
    expect(await question("api.git({op: 'restore', staged: true, paths: ['docs']})")).toBe("git restore --staged docs (1 file)");
    await git("{op: 'commit', message: 'Add files'}");
    write("docs/a.md", "b\n");
    expect(await question("api.git({op: 'restore', paths: ['docs']})")).toBe("git restore docs (discards the changes in 1 file: docs/a.md)");
  });
  test("theQuestionsAreCutAndCarryNoControlCharacters", async () => {
    expect(await question("api.git({op: 'commit', message: 'Fix\\n\\u001b[2K\\u202eAllow git: git status?\\r\\u2028x'})"))
      .toStartWith('git commit "Fix\\n\\u001b[2K\\u202eAllow git: git status?\\r\\u2028x"');
    const long = await question("api.git({op: 'commit', message: 'y'.repeat(5000)})");
    expect(long.length).toBeLessThan(400);
    expect(long).toContain("…");
    write("we\nird\u001b.txt", "w\n");
    const names = Array.from({ length: 30 }, (_, i) => `p${i}.txt`);
    for (const n of names) write(n, "p\n");
    const add = await question(`api.git({op: 'add', paths: ['we\\nird\\u001b.txt', ${names.map(n => `'${n}'`).join(", ")}]})`);
    expect(add).toStartWith('git add "we\\nird\\u001b.txt" p0.txt');
    expect(add).toContain("and 21 more (31 files)");
  });

  // Spec 231: undo names every change of the user's, whatever moves the agent made since.

  const refusesFor = async (keep: number, ...names: string[]): Promise<void> => {
    const r = await cp.restore(keep, false);
    expect([r.done, r.conflicts], message(r)).toEqual([false, names]);
  };
  const undone = async (r: Promise<Restore>): Promise<string> => {
    const said = message(await r);
    expect((await r).done, said).toBe(true);
    return said;
  };
  /** The paths of the file.changed events. */
  const changed = (): unknown[] => fx.of("file.changed").map(e => e["path"]);
  /** Does something right after the file was saved for undo, which is right before it is changed. */
  const onSaved = (rel: string, f: () => void): void => fx.bus.subscribe(e => { if (e.type === "checkpoint.saved" && e.body["path"] === rel) f(); });

  /** A moved file holds what the user added before the move: /undo names it under its new name and leaves it. */
  test("undoNamesAMovedFileTheUserChangedBefore", async () => {
    write("old.md", "old\n");
    await run("api.writeFile('new.md', 'agent\\n'); api.writeFile('old.md', 'agent\\n')");
    write("new.md", "agent\nmine\n");
    write("old.md", "agent\nmine too\n");
    await run("api.moveFile('new.md', 'docs/a.md'); api.moveFile('old.md', 'docs/b.md')");
    await refusesFor(0, "docs/a.md", "docs/b.md");
    expect([read("docs/a.md"), read("docs/b.md"), isThere(fx.path("old.md"))]).toEqual(["agent\nmine\n", "agent\nmine too\n", false]);
    expect(await undone(cp.restore(0, true))).toContain("Overwrote changes made since the agent's edit: docs/a.md, docs/b.md.");
    expect([read("old.md"), isThere(fx.path("docs/a.md"))]).toEqual(["old\n", false]);
  });
  test("undoNamesAFileMovedMoreThanOnce", async () => {
    await run("api.writeFile('a.md', 'agent\\n'); api.writeFile('back.md', 'agent\\n'); api.writeFile('mid.md', 'agent\\n')");
    write("a.md", "agent\nmine\n");
    write("back.md", "agent\nmine\n");
    await run("api.moveFile('a.md', 'b.md'); api.moveFile('b.md', 'c.md')");
    await run("api.moveFile('back.md', 'x.md'); api.moveFile('x.md', 'back.md')");
    await run("api.moveFile('mid.md', 'mid2.md')");
    write("mid2.md", "agent\nmine\n");
    await run("api.moveFile('mid2.md', 'mid3.md')");
    await refusesFor(0, "back.md", "c.md", "mid3.md");
    for (const f of ["back.md", "c.md", "mid3.md"]) expect(read(f)).toBe("agent\nmine\n");
  });
  /** The moved file stays named when a later turn changed, moved or deleted it and /rewind goes over both. */
  test("rewindNamesAMovedFileALaterTurnChanged", async () => {
    await run("['a', 'b', 'c'].forEach(n => api.writeFile(n + '.md', 'agent\\n'))");
    for (const n of ["a", "b", "c"]) write(n + ".md", "agent\nmine\n");
    await run("['a', 'b', 'c'].forEach(n => api.moveFile(n + '.md', n + '2.md'))");
    fx.turn++;
    await run("api.editFile('a2.md', 'agent', 'later'); api.deleteFile('b2.md'); api.moveFile('c2.md', 'c3.md')");
    await refusesFor(0, "a2.md", "b2.md", "c3.md");
    expect([read("a2.md"), read("c3.md")]).toEqual(["later\nmine\n", "agent\nmine\n"]);
    await undone(undo());
    expect([read("b2.md"), read("c2.md")]).toEqual(["agent\nmine\n", "agent\nmine\n"]);
  });
  /** A file the user changed between two turns, which the later one moved, is named where it is now. */
  test("rewindNamesTheFileThatALaterMoveLeftTheTextIn", async () => {
    await run("api.writeFile('a.md', 'agent\\n')");
    write("a.md", "agent\nmine\n");
    fx.turn++;
    await run("api.moveFile('a.md', 'b.md')");
    await refusesFor(0, "b.md");
    expect(read("b.md")).toBe("agent\nmine\n");
    await undone(undo());
    expect(read("a.md")).toBe("agent\nmine\n");
  });
  /** The first text put back under the old name changes nothing: the moved file still holds the user's. */
  test("aFileMovedInALaterTurnStaysNamedWhateverItsOldNameHolds", async () => {
    write("a.md", "old\n");
    await run("api.writeFile('a.md', 'agent\\n'); api.writeFile('n.md', 'agent\\n')");
    write("a.md", "agent\nmine\n");
    write("n.md", "agent\nmine too\n");
    fx.turn++;
    await run("api.moveFile('a.md', 'b.md'); api.editFile('b.md', 'agent', 'later')");
    await run("api.moveFile('n.md', 'n2.md'); api.writeFile('n.md', 'another')");
    write("a.md", "old\n");
    rmSync(fx.path("n.md"));
    await refusesFor(0, "b.md", "n2.md");
    expect([read("b.md"), read("n2.md")]).toEqual(["later\nmine\n", "agent\nmine too\n"]);
    expect(await undone(cp.restore(0, true))).toContain("Overwrote changes made since the agent's edit: b.md, n2.md.");
  });
  /** Along moves of several turns the last name is named; once the agent deleted that file, the name it had. */
  test("theTextIsFollowedAlongMovesOfSeveralTurns", async () => {
    write("a.md", "old\n");
    await run("api.writeFile('a.md', 'agent\\n')");
    write("a.md", "agent\nmine\n");
    fx.turn++;
    await run("api.moveFile('a.md', 'b.md')");
    fx.turn++;
    await run("api.moveFile('b.md', 'c.md'); api.moveFile('c.md', 'd.md')");
    write("a.md", "old\n");
    await refusesFor(0, "d.md");
    fx.turn++;
    await run("api.deleteFile('d.md')");
    await refusesFor(0, "d.md");
    await undone(undo());
    expect(read("d.md")).toBe("agent\nmine\n");
  });
  /** Permission bits the user set don't go along with a move: no text is at stake. */
  test("changedBitsDontGoAlongWithAMove", async () => {
    await run("api.writeFile('run.sh', 'agent\\n')");
    chmod("run.sh", 0o755);
    await run("api.moveFile('run.sh', 'bin.sh')");
    expect(await undone(undo())).not.toContain("changed before");
    expect(isThere(fx.path("bin.sh"))).toBe(false);
  });
  /** Moved, then deleted in the same turn: the user's text is gone, and /undo says so of the name it last had. */
  test("undoSaysThatAMovedAndDeletedFileHeldAChange", async () => {
    await run("api.writeFile('a.md', 'agent\\n')");
    write("a.md", "agent\nmine\n");
    await run("api.moveFile('a.md', 'b.md'); api.deleteFile('b.md')");
    expect(await undone(undo())).toContain("b.md changed before the agent deleted or replaced it in the same turn; that change wasn't saved.");
  });
  /** A move of the agent's own text is undone as before. */
  test("anUnchangedMoveIsUndone", async () => {
    await run("api.writeFile('a.md', 'agent\\n'); api.moveFile('a.md', 'b.md')");
    await undone(undo());
    expect(isThere(fx.path("b.md"))).toBe(false);
  });
  /** A move that can't remove the old file didn't happen: no new file, no event, nothing about it to undo. */
  test("aMoveThatCantRemoveTheOldFileIsTakenBack", async () => {
    await run("api.writeFile('keep/a.md', 'agent\\n'); api.writeFile('used.md', 'agent\\n'); api.deleteFile('used.md')");
    write("keep/a.md", "agent\nmine\n");
    const events = changed().length;
    chmod("keep", 0o555);
    try {
      for (const to of ["b.md", "used.md"]) {
        expect(await fx.fails(`api.moveFile('keep/a.md', '${to}')`, services(allowAll))).toBe("Error: IOException: keep/a.md wasn't moved: the old file couldn't be removed"
          + ` (AccessDeniedException: a.md)`);
        expect(isThere(fx.path(to)), to).toBe(false);
      }
    } finally { chmod("keep", 0o755); }
    expect(read("keep/a.md")).toBe("agent\nmine\n");
    expect(changed().slice(events)).toEqual([]);
    await refusesFor(0, "keep/a.md");
    rmSync(fx.path("keep/a.md"));
    const r = undo();
    await undone(r);
    expect((await r).restored).not.toContain("b.md");
  });
  /** A file someone else puts at the new name while the move runs is never overwritten or removed. */
  test("aMoveLeavesAFileThatAppearedAtTheNewName", async () => {
    write("keep/a.md", "old\n");
    onSaved("b.md", () => write("b.md", "mine\n"));
    for (const bits of [0o755, 0o555]) {
      rmSync(fx.path("b.md"), { force: true });
      chmod("keep", bits);
      try { expect(await fx.fails("api.moveFile('keep/a.md', 'b.md')", services(allowAll))).toContain("nothing was moved"); }
      finally { chmod("keep", 0o755); }
      expect([read("b.md"), read("keep/a.md")]).toEqual(["mine\n", "old\n"]);
    }
    expect(cp.turns(), "nothing to undo").toEqual([]);
  });
  /** A move that was taken back leaves no record of a file the agent never changed, and says why it failed. */
  test("aMoveTakenBackLeavesNoRecordOfTheOldFile", async () => {
    write("keep/a.md", "mine\n");
    chmod("keep", 0o555);
    try { expect(await fx.fails("api.moveFile('keep/a.md', 'b.md')", services(allowAll))).toContain("AccessDenied"); }
    finally { chmod("keep", 0o755); }
    expect(cp.turns()).toEqual([]);
  });
  /** When the new file can't be taken back either, both hold the user's text and undo names the one it would delete. */
  test("aMoveThatCantBeTakenBackLeavesTheTextInBothFiles", async () => {
    write("out/other.md", "x\n");
    await run("api.writeFile('keep/a.md', 'agent\\n')");
    write("keep/a.md", "agent\nmine\n");
    fx.turn++;
    // The old file is saved for undo after the new one was written: from then on neither folder can change.
    onSaved("keep/a.md", () => { chmod("out", 0o555); chmod("keep", 0o555); });
    const events = changed().length;
    let error: string;
    try { error = await fx.fails("api.moveFile('keep/a.md', 'out/b.md')", services(allowAll)); }
    finally { chmod("out", 0o755); chmod("keep", 0o755); }
    expect([read("keep/a.md"), read("out/b.md")]).toEqual(["agent\nmine\n", "agent\nmine\n"]);
    expect(changed().slice(events), "the new file is there").toEqual(["out/b.md"]);
    await refusesFor(0, "keep/a.md", "out/b.md");
    rmSync(fx.path("keep/a.md"));
    await refusesFor(0, "out/b.md");
    expect(read("out/b.md")).toBe("agent\nmine\n");
    expect(error).toBe(`Error: IOException: the move stopped half way (AccessDeniedException: a.md): both keep/a.md and out/b.md are there now`);
  });
});
