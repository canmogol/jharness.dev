// What is read of a workspace for the prompt: the branch, instruction files, mentions; and the session's temp folder and its opening.
import { longestWait } from "../support/holds.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Folders from "../../src/agent/folderinstructions.ts";
import { FolderInstructions } from "../../src/agent/folderinstructions.ts";
import * as Head from "../../src/agent/githead.ts";
import * as Files from "../../src/agent/instructionfiles.ts";
import * as Mentions from "../../src/agent/mentions.ts";
import { Ended, Opening } from "../../src/agent/opening.ts";
import * as Temp from "../../src/agent/sessiontemp.ts";
import type { Event } from "../../src/events/bus.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { atOnce, mkfifo, watching } from "../support/files.ts";
import { chmod, cleanUp, dir, exists, file, link, temp } from "../support/help.ts";

afterEach(cleanUp);
const COMMIT = "3714d5d0a1b2c3d4e5f60718293a4b5c6d7e8f90";

describe("GitHeadTest", () => {
  const repo = (tmp: string, name: string, head: string): string => { file(join(tmp, name, ".git/HEAD"), head); return join(tmp, name); };
  const branch = (name: string): Head.Head => ({ name, detached: false });
  test("aPlainBranch", () => {
    const ws = repo(temp(), "shop", "ref: refs/heads/master\n");
    expect(Head.read(ws)).toEqual(branch("master"));
    file(join(ws, ".git/HEAD"), "ref: refs/heads/feature/login-form\n");
    expect(Head.read(ws)).toEqual(branch("feature/login-form"));
  });
  test("aDetachedHeadShowsTheShortCommit", () => {
    const ws = repo(temp(), "det", COMMIT + "\n");
    expect(Head.read(ws)).toEqual({ name: "3714d5d", detached: true });
    file(join(ws, ".git/HEAD"), COMMIT + "3714d5d0a1b2c3d4e5f60718\n");
    expect(Head.read(ws), "a SHA-256 repository").toEqual({ name: "3714d5d", detached: true });
    file(join(ws, ".git/HEAD"), "not a ref\n");
    expect(Head.read(ws), "anything else is no branch").toBeNull();
  });
  test("aSubfolderOfTheRepository", () => expect(Head.read(dir(repo(temp(), "mono", "ref: refs/heads/main\n"), "services/api"))).toEqual(branch("main")));
  test("aWorktreesGitFile", () => {
    const tmp = temp(), top = repo(tmp, "main-repo", "ref: refs/heads/master\n"), linked = dir(top, ".git/worktrees/wt");
    file(join(linked, "HEAD"), "ref: refs/heads/137-status-branch\n");
    file(join(tmp, "wt/.git"), `gitdir: ${linked}\n`);
    expect(Head.read(join(tmp, "wt"))).toEqual(branch("137-status-branch"));
    // A submodule's .git file names its folder relative to itself.
    file(join(top, ".git/modules/lib/HEAD"), "0123456789abcdef0123456789abcdef01234567\n");
    file(join(top, "lib/.git"), "gitdir: ../.git/modules/lib\n");
    expect(Head.read(join(top, "lib"))).toEqual({ name: "0123456", detached: true });
  });
  test("noRepository", () => {
    const tmp = temp(), ws = dir(tmp, "plain");
    expect(Head.read(dir(ws, "a/b")), "no .git between the workspace and the folders above it").toEqual(Head.read(tmp));
    file(join(ws, ".git"), "not a gitdir line\n");
    expect(Head.read(ws), "a .git file without gitdir").toBeNull();
    file(join(ws, ".git"), "gitdir: missing/folder\n");
    expect(Head.read(ws), "a gitdir that doesn't exist").toBeNull();
  });
  test("aLongNameComesBackWhole", () => {
    const name = "feature/" + "x".repeat(200);
    expect(Head.read(repo(temp(), "long", `ref: refs/heads/${name}\n`))?.name).toBe(name);
  });
  test("aHostileNameComesBackAsWrittenForTheCallerToEscape", () => {
    const evil = "x\x1b]0;pwned\x07\x1b[2J\u009b31m";
    expect(Head.read(repo(temp(), "evil", `ref: refs/heads/${evil}\n`))?.name).toBe(evil);
  });
  test("unsafeFilesAreNotRead", () => {
    const tmp = temp();
    expect(Head.read(repo(tmp, "big", `ref: refs/heads/${"y".repeat(Head.MAX_BYTES)}\n`)), "a HEAD over the size cap").toBeNull();
    dir(tmp, "linkhead/.git");
    link(join(tmp, "linkhead/.git/HEAD"), file(join(tmp, "elsewhere"), "ref: refs/heads/linked\n"));
    expect(Head.read(join(tmp, "linkhead")), "a HEAD that is a link").toBeNull();
    link(join(dir(tmp, "linkgit"), ".git"), join(repo(tmp, "real", "ref: refs/heads/real\n"), ".git"));
    expect(Head.read(join(tmp, "linkgit")), "a .git that is a link").toBeNull();
  });
  test("aFifoIsNotOpened", () => {
    const tmp = temp();
    mkfifo(join(dir(tmp, "fifo/.git"), "HEAD"));
    expect(atOnce(() => Head.read(join(tmp, "fifo")))).toBeNull();
  });
});

