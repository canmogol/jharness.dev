// Spec 271: git makes a clone in a folder of its own, and JHarness puts it in its place. Here with the real git and no sandbox; gitclonebox.test.ts has both.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { diskForTests } from "../../src/events/files.ts";
import { hostId, hostOf } from "../../src/events/libc.ts";
import { Folder } from "../../src/events/safefs.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import { make, NotPlaced, otherDiskForTests, put, sweep } from "../../src/process/clonefolder.ts";
import type { Left } from "../../src/process/gitclosing.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { StillRunning, StoppedRunning, type ProcessResult } from "../../src/process/runner.ts";
import { PathError } from "../../src/security/workspace.ts";
import { bareGit, type Ran, type Said } from "../support/baregit.ts";
import { commitFile, GIT, HOST_ENV, repository, sh, tryGit } from "../support/git.ts";
import { mkfifo } from "../support/files.ts";
import { cleanUp, dir, file, Gen, MAC, mode, temp } from "../support/help.ts";
import { build, VISIBLE } from "../support/randomrepo.ts";
import { failure } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

setDefaultTimeout(120_000);
afterEach(() => { otherDiskForTests(null); cleanUp(); });
const SRC = import.meta.dir + "/../../src";
let tmp: string, ws: string, far: string;
beforeEach(() => {
  tmp = temp();
  ws = dir(tmp, "ws");
  far = dir(tmp, "far");
  const seed = repository(tmp + "/seed");
  commitFile(seed, "d/a.txt", "a\n");
  sh(tmp, "clone", "-q", "--bare", seed, far + "/x.git");
});
const CLONE = { op: "clone", url: "https://git.test/x.git", dir: "c" };
/** Everything below a folder: its kind, permissions and what it holds. */
const all = (root: string, at = "."): string[] => readdirSync(`${root}/${at}`).sort().flatMap(n => {
  const p = `${at}/${n}`, s = lstatSync(`${root}/${p}`), mode = (s.mode & 0o777).toString(8);
  return s.isSymbolicLink() ? [`${p} -> ${readlinkSync(`${root}/${p}`)}`] : s.isDirectory() ? [`${p}/ ${mode}`, ...all(root, p)] : [`${p} ${mode} ${readFileSync(`${root}/${p}`, "latin1")}`];
});
/** What is left where clones are made. */
const left = (home: string, session?: string): string[] => [home + "/.jharness/clones", ...session === undefined ? [] : [session]].flatMap(d => existsSync(d) ? readdirSync(d) : []);