describe("SessionTempTest", () => {
  test("aFolderSwappedWhileItGoesTakesNothingOutside", async () => {
    const tmp = temp(), outside = dir(tmp, "outside"), t = Temp.create(), MANY = 300;
    const aside = dir(tmp, "aside"), folders = ["a", "b", "c"];
    for (let i = 0; i < MANY; i++) for (const d of [outside, ...folders.map(d => dir(t.dir, "tmp", d))]) writeFileSync(join(d, "f" + i), "x");
    let opens = 0;
    // A process of the session still writes there: before the delete opens a folder it was told of, the folder is a link to one outside with the same names.
    await watching(() => {
      const d = folders[opens++ - 1];
      if (d === undefined || !exists(join(t.dir, "tmp", d))) return;
      renameSync(join(t.dir, "tmp", d), join(aside, d));
      link(join(t.dir, "tmp", d), outside);
    }, () => t.close());
    await t.close();
    expect(opens).toBeGreaterThan(1);
    expect(readdirSync(outside).length, "every file outside is still there").toBe(MANY);
    expect(exists(t.dir)).toBe(false);
  });
  test("linksGoAndWhatTheyLeadToStays", async () => {
    const outside = dir(temp(), "outside"), keep = file(join(outside, "keep.txt"), "mine"), t = Temp.create();
    link(join(t.dir, "link"), outside);
    link(join(t.dir, "file"), keep);
    const readOnly = dir(t.dir, "tmp/mod/pkg");
    file(join(readOnly, "x.go"));
    chmod(readOnly, 0o555);
    await t.close();
    expect(exists(t.dir), "the folder is gone, its read-only one too").toBe(false);
    expect(readFileSync(keep, "utf8")).toBe("mine");
  });
  test("aFolderSwappedForALinkItselfStays", async () => {
    const outside = dir(temp(), "outside"), keep = file(join(outside, "keep.txt"), "mine"), t = Temp.create();
    rmSync(t.dir, { recursive: true });
    link(t.dir, outside);
    await t.close();
    expect(readFileSync(keep, "utf8")).toBe("mine");
    rmSync(t.dir, { force: true });
  });
});

describe("OpeningTest", () => {
  test("what was made goes, the newest first, whatever fails", async () => {
    const o = new Opening(), gone: string[] = [];
    o.keep(() => gone.push("log"));
    o.keep(() => { throw new Error("no"); });
    o.keep(async () => { await Bun.sleep(1); gone.push("proxy"); });
    await Promise.all([o.close(), o.close()]);
    expect(gone).toEqual(["proxy", "log"]);
  });
  test("an end breaks it off, also in a step that doesn't notice", async () => {
    const o = new Opening(), gone: string[] = [];
    o.processes({ end: async () => { gone.push("processes"); } });
    await o.end();
    expect(o.signal.aborted).toBe(true);
    expect(() => o.keep(() => gone.push("late"))).toThrow(Ended);
    expect(() => o.finish()).toThrow("the program is ending");
    await o.close();
    expect(() => o.keep(() => gone.push("later"))).toThrow(Ended);
    await o.close();
    expect(gone).toEqual(["processes", "late", "processes", "later"]);
  });
  test("an open session is left alone", async () => {
    const o = new Opening(), gone: string[] = [];
    o.keep(() => gone.push("log"));
    o.finish();
    await o.end();
    await o.close();
    expect([o.ended, gone]).toEqual([false, []]);
  });
});

const reasons = (all: readonly Files.Refused[]): string[] => all.map(r => `${r.path}: ${r.reason}`);
describe("InstructionFilesTest", () => {
  const read = (ws: string, listed: string[], deny: string[] = [], home: string | null = null, linked = new LinkedFiles()): Promise<Files.Loaded> =>
    Files.read(new FilePolicy(new Workspace(ws), { deny, home, linked }), listed);
  const names = (l: Files.Loaded): string[] => l.files.map(f => f.name);
  test("listedFilesThenJharnessMdLast", async () => {
    const ws = temp();
    file(join(ws, "AGENTS.md"), "agents");
    file(join(ws, "docs/STYLE.md"), "style");
    file(join(ws, "JHARNESS.md"), "jharness");
    const l = await read(ws, ["JHARNESS.md", "AGENTS.md", "CLAUDE.md", "docs/STYLE.md"]);
    expect([names(l), l.missing, l.refused]).toEqual([["AGENTS.md", "docs/STYLE.md", "JHARNESS.md"], ["CLAUDE.md"], []]);
    expect(l.files.at(-1)!.text).toBe("jharness");
    expect(names(await read(ws, [])), "an empty list still reads JHARNESS.md").toEqual(["JHARNESS.md"]);
  });
  test("refusesPathsOutsideOrOffLimits", async () => {
    const tmp = temp(), ws = dir(tmp, "ws"), outside = file(join(tmp, "outside.md"), "secret outside");
    file(join(ws, ".env"), "KEY=1");
    file(join(ws, ".jharness/settings.json"), "{}");
    dir(ws, "docs");
    link(join(ws, "LINK.md"), outside);
    link(join(ws, "SETTINGS.md"), join(ws, ".jharness/settings.json"));
    file(join(ws, "private.md"), "hidden");
    link(join(ws, "JHARNESS.md"), outside);
    const listed = [outside, "../outside.md", "docs/../../outside.md", ".env", ".jharness/settings.json", "docs", "LINK.md", "SETTINGS.md", "private.md",
      "~/x.md"];
    const l = await read(ws, listed, ["private.md"]), all = reasons(l.refused).join("\n");
    expect(names(l), "nothing is read: " + all).toEqual([]);
    expect(l.refused.map(r => r.path)).toEqual([...listed, "JHARNESS.md"]);
    for (const says of ["relative to the workspace", '".."', "deny list", "symlink", "not a regular file", ".jharness/"]) expect(all).toContain(says);
    expect(all).not.toContain("secret outside");
    expect(Files.line(l.refused[0]!)).toStartWith(`instruction file ${outside} isn't read: `);
  });
  test("linksInsideAreReadOnce", async () => {
    const ws = temp();
    link(join(ws, "CLAUDE.md"), file(join(ws, "AGENTS.md"), "shared"));
    expect(names(await read(ws, ["CLAUDE.md", "AGENTS.md"]))).toEqual(["CLAUDE.md"]);
  });
  test("what a deny-listed link leads to isn't read, by whatever name", async () => {
    const ws = temp(), linked = new LinkedFiles();
    linked.add(file(join(ws, "docs/STYLE.md"), "SECRET"), ".env");
    link(join(ws, "AGENTS.md"), "docs/STYLE.md");
    file(join(ws, "JHARNESS.md"), "jharness");
    const l = await read(ws, ["AGENTS.md", "docs/STYLE.md"], [], null, linked);
    expect([names(l), reasons(l.refused)]).toEqual([["JHARNESS.md"], ["AGENTS.md", "docs/STYLE.md"]
      .map(f => `${f}: ${f} is hidden from the agent and from every process, like the files on the deny list`)]);
  });
  test("sizeCaps", async () => {
    const ws = temp();
    for (const [n, size] of [["huge", (1 << 20) + 1], ["a", 40_000], ["b", 40_000], ["c", 1], ["JHARNESS", 40_000]] as const) file(join(ws, n + ".md"),
      n[0]!.repeat(size));
    const l = await read(ws, ["huge.md", "a.md", "b.md", "c.md"]), [a, b, j] = l.files.map(f => f.text) as [string, string, string];
    expect(names(l)).toEqual(["a.md", "b.md", "JHARNESS.md"]);
    expect(reasons(l.refused)[0]).toContain("larger than 1 MiB");
    expect(reasons(l.refused)[1]).toStartWith("c.md: the listed files already fill");
    expect(a).toEndWith("[cut at 32 KB]");
    expect(a.length + b.length - "\n[cut: the listed instruction files take at most 64 KB together]".length).toBe(Files.TOTAL_CHARS);
    expect(b).toEndWith("take at most 64 KB together]");
    expect(j, "JHARNESS.md has its own cap, outside the total").toEndWith("[cut at 32 KB]");
  });
  test("aFileLinkedIntoTheSessionHomesJharnessFolderIsRefused", async () => {
    const ws = temp(), home = dir(ws, "home"), secret = file(join(home, ".jharness/secrets"), "MARKER-SECRET");
    link(join(ws, "AGENTS.md"), secret);
    link(join(ws, "JHARNESS.md"), secret);
    const l = await read(ws, ["AGENTS.md"], [], home);
    expect([names(l), l.refused.length]).toEqual([[], 2]);
  });
  test("what isn't text or a plain file isn't read, and a swap after the check leads nowhere", async () => {
    const tmp = temp(), ws = dir(tmp, "ws");
    writeFileSync(join(ws, "bytes.md"), Buffer.from([0x61, 0xff]));
    mkfifo(join(ws, "fifo.md"));
    file(join(tmp, "out/x.md"), "outside");
    file(join(ws, "in/x.md"), "inside");
    const l = await watching(() => { if (exists(join(ws, "in/x.md")) && !exists(join(ws, "was"))) { renameSync(join(ws, "in"), join(ws, "was"));
      link(join(ws, "in"), join(tmp, "out")); } },
      () => read(ws, ["in/x.md", "bytes.md", "fifo.md"]));
    expect(reasons(l.refused)).toEqual(["in/x.md: can't be read as UTF-8 text", "bytes.md: can't be read as UTF-8 text", "fifo.md: not a regular file"]);
  });
});