describe("a clone", () => {
  // The times are the one thing that two clones never share.
  const still = (root: string): string[] => all(root).filter(l => !l.startsWith("./.git/index ")).map(l => l.startsWith("./.git/logs/") ? l.replace(/> \d+ /g, "> T ") : l);
  test("is the one that git makes in the workspace, with the user's filters, in its words", async () => {
    const user = file(tmp + "/user", "[filter \"up\"]\n\tsmudge = sed s/^/+/\n\tclean = sed s/^+//\n\trequired\n[core]\n\tautocrlf = input\n[init]\n\tdefaultBranch = trunk\n");
    // Where two of the names are one file, or without the user's filters, what git says of a file depends on the moment.
    const names = MAC ? VISIBLE.filter(n => n !== "A.txt" && n === n.normalize("NFC")) : VISIBLE;
    for (let i = 0; i < 25; i++) {
      const g = new Gen(7000 + i), repo = `${tmp}/r${i}`;
      build(repo, g, names, "");
      if (g.below(2) === 0) { rmSync(repo + "/.gitattributes", { force: true }); file(repo + "/.gitattributes", "*.txt filter=up\n"); }
      for (const args of [["add", "-A"], ["commit", "-q", "--allow-empty", "-m", "all"]]) tryGit(repo, args);
      sh(tmp, "clone", "-q", "--bare", repo, `${far}/r${i}.git`);
      const at = dir(tmp, "a" + i), plain = dir(tmp, "b" + i), name = g.of(["c", "new/deep/c", "sp ace"]), b = bareGit(at, { far, user });
      const r = await b.git.run({ op: "clone", url: `https://git.test/r${i}.git`, dir: name });
      const { args, env } = b.ran.find(x => x.work)!, near = (s: string): string => s.replaceAll("https://git.test/", `file://${far}/`);
      const p = Bun.spawnSync([GIT.path, ...args.map(near)], { cwd: plain, stderr: "pipe",
        env: { ...HOST_ENV, GIT_CONFIG_GLOBAL: user, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, near(v)])), GIT_ALLOW_PROTOCOL: "file" } });
      expect([r.exitCode, near(r.output)], String(i)).toEqual([p.exitCode ?? -1, String(p.stderr) + String(p.stdout)]);
      if (r.exitCode !== 0) { expect(existsSync(`${at}/${name}`)).toBe(existsSync(`${plain}/${name}`)); continue; }
      expect(still(`${at}/${name}`).map(near), String(i)).toEqual(still(`${plain}/${name}`).map(near));
      for (const ask of [["ls-files", "--stage", "-v"], ["-c", "include.path=" + user, "status", "--porcelain"]]) expect(sh(`${at}/${name}`, ...ask)).toBe(sh(`${plain}/${name}`, ...ask));
      expect(left(b.home)).toEqual([]);
    }
  });
  test("is nowhere in the workspace until it is done", async () => {
    const seen: string[][] = [], b = bareGit(ws, { far, instead: r => { if (!r.work) return; seen.push(readdirSync(ws)); expect(r.cwd).toStartWith(b.home + "/.jharness/clones/"); } });
    expect((await b.git.run({ ...CLONE, dir: "a/b/c" })).exitCode).toBe(0);
    expect(seen).toEqual([[]]);
    expect(readFileSync(ws + "/a/b/c/d/a.txt", "utf8")).toBe("a\n");
    expect((statSync(b.home + "/.jharness/clones").mode & 0o777).toString(8)).toBe("700");
  });
  test("goes through a link of the workspace as before", async () => {
    symlinkSync("real", ws + "/link");
    dir(ws, "real");
    expect((await bareGit(ws, { far }).git.run({ ...CLONE, dir: "link/c" })).exitCode).toBe(0);
    expect([existsSync(ws + "/real/c/d/a.txt"), lstatSync(ws + "/link").isSymbolicLink()]).toEqual([true, true]);
  });
  test("names the workspace's folder where git names the one it works in, and git's word on a full disk comes as it is", async () => {
    for (const text of ["fatal: write error: No space left on device\n", "fatal: cannot make AT/c/.git: No space left on device\n"]) {
      const b = bareGit(ws, { instead: r => r.work ? { exitCode: 128, output: text.replace("AT", r.cwd) } : undefined }), r = await b.git.run(CLONE, () => false);
      expect([r.exitCode, r.output, r.full]).toEqual([128, text.replace("AT", ws), text.replace("AT", ws)]);
      expect(left(b.home)).toEqual([]);
    }
  });
  test("of a remote without a commit is there, and one that failed isn't", async () => {
    sh(tmp, "init", "-q", "--bare", far + "/none.git");
    expect((await bareGit(ws, { far }).git.run({ ...CLONE, url: "https://git.test/none.git" })).exitCode).toBe(0);
    expect(existsSync(ws + "/c/.git")).toBeTrue();
    const b = bareGit(ws, { far }), r = await b.git.run({ ...CLONE, url: "https://git.test/gone.git", dir: "e/f" });
    expect(r.exitCode).toBe(128);
    expect([readdirSync(ws), left(b.home)]).toEqual([["c"], []]);
  });
});