describe("FolderInstructionsTest", () => {
  const folders = (ws: string, deny: string[], listed: string[], home: string | null = null, linked = new LinkedFiles()): FolderInstructions => {
    const f = new FolderInstructions(new FilePolicy(new Workspace(ws), { deny, home, linked }), true);
    f.register("main", () => listed);
    return f;
  };
  const paths = (t: Folders.Take): string[] => t.found.flatMap(x => x.files.map(l => l.path)),
    refused = (t: Folders.Take): string[] => reasons(t.found.flatMap(x => x.refused));
  const NOTHING: Folders.Take = { text: "", found: [] };
  test("nestedFoldersAndSeveralNames", async () => {
    const ws = temp(), f = folders(ws, [], ["AGENTS.md", "CLAUDE.md", "docs/LOCAL.md"]);
    for (const [p, t] of [["AGENTS.md", "web agents"], ["JHARNESS.md", "web jharness"], ["src/CLAUDE.md", "src claude"], ["src/AGENTS.md", "src agents"],
      ["src/docs/LOCAL.md", "not a per-folder name"],
      ["src/app/x.ts", "x"]] as const) file(join(ws, "web", p), t);
    f.touched("main", "web/src/app");
    const t = await f.take("main");
    expect(paths(t)).toEqual(["web/AGENTS.md", "web/JHARNESS.md", "web/src/AGENTS.md", "web/src/CLAUDE.md"]);
    expect(t.found.map(x => x.folder), "a folder without files has no entry").toEqual(["web", "web/src"]);
    expect(t.text).toContain(`# Instructions for web/ (web/AGENTS.md)\n\n${Folders.NOTE}\n\nweb agents`);
    expect(t.text.indexOf("web/JHARNESS.md")).toBeLessThan(t.text.indexOf("web/src/AGENTS.md"));
    expect(t.text).toContain("don't outrank the user");
    expect(t.text, "a listed path with a folder is not a name per folder").not.toContain("not a per-folder name");
    expect(Folders.event(t.found[0]!)).toEqual({ folder: "web/", listed: ["AGENTS.md", "CLAUDE.md", "JHARNESS.md"], files: ["web/AGENTS.md", "web/JHARNESS.md"],
      missing: [], refused: [], totalChars: 22,
      sizes: [{ path: "web/AGENTS.md", chars: 10, bytes: 10, cut: false }, { path: "web/JHARNESS.md", chars: 12, bytes: 12, cut: false }] });
  });
  test("oncePerAgent", async () => {
    const ws = temp(), f = folders(ws, [], ["AGENTS.md"]), take = async (agent: string, folder: string): Promise<string[]> => { f.touched(agent, folder);
      return paths(await f.take(agent)); };
    file(join(ws, "web/AGENTS.md"), "web");
    file(join(ws, "web/src/AGENTS.md"), "src");
    expect(await take("main", "web")).toEqual(["web/AGENTS.md"]);
    expect(await take("main", "web"), "nothing again").toEqual([]);
    expect(await take("main", "web/src")).toEqual(["web/src/AGENTS.md"]);
    f.register("sub-1", () => ["AGENTS.md"]);
    expect(await take("sub-1", "web/src"), "a subagent's own record").toEqual(["web/AGENTS.md", "web/src/AGENTS.md"]);
    expect(f.loaded("main").map(l => l.path)).toEqual(["web/AGENTS.md", "web/src/AGENTS.md"]);
    expect(await take("hook-x", "web"), "only registered agents").toEqual([]);
  });
  test("marksFromOutsideAStepAreDropped", async () => {
    const ws = temp(), f = folders(ws, [], ["AGENTS.md"]);
    file(join(ws, "web/AGENTS.md"), "web");
    f.touched("main", "web");
    f.clearMarks("main");
    expect(await f.take("main")).toEqual(NOTHING);
  });
  test("marksFromTheApiCallEvent", async () => {
    const ws = temp(), f = folders(ws, [], ["AGENTS.md"]), e = (agent: string, type: string): Event =>
      ({ id: "e", ts: "", session: "s", agent, turn: 1, source: "host", type, level: "all",
        body: { api: "listFiles", status: "ok", folders: ["api"] } });
    file(join(ws, "api/AGENTS.md"), "api");
    f.onEvent(e("sub-9", "api.call"));
    f.onEvent(e("main", "file.changed"));
    expect(await f.take("main")).toEqual(NOTHING);
    f.onEvent(e("main", "api.call"));
    expect(paths(await f.take("main"))).toEqual(["api/AGENTS.md"]);
  });
  test("caps", async () => {
    const ws = temp(), f = folders(ws, [], ["AGENTS.md"]);
    for (const [n, size] of [["a", 40 * 1024], ["b", 30 * 1024], ["c", 10 * 1024], ["d", 1]] as const) { file(join(ws, n, "AGENTS.md"), n.repeat(size));
      f.touched("main", n); }
    const t = await f.take("main"), [a, b, c] = t.found.flatMap(x => x.files) as [Folders.LoadedFile, Folders.LoadedFile, Folders.LoadedFile];
    expect(paths(t)).toEqual(["a/AGENTS.md", "b/AGENTS.md", "c/AGENTS.md"]);
    expect([a.cut, a.bytes, b.cut, c.cut, f.used("main")]).toEqual([true, 40 * 1024, false, true, Folders.TOTAL_CHARS]);
    expect(a.chars).toBeLessThan(33 * 1024);
    expect(t.text).toContain("[cut at 32 KB]");
    expect(t.text).toContain("[cut: folder instruction files take at most 64 KB together]");
    expect(refused(t)).toEqual(["d/AGENTS.md: the folder instruction files already fill the 64 KB they may take together"]);
    f.forget("main");
    expect(f.used("main")).toBe(0);
    f.touched("main", "d");
    expect(paths(await f.take("main")), "forgetting frees the budget").toEqual(["d/AGENTS.md"]);
  });
  test("sameChecksAsRootFiles", async () => {
    const tmp = temp(), ws = dir(tmp, "ws"), f = folders(ws, ["secret/**"], ["AGENTS.md", "web/AGENTS.md"]),
      write = (p: string, t: string): string => file(join(ws, p, "AGENTS.md"), t);
    write("secret", "denied");
    link(join(dir(ws, "link"), "AGENTS.md"), file(join(tmp, "outside.md"), "outside"));
    write("big", "x".repeat((1 << 20) + 1));
    write(".jharness", "own");
    write(".git", "git");
    write("web", "listed at the root");
    link(join(dir(ws, "twice/again"), "AGENTS.md"), write("twice", "twice"));
    for (const d of ["secret", "link", "big", ".jharness", ".git/hooks", "web", "twice/again"]) f.touched("main", d);
    const t = await f.take("main"), r = refused(t);
    expect(paths(t), "only the plain file, once").toEqual(["twice/AGENTS.md"]);
    expect(r.map(x => x.split(": ")[0])).toEqual(["secret/AGENTS.md", "link/AGENTS.md", "big/AGENTS.md"]);
    expect(r[2]).toBe("big/AGENTS.md: larger than 1 MiB");
    for (const no of ["outside", "denied", "listed at the root"]) expect(t.text).not.toContain(no);
  });
  test("what a deny-listed link leads to isn't loaded, once the link is known", async () => {
    const ws = temp(), linked = new LinkedFiles(), f = folders(ws, [], ["AGENTS.md"], null, linked), web = file(join(ws, "web/AGENTS.md"), "SECRET");
    file(join(ws, "web/src/AGENTS.md"), "src");
    linked.add(web, ".env");
    f.touched("main", "web/src");
    const t = await f.take("main");
    expect([paths(t), refused(t).map(r => r.split(" ")[0]), t.text.includes("SECRET")]).toEqual([["web/src/AGENTS.md"], ["web/AGENTS.md:"], false]);
  });
  test("restoredAndOff", async () => {
    const ws = temp(), f = folders(ws, [], ["AGENTS.md"]);
    file(join(ws, "web/AGENTS.md"), "web");
    file(join(ws, "web/src/AGENTS.md"), "src");
    f.restored("main", [{ role: "user", content: "Result of your code:\nx\n\n# Instructions for web/ (web/AGENTS.md)\n\nweb" },
      { role: "assistant", content: "# Instructions for web/src/ (web/src/AGENTS.md)" }]);
    f.touched("main", "web/src");
    expect(paths(await f.take("main")), "web/ came with the saved conversation; an assistant line doesn't count").toEqual(["web/src/AGENTS.md"]);
    const off = new FolderInstructions(new FilePolicy(new Workspace(ws)), false);
    off.register("main", () => ["AGENTS.md"]);
    off.touched("main", "web");
    expect([await off.take("main"), off.enabled]).toEqual([NOTHING, false]);
  });
  test("chainAndNames", () => {
    expect(Folders.chain("a/b/c/")).toEqual(["a", "a/b", "a/b/c"]);
    expect([Folders.chain("."), Folders.chain("a/../b")]).toEqual([[], []]);
    expect(Folders.namesIn(["JHARNESS.md", "AGENTS.md", "docs/X.md", "CLAUDE.md", "AGENTS.md"])).toEqual(["AGENTS.md", "CLAUDE.md", "JHARNESS.md"]);
  });
  test("aFileLinkedIntoTheSessionHomesJharnessFolderIsRefused", async () => {
    const ws = temp(), home = dir(ws, "home"), secret = file(join(home, ".jharness/secrets"), "MARKER-SECRET"), f = folders(ws, [], ["AGENTS.md"], home);
    for (const n of ["AGENTS.md", "JHARNESS.md"]) link(join(dir(ws, "web"), n), secret);
    f.touched("main", "web");
    const t = await f.take("main");
    expect([paths(t), refused(t).length, t.text]).toEqual([[], 2, ""]);
  });
  test("a clear while files are read starts a new record", async () => {
    const ws = temp(), f = folders(ws, [], ["AGENTS.md"]);
    for (let i = 0; i < 400; i++) { file(join(ws, "d" + i, "AGENTS.md"), "x"); f.touched("main", "d" + i); }
    const t = f.take("main");
    f.forget("main");
    await t;
    expect([f.used("main"), f.loaded("main").length]).toEqual([0, 0]);
  });
});