describe("what came to its place meanwhile", () => {
  const SAID = (why: string): string => `The clone was made, but couldn't be put in its place: ${why}. So it was removed, and another one downloads everything again.\n`;
  /** A clone into DIR, with something done in the workspace right before git starts. */
  async function during(as: string, meanwhile: () => void, may?: () => void): Promise<ProcessResult> {
    const b = bareGit(ws, { far, instead: r => { if (r.work) meanwhile(); } }), lefts: Left[] = [];
    const r = await b.git.run({ ...CLONE, dir: as }, () => false, null, null, l => { lefts.push(l); }, may);
    expect(left(b.home), "nothing is left of the clone").toEqual([]);
    expect(r.exitCode).toBe(1);
    expect(r.full, "git's words on a clone that is gone").toBe(r.output);
    return r;
  }
  test("isn't replaced or followed", async () => {
    const out = dir(tmp, "out");
    for (const [what, make] of [["a file", (p: string): void => { file(p, "theirs"); }], ["an empty folder", (p: string): void => { mkdirSync(p); }], ["a folder", (p: string): void => { file(p + "/f", "theirs"); }],
      ["a link to a folder", (p: string): void => { symlinkSync(out, p); }], ["a link to nothing", (p: string): void => { symlinkSync(tmp + "/nothing", p); }]] as const) {
      const r = await during("c", () => { make(ws + "/c"); }), now = all(ws);
      expect(r.output, what).toMatch(/^The clone was made, but couldn't be put in its place: .*(?:already exists|is outside|outside the workspace|broken symlink).*\. So it was removed, and another one downloads everything again\.\n$/);
      rmSync(ws + "/c", { recursive: true });
      make(ws + "/c");
      expect(now, what).toEqual(all(ws));
      rmSync(ws + "/c", { recursive: true });
    }
    expect([readdirSync(out), existsSync(tmp + "/nothing")]).toEqual([[], false]);
  });
  test("a link in place of a folder above it isn't followed either", async () => {
    const out = dir(tmp, "out");
    dir(ws, "a");
    for (const to of [out, ws]) {
      const r = await during("a/c", () => { renameSync(ws + "/a", ws + "/was"); symlinkSync(to, ws + "/a"); });
      expect(r.output).toStartWith("The clone was made, but couldn't be put in its place: ");
      expect([readdirSync(out), readdirSync(ws).sort(), readdirSync(ws + "/was")], to).toEqual([[], ["a", "was"], []]);
      rmSync(ws + "/a");
      renameSync(ws + "/was", ws + "/a");
    }
  });
  test("the file policy is asked again right before, and its no is told", async () => {
    let n = 0;
    const r = await during("c", () => {}, () => { n++; expect(readdirSync(ws)).toEqual([]); throw new PathError("c is a read-only mount"); });
    expect([n, r.output, readdirSync(ws)]).toEqual([1, SAID("c is a read-only mount"), []]);
  });
  test("what isn't a no is no reason of the clone's", async () => {
    const b = bareGit(ws, { far });
    await expect(b.git.run(CLONE, () => false, null, null, () => {}, () => { throw new TypeError("a mistake of ours"); })).rejects.toThrow("a mistake of ours");
    expect([readdirSync(ws), left(b.home)]).toEqual([[], []]);
  });
  test("counts for /undo only when the clone is there", async () => {
    const lefts: Left[] = [], run = (instead: (r: Ran) => Said | undefined): Promise<ProcessResult> => bareGit(ws, { far, instead }).git.run(CLONE, () => false, null, null, l => { lefts.push(l); });
    await run(() => undefined);
    rmSync(ws + "/c", { recursive: true });
    await run(r => { if (r.work) file(ws + "/c"); return undefined; });
    expect(lefts.map(l => l.files)).toEqual([true, false]);
  });
  // Between the last look and the rename there is nothing but the rename itself, so these go right to it.
  test("the move itself replaces nothing, and takes back the folders that it made", async () => {
    const from = dir(tmp, "from"), out = dir(tmp, "out");
    file(from + "/c/x", "mine");
    const no = async (as: string): Promise<string> => { const e = await failure(() => put(from + "/c", ws, as, 1000)); expect(e).toBeInstanceOf(NotPlaced); return e.message; };
    for (const make of [(p: string): void => { file(p, "theirs"); }, (p: string): void => { mkdirSync(p); }, (p: string): void => { symlinkSync(out, p); }]) {
      make(ws + "/c");
      expect(await no("c")).toBe("c is there by now");
      rmSync(ws + "/c", { recursive: true });
    }
    symlinkSync(out, ws + "/link");
    file(ws + "/file");
    expect(await no("link/c")).toBe("link (a link)");
    expect(await no("file/c")).toBe("file (not a folder)");
    dir(ws, "locked");
    if (process.getuid!() !== 0) {
      chmodSync(ws + "/locked", 0o555);
      expect(await no("locked/c")).toBe("c can't be written");
      expect(await no("locked/new/c")).toBe("new can't be written");
      chmodSync(ws + "/locked", 0o755);
    }
    file(ws + "/n/e");
    expect(await no("n/e/w/c")).toBe("e (not a folder)");
    renameSync(from + "/c", from + "/d");
    expect(await no("one/two/c")).toBe("c is gone");
    expect([readdirSync(ws).sort(), readdirSync(out)]).toEqual([["file", "link", "locked", "n"], []]);
  });
  test("a name that differs by case is the same one where the disk says so", async () => {
    const b = bareGit(ws, { far, instead: r => { if (r.work) dir(ws, "C"); } }), r = await b.git.run(CLONE, () => false), one = existsSync(ws.toUpperCase());
    expect(r.exitCode).toBe(one ? 1 : 0);
    if (one) expect(r.output).toStartWith("The clone was made, but couldn't be put in its place: ");
    expect([readdirSync(ws + "/C"), readdirSync(ws).sort()]).toEqual([[], one ? ["C"] : ["C", "c"]]);
  });
});

describe("a clone that ends early", () => {
  const made = (at: string): void => { sh(tmp, "clone", "-q", far + "/x.git", at); };
  test("out of time: what came to its place meanwhile isn't taken for it", async () => {
    const TIME = "Time ran out (60000 ms), so git was stopped. ";
    const late = async (git: (at: string) => void, meanwhile: () => void): Promise<string> => {
      const b = bareGit(ws, { far, instead: r => { if (!r.work) return undefined; git(r.cwd + "/c"); meanwhile(); return { timedOut: true }; } }), r = await b.git.run(CLONE, () => false);
      expect([r.timedOut, left(b.home), r.output.slice(0, TIME.length)]).toEqual([true, [], TIME]);
      return r.output.slice(TIME.length);
    };
    expect(await late(() => {}, () => { file(ws + "/c", "theirs"); })).toBe("c is there, but not from this clone: nothing was cloned.\n");
    rmSync(ws + "/c");
    expect(await late(made, () => { file(ws + "/c", "theirs"); })).toStartWith("The clone was made, but couldn't be put in its place: ");
    expect(readFileSync(ws + "/c", "utf8")).toBe("theirs");
    rmSync(ws + "/c");
    expect(await late(made, () => {})).toBe("c is there and complete, so the clone was made.\n");
    expect(existsSync(ws + "/c/d/a.txt")).toBeTrue();
  });
  test("stopped with Esc: what is there is told, and it is there", async () => {
    for (const [git, says, there] of [[() => {}, "c isn't there: nothing was cloned.", false], [(at: string): void => { mkdirSync(at); }, "c isn't there: nothing was cloned.", false],
      [made, "c is there and complete, so the clone was made.", true]] as const) {
      const lefts: Left[] = [], b = bareGit(ws, { far, instead: r => { if (!r.work) return; git(r.cwd + "/c"); r.starts(); throw new Interrupted("stopped"); } });
      await expect(b.git.run(CLONE, () => false, null, null, l => { lefts.push(l); })).rejects.toThrow(Interrupted);
      expect(lefts).toMatchObject([{ op: "clone", stopped: true, files: there, user: says, agent: says }]);
      expect([existsSync(ws + "/c"), left(b.home)]).toEqual([there, []]);
    }
  });
});

describe("a clone whose git can't be ended", () => {
  test("says that nothing of it comes, and its folder goes once git has ended", async () => {
    for (const late of [false, true]) {
      const end = Promise.withResolvers<void>(), lefts: Left[] = [];
      let at = "";
      const b = bareGit(ws, { far, instead: r => {
        if (!r.work) return;
        file((at = r.cwd) + "/c/x");
        r.starts();
        throw late ? new StillRunning("git", end.promise) : new StoppedRunning("git", end.promise);
      } });
      const e = await failure(() => b.git.run(CLONE, () => false, null, null, l => { lefts.push(l); }));
      expect(e).toBeInstanceOf(late ? StillRunning : StoppedRunning);
      const said = "was told to stop but hasn't ended; nothing of it comes into the workspace.";
      expect(lefts).toMatchObject([late ? { stopped: false, files: false } : { stopped: true, running: true, files: false, user: said, agent: said }]);
      expect([existsSync(at + "/c/x"), readdirSync(ws)]).toEqual([true, []]);
      end.resolve();
      await until("the folder to go", () => left(b.home).length === 0);
    }
  });
});

describe("where it is made", () => {
  test("in ~/.jharness, closed to every other user, and it goes with all that is in it", async () => {
    const home = temp(), f = await make(sessionPolicy(ws, temp() + "/tmp", home), ws + "/a/b/c");
    expect([f.all, f.path, f.settings].map(p => p.replace(/[0-9a-f-]{36}/, "ID"))).toEqual(["", "/clone", "/settings"].map(p => home + "/.jharness/clones/ID" + p));
    expect([f.all, f.path, f.settings].map(mode)).toEqual(["700", "700", "700"]);
    expect(f.disks).toBeNull();
    file(f.path + "/a/b", "x");
    chmodSync(f.path + "/a", 0o555);
    await f.close();
    expect(left(home)).toEqual([]);
  });
  // In a team's folder, what is new belongs to the team.
  test("what is made in a folder with a group of its own belongs to that group", async () => {
    const team = dir(ws, "team"), mine = process.getgid!();
    // A group that isn't the user's first, where there is one that a file may have.
    const gid = process.getgroups!().find(g => { try { chownSync(team, process.getuid!(), g); return g !== mine; } catch { return false; } }) ?? mine;
    chownSync(team, process.getuid!(), gid);
    chmodSync(team, 0o2775);
    const all = (at: string): string[] => readdirSync(at, { recursive: true }).map(n => { const { gid, mode } = lstatSync(`${at}/${String(n)}`); return `${String(n)} ${gid} ${(mode & 0o7777).toString(8)}`; }).filter(l => !l.includes("objects/")).sort();
    for (const disk of [null, {}]) {
      otherDiskForTests(disk);
      const b = bareGit(ws, { far });
      expect((await b.git.run({ ...CLONE, dir: "team/new/c" })).exitCode).toBe(0);
      const { args } = b.ran.find(r => r.work)!;
      dir(team, "plain");
      const p = Bun.spawnSync([GIT.path, ...args.slice(0, -2), `file://${far}/x.git`, "team/plain/c"], { cwd: ws, env: { ...HOST_ENV, GIT_ALLOW_PROTOCOL: "file" } });
      expect(p.exitCode, String(p.stderr)).toBe(0);
      expect(all(team + "/new")).toEqual(all(team + "/plain"));
      if (!MAC) expect(statSync(team + "/new/c/d").mode & 0o2000).toBe(0o2000);
      expect(statSync(team + "/new/c/d/a.txt").gid).toBe(gid);
      for (const n of ["new", "plain"]) rmSync(`${team}/${n}`, { recursive: true });
    }
  });
  test("what can't be made says so, and without the path", async () => {
    const home = temp();
    file(home + "/.jharness/clones", "a file");
    const e = await failure(() => make(sessionPolicy(ws, temp() + "/tmp", home), ws + "/c"));
    expect(e).toBeInstanceOf(OperationException);
    expect(e.message).toBe("can't make a folder for the clone: EEXIST");
  });
});

// A rename is refused here as between two disks.
describe("a clone on another file system", () => {
  beforeEach(() => { otherDiskForTests({}); });
  test("is copied, with its files, modes and links, and the first one goes", async () => {
    const seed = tmp + "/seed", b = bareGit(ws, { far });
    file(seed + "/run.sh", "#!/bin/sh\n");
    chmodSync(seed + "/run.sh", 0o755);
    symlinkSync("d/a.txt", seed + "/link");
    sh(seed, "add", ".");
    sh(seed, "commit", "-q", "-m", "more");
    sh(seed, "push", "-q", far + "/x.git", "HEAD");
    const r = await b.git.run({ ...CLONE, dir: "new/c" });
    expect([r.exitCode, left(b.home)]).toEqual([0, []]);
    sh(tmp, "clone", "-q", far + "/x.git", tmp + "/plain");
    const files = (at: string): string[] => all(at).filter(l => !l.startsWith("./.git/"));
    expect(files(ws + "/new/c")).toEqual(files(tmp + "/plain"));
    sh(ws + "/new/c", "fsck", "--strict");
    expect(sh(ws + "/new/c", "status", "--porcelain")).toBe("");
  });
  test("replaces nothing, and a copy that fails leaves nothing", async () => {
    const from = temp();
    for (let i = 0; i < 400; i++) file(`${from}/c/d${i % 20}/${i}`, "x");
    file(ws + "/c", "theirs");
    expect((await failure(() => put(from + "/c", ws, "c", 10_000))).message).toBe("c is there by now");
    expect(readFileSync(ws + "/c", "utf8")).toBe("theirs");
    const late = await failure(() => put(from + "/c", ws, "a/new", 0));
    expect(late).toBeInstanceOf(NotPlaced);
    expect(late.message).toBe("copying it to the file system of the workspace took longer than 0 ms");
    const stop = new AbortController();
    stop.abort();
    expect(await Cancel.by(stop.signal, () => failure(() => put(from + "/c", ws, "a/new", 10_000)))).not.toBeInstanceOf(NotPlaced);
    expect(readdirSync(ws)).toEqual(["c"]);
    await put(from + "/c", ws, "a/new", 10_000);
    expect(all(ws + "/a/new")).toEqual(all(from + "/c"));
  });
  test("stopped with Esc in the copy: nothing was cloned, and both are gone", async () => {
    const b = bareGit(ws, { far }), stop = new AbortController(), lefts: Left[] = [];
    // Right before the copy starts.
    const e = await Cancel.by(stop.signal, () => failure(() => b.git.run(CLONE, () => false, null, null, l => { lefts.push(l); }, () => { stop.abort(); })));
    expect(e).toBeInstanceOf(Interrupted);
    expect(lefts).toMatchObject([{ stopped: true, files: false, agent: "c isn't there: nothing was cloned." }]);
    expect([readdirSync(ws), left(b.home)]).toEqual([[], []]);
  });
});

describe("a disk that does less, or more, than that of ~/.jharness", () => {
  const core = (at: string): string[] => sh(at, "config", "--local", "--get-regexp", "^core\\.").split("\n").filter(l => !/repositoryformat|bare|logall/.test(l)).sort();
  test("the clone has the settings that git gives one there, and plain files for links where there are none", async () => {
    symlinkSync("d/a.txt", tmp + "/seed/link");
    sh(tmp + "/seed", "add", ".");
    sh(tmp + "/seed", "commit", "-q", "-m", "link");
    sh(tmp + "/seed", "push", "-q", far + "/x.git", "HEAD");
    const usual = (await bareGit(ws, { far }).git.run({ ...CLONE, dir: "usual" }), core(ws + "/usual")), more = usual.filter(l => !/filemode|ignorecase|symlinks|precompose/.test(l)), mac = (v: string): string[] => MAC ? ["core.precomposeunicode " + v] : [];
    const USUAL = { modes: true, links: true, oneCase: MAC, oneSpelling: MAC };
    for (const [there, says] of [[{}, usual], [{ modes: false, links: false }, [...more, "core.filemode false", "core.symlinks false", ...MAC ? ["core.ignorecase true"] : [], ...mac("true")]],
      [{ oneCase: !MAC }, [...more, "core.filemode true", ...MAC ? [] : ["core.ignorecase true"], ...mac("true")]]] as const) {
      otherDiskForTests({ here: USUAL, there: { ...USUAL, ...there } });
      const b = bareGit(ws, { far });
      expect((await b.git.run(CLONE)).exitCode).toBe(0);
      expect(core(ws + "/c")).toEqual([...says].sort());
      expect([lstatSync(ws + "/c/link").isSymbolicLink(), sh(ws + "/c", "status", "--porcelain"), b.ran.length]).toEqual([!("links" in there), "", 2 + Object.keys(there).length]);
      rmSync(ws + "/c", { recursive: true });
    }
  });
  test("names that are one on one of the two disks are told", async () => {
    otherDiskForTests({ here: { oneCase: true } });
    const warns = (r: Ran): Said | undefined => { if (!r.work) return undefined; sh(r.cwd, "clone", "-q", far + "/x.git", "c"); return { output: "warning: the following paths have collided (e.g. case-sensitive paths\n" }; };
    const b = bareGit(ws, { far, instead: warns }), r = await b.git.run(CLONE, () => false);
    expect([r.exitCode, readdirSync(ws), left(b.home)]).toEqual([1, [], []]);
    expect(r.output).toStartWith("The clone was made, but couldn't be put in its place: it has names that differ by case alone, and ~/.jharness is on a disk where they are one.");
  });
  test("a home that keeps less than the clone's place is refused before anything is downloaded", async () => {
    for (const [here, what] of [[{ modes: false }, "permissions"], [{ links: false }, "links"]] as const) {
      otherDiskForTests({ here });
      const b = bareGit(ws, { far });
      await expect(b.git.run(CLONE)).rejects.toThrow(`can't clone here: ~/.jharness, where a clone is made, is on a disk without ${what}, and this folder isn't`);
      expect([b.ran.some(r => r.work), left(b.home)]).toEqual([false, []]);
    }
  });
  test("why a file of it can't be copied is told without its name", async () => {
    const from = temp(), spy = spyOn(fs, "fchmodSync");
    otherDiskForTests({});
    mkdirSync(from + "/c");
    mkfifo(from + "/c/secret.key");
    const e = await failure(() => put(from + "/c", ws, "c", 10_000));
    expect([e.constructor, e.message, readdirSync(ws)]).toEqual([NotPlaced, "a file of it can't be copied (EFTYPE)", []]);
    rmSync(from + "/c/secret.key");
    file(from + "/c/a", "x");
    // A disk that keeps no permissions.
    spy.mockImplementation(() => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); });
    try { await put(from + "/c", ws, "c", 10_000); } finally { spy.mockRestore(); }
    expect(readFileSync(ws + "/c/a", "utf8")).toBe("x");
  });
  test("the look at a disk says what it does, and leaves nothing", () => {
    using d = Folder.open(ws);
    expect(d.takes()).toEqual({ modes: true, links: true, oneCase: existsSync(ws.toUpperCase()), oneSpelling: MAC });
    // A disk that takes names for one that differ by case, as FAT does; macOS looks by a call of its own.
    diskForTests(p => p.replace(/\/NAME$/, "/name"));
    try { expect(d.takes().oneCase).toBe(!MAC || existsSync(ws.toUpperCase())); } finally { diskForTests(null); }
    const no = (code: string) => (): never => { throw Object.assign(new Error(code), { code }); };
    const modes = spyOn(fs, "fchmodSync"), links = spyOn(fs, "symlinkSync");
    try {
      modes.mockImplementation(() => {});
      links.mockImplementation(no("EPERM"));
      // macOS makes links by a call of its own, which no test can stand in for.
      expect(d.takes()).toMatchObject({ modes: false, links: MAC });
      modes.mockImplementation(no("EIO"));
      expect(() => d.takes()).toThrow("EIO");
    } finally { modes.mockRestore(); links.mockRestore(); }
    expect(readdirSync(ws)).toEqual([]);
  });
});