describe("MentionsTest", () => {
  function setUp(): { tmp: string; ws: string; mount: string; files: FilePolicy } {
    const tmp = temp(), ws = dir(tmp, "ws"), mount = dir(tmp, "docs");
    file(join(ws, "src/main/App.java"), "class App {\n  // ```js inside\n}\n");
    file(join(ws, "README.md"), "# Shop\n");
    file(join(ws, ".env"), "TOKEN=secret\n");
    file(join(ws, "my notes.txt"), "spaces\n");
    writeFileSync(join(ws, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1]));
    file(join(mount, "guide.md"), "Read me.\n");
    file(join(tmp, "outside.txt"), "no\n");
    return { tmp, ws, mount, files: new FilePolicy(new Workspace(ws), { mounts: [mount] }) };
  }
  test("findsMentionsAtWordStarts", async () => {
    expect(await Mentions.find('@src/App.java and @"my notes.txt" but not a@b.com, then @README.md, again @src/App.java')).toEqual(["src/App.java",
      "my notes.txt", "README.md,"]);
    expect(await Mentions.find("no mentions here")).toEqual([]);
  });
  test("attachesFilesAndFoldersWithFences", async () => {
    const { files } = setUp(), r = await Mentions.attach('Fix @src/main/App.java, see @README.md. List @src/main and @"my notes.txt"', files, 100_000);
    expect(r.attached.map(a => a.path)).toEqual(["src/main/App.java", "README.md", "src/main", "my notes.txt"]);
    expect(r.skipped).toEqual([]);
    expect(r.text).toStartWith("\n\n# Attached files\n\n");
    expect(r.text, "a fence longer than the text's").toContain("## src/main/App.java\n\n````\nclass App {\n  // ```js inside\n}\n````");
    expect(r.text).toContain("## src/main/ (folder)\n\n```\nApp.java\n```");
    expect([r.attached[0]!.lines, r.attached[2]!.folder]).toEqual([3, true]);
    expect(Mentions.event(r)["chars"]).toBe(r.attached.reduce((n, a) => n + a.chars, 0));
  });
  test("theFilePolicyDecides", async () => {
    const { tmp, mount, files } = setUp();
    const r = await Mentions.attach(`@.env @../outside.txt @${join(tmp, "outside.txt")} @${join(mount, "guide.md")} @logo.png @missing/File.java @Override ` +
      `@team`, files, 100_000);
    const why = r.skipped.map(s => `${s.mention}: ${s.reason}`);
    expect(r.attached.map(a => a.path), "a read-only mount can be attached").toEqual([join(mount, "guide.md")]);
    expect(why.length).toBe(5);
    expect(why[0]).toStartWith(".env: .env is on the deny list");
    expect(why[1]).toContain("outside the workspace");
    expect(why[2]).toContain("outside the workspace");
    expect(why.slice(3)).toEqual(["logo.png: a binary file", "missing/File.java: not found"]);
    expect(r.text).not.toMatch(/TOKEN=secret|no\n/);
  });
  test("theDenyListHidesFolderEntries", async () => {
    const { files } = setUp(), { text } = await Mentions.attach("@.", files, 100_000);
    expect(text).toContain("README.md\n");
    expect(text).toContain("src/\n");
    expect(text).not.toContain(".env");
  });
  test("bigFilesAreCutAndTheBudgetHolds", async () => {
    const { ws, files } = setUp(), line = "x".repeat(99) + "\n";
    file(join(ws, "big.txt"), line.repeat(1000));
    file(join(ws, "b.txt"), line.repeat(20));
    const r = await Mentions.attach("@big.txt @b.txt @README.md", files, 51_000), [big, b] = r.attached;
    expect([big!.truncated, big!.chars], "cut at a line break").toEqual([true, Mentions.FILE_CHARS]);
    expect(r.text).toContain("(cut after 50,000 characters of a 100,000-byte file; read the rest with api.readFile)");
    expect([b!.truncated, b!.chars], "what was left of the budget").toEqual([true, 1000]);
    expect(r.skipped[0]).toEqual({ mention: "README.md", reason: "the attachments reached 51,000 characters" });
    expect([Mentions.budget(32_768), Mentions.budget(1_000_000)]).toEqual([28_672, Mentions.TOTAL_CHARS]);
  });
  test("completesPathsUnderThePolicy", async () => {
    const { files } = setUp();
    for (const [word, gives] of [["@s", ["@src/"]], ["@src/main/", ["@src/main/App.java"]], ["@.e", []], ["@../", []],
      ["@R", ["@README.md"]]] as const) expect(await Mentions.complete(word, files), word).toEqual([...gives]);
  });
  test("a paste full of mentions leaves the prompt live and ends", async () => {
    const { files } = setUp();
    let r!: Awaited<ReturnType<typeof Mentions.attach>>;
    const { longest } = await longestWait(async () => { r = await Mentions.attach(Array.from({ length: 50_000 }, (_, i) => `@no/x${i}`).join(" ") + " @" + ".".repeat(1 << 20) + " @x" + "!".repeat(1 << 20),
      files, 100_000); });
    expect(r.skipped.length).toBe(1001);
    expect(r.skipped.at(-1)!.reason).toBe("only the first 1,000 mentions are looked at");
    expect((await Mentions.attach("@/" + "a".repeat(1 << 20), files, 10)).skipped[0]!.mention.length).toBeLessThan(200);
    expect(longest).toBeLessThan(200);
  });
  test("a folder's hidden files are never told of, nor counted", async () => {
    const { ws } = setUp(), files = new FilePolicy(new Workspace(ws), { deny: ["**/*.pem"] }), at = dir(ws, "keys");
    for (let i = 0; i < 10_050; i++) writeFileSync(join(at, `k${i}.pem`), "");
    const listed = async (): Promise<string> => (await Mentions.attach("@keys", files, 10_000)).text.split("(folder)")[1]!;
    expect(await listed()).toBe("\n\n```\n(empty)\n```");
    file(join(at, "a.txt"));
    expect(await listed()).toBe("\n\n```\na.txt\n```");
  }, 30_000);
  test("a folder swapped for a link after the check is neither read nor listed", async () => {
    const { tmp, ws, files } = setUp();
    file(join(tmp, "out/main/App.java"), "OUTSIDE");
    file(join(tmp, "out/main/names-outside"), "x");
    for (const what of ["@src/main/App.java", "@src/main"]) {
      const r = await watching(() => { if (!exists(join(ws, "was"))) { renameSync(join(ws, "src"), join(ws, "was")); link(join(ws, "src"), join(tmp, "out"));
        } }, () => Mentions.attach(what, files, 1000));
      expect([r.attached, r.text, r.skipped.length], what).toEqual([[], "", 1]);
      rmSync(join(ws, "src"));
      renameSync(join(ws, "was"), join(ws, "src"));
    }
    mkdirSync(join(ws, "empty"));
    expect((await Mentions.attach("@empty", files, 100)).text).toContain("(empty)\n");
  });
});