describe("what a session left that was killed", () => {
  /** Another JHarness, which has made a folder for a clone and waits. */
  async function other(home: string): Promise<{ path: string; kill: () => Promise<void> }> {
    const code = `const { make } = await import(${JSON.stringify(SRC + "/process/clonefolder.ts")}), { sessionPolicy } = await import(${JSON.stringify(SRC + "/process/policy.ts")});
      const f = await make(sessionPolicy(${JSON.stringify(ws)}, ${JSON.stringify(temp() + "/tmp")}, ${JSON.stringify(home)}), ${JSON.stringify(ws + "/c")});
      await Bun.write(f.path + "/c/held", "x"); await Bun.write(Bun.stdout, f.path + "\\n"); setInterval(() => {}, 1000);`;
    const p = Bun.spawn([process.execPath, "-e", code], { cwd: tmp, env: {}, stdio: ["ignore", "pipe", "inherit"] }), { value } = await p.stdout.getReader().read();
    return { path: new TextDecoder().decode(value).trim(), kill: async () => { p.kill("SIGKILL"); await p.exited; } };
  }
  test("goes at a later start, and nothing that one still uses", async () => {
    const home = temp(), dead = await other(home), alive = await other(home), mine = await make(sessionPolicy(ws, temp() + "/tmp", home), ws + "/c");
    try {
      await sweep(home + "/.jharness");
      expect([dead, alive, mine].map(f => existsSync(f.path)), "all three live").toEqual([true, true, true]);
      await dead.kill();
      chmodSync(dead.path + "/c", 0o555);
      await sweep(home + "/.jharness");
      expect([dead, alive, mine].map(f => existsSync(f.path))).toEqual([false, true, true]);
      expect(left(home).length, "its lock went too").toBe(4);
    } finally { await dead.kill(); await alive.kill(); await mine.close(); }
  });
  test("stays when another machine made it, or nobody can tell", async () => {
    const home = temp(), clones = dir(home, ".jharness/clones");
    const id = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`, held = (name: string, by: string | null): void => { file(`${clones}/${name}/x`); if (by !== null) writeFileSync(`${clones}/${name}.lock`, by); };
    // Names that JHarness doesn't give, and what isn't a plain file, are nobody's leftovers; the rest goes all the same.
    for (const odd of ["ours", id(9).toUpperCase().replace("0", "A"), id(8) + ".x"]) held(odd, hostId());
    writeFileSync(clones + "/.lock", hostId());
    mkdirSync(`${clones}/${id(1)}.lock`);
    mkfifo(`${clones}/${id(2)}.lock`);
    symlinkSync(clones + "/.lock", `${clones}/${id(3)}.lock`);
    for (const n of [1, 2, 3]) file(`${clones}/${id(n)}/x`);
    held(id(4), "another-machine 0123\n");
    held(id(5), "");
    held(id(6), null);
    const stays = left(home).sort();
    held(id(7), hostId());
    writeFileSync(`${clones}/${id(0)}.lock`, hostId());
    await sweep(home + "/.jharness");
    expect(left(home).sort()).toEqual(stays);
  });
  test("a machine is known by its start, and longer by an identity that a copy may share", async () => {
    const [start = "", machine = "-"] = hostId().trim().split(" "), NONE = ["", "-", "uninitialized", "0".repeat(32), "00000000-0000-0000-0000-000000000000", hostname()];
    expect(start).toMatch(/^[0-9a-f-]{32,36}$/);
    const other = "f".repeat(32);
    for (const second of [machine, other, ...NONE]) expect(hostOf(`${start} ${second}\n`), second).toBe("this start");
    for (const first of [other, ...NONE.slice(1)]) {
      expect(hostOf(`${first} ${machine}\n`), first).toBe(machine === "-" ? null : "this machine or a copy");
      for (const second of [other, ...NONE]) expect(hostOf(`${first} ${second}\n`), `${first} ${second}`).toBeNull();
    }
    if (machine === "-") return;
    const home = temp(), clones = dir(home, ".jharness/clones"), [young, old] = ["a", "b"].map(c => c.repeat(8) + "-0000-4000-8000-000000000000") as [string, string], day = Date.now() / 1000 - 86_400;
    for (const [name, at] of [[young, day + 600], [old, day - 600]] as const) {
      file(`${clones}/${name}/x`);
      file(`${clones}/${name}.lock`, `${other} ${machine}\n`);
      utimesSync(`${clones}/${name}.lock`, at, at);
    }
    await sweep(home + "/.jharness");
    expect(left(home).sort(), "what may be a copy's clone stays for a day").toEqual([young, young + ".lock"]);
  });
  test("no folder there, or a link, is nothing to do", async () => {
    const home = temp(), out = dir(tmp, "out");
    await sweep(home + "/.jharness");
    file(out + "/00000000-0000-4000-8000-000000000000.lock", hostId());
    dir(home, ".jharness");
    symlinkSync(out, home + "/.jharness/clones");
    await sweep(home + "/.jharness");
    expect(existsSync(out + "/00000000-0000-4000-8000-000000000000.lock")).toBeTrue();
  });
  test("a lock that is a link isn't followed", async () => {
    const home = temp(), clones = dir(home, ".jharness/clones"), out = file(tmp + "/out", hostId());
    symlinkSync(out, clones + "/00000000-0000-4000-8000-000000000000.lock");
    await sweep(home + "/.jharness");
    await until("the sweep", () => existsSync(out));
    expect(readFileSync(out, "utf8")).toBe(hostId());
  });
});
