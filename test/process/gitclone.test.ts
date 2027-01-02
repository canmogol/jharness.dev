// Spec 271: git makes a clone in a folder of its own, and JHarness puts it in its place. Here with the real git and no sandbox; gitclonebox.test.ts has both.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostId } from "../../src/events/libc.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import { make, NotPlaced, put, sweep } from "../../src/process/clonefolder.ts";
import type { Left } from "../../src/process/gitclosing.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { StillRunning, StoppedRunning, type ProcessResult } from "../../src/process/runner.ts";
import { PathError } from "../../src/security/workspace.ts";
import { bareGit, type Ran, type Said } from "../support/baregit.ts";
import { commitFile, GIT, HOST_ENV, repository, sh, tryGit } from "../support/git.ts";
import { cleanUp, dir, file, Gen, MAC, temp } from "../support/help.ts";
import { OTHER_DISK } from "../support/otherdisk.ts";
import { build, VISIBLE } from "../support/randomrepo.ts";
import { failure } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

setDefaultTimeout(120_000);
afterEach(cleanUp);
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
    const seen: string[][] = [], b = bareGit(ws, { far, instead: r => { seen.push(readdirSync(ws)); expect(r.cwd).toStartWith(b.home + "/.jharness/clones/"); } });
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
  test.if(MAC)("a name that differs by case is the same one here", async () => {
    const r = await during("c", () => { dir(ws, "C"); });
    expect(r.output).toStartWith("The clone was made, but couldn't be put in its place: ");
    expect(readdirSync(ws + "/C")).toEqual([]);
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
  test("in ~/.jharness, on the file system of the workspace", async () => {
    const home = temp(), p = sessionPolicy(ws, temp() + "/tmp", home), f = await make(p, ws + "/a/b/c");
    expect(f.path).toStartWith(home + "/.jharness/clones/");
    expect(f.grants).toEqual({ own: f.path });
    file(f.path + "/a/b", "x");
    chmodSync(f.path + "/a", 0o555);
    await f.close();
    expect(left(home)).toEqual([]);
  });
  test("what can't be made says so, and without the path", async () => {
    const home = temp();
    file(home + "/.jharness/clones", "a file");
    const e = await failure(() => make(sessionPolicy(ws, temp() + "/tmp", home), ws + "/c"));
    expect(e).toBeInstanceOf(OperationException);
    expect(e.message).toBe("can't make a folder for the clone: EEXIST");
  });
  test.if(OTHER_DISK !== null)("beside the session's temp folder when that alone is on it, else in ~/.jharness", async () => {
    const home = temp(OTHER_DISK!), here = temp(), there = temp(OTHER_DISK!);
    const a = await make(sessionPolicy(ws, here + "/tmp", home), ws + "/c");
    expect(a.path).toStartWith(here + "/clone-");
    expect([a.grants, (statSync(a.path).mode & 0o777).toString(8)]).toEqual([{ writable: [a.path] }, "700"]);
    await a.close();
    const b = await make(sessionPolicy(ws, there + "/tmp", home), ws + "/c");
    expect(b.path).toStartWith(home + "/.jharness/clones/");
    await b.close();
    expect([...left(home, here), ...readdirSync(there)]).toEqual([]);
  });
});

describe.if(OTHER_DISK !== null)("a clone on another file system", () => {
  const disks = (): { home: string; session: string } => ({ home: temp(OTHER_DISK!), session: temp(OTHER_DISK!) });
  test("is copied, with its files, modes and links, and the first one goes", async () => {
    const seed = tmp + "/seed", d = disks();
    file(seed + "/run.sh", "#!/bin/sh\n");
    chmodSync(seed + "/run.sh", 0o755);
    symlinkSync("d/a.txt", seed + "/link");
    sh(seed, "add", ".");
    sh(seed, "commit", "-q", "-m", "more");
    sh(seed, "push", "-q", far + "/x.git", "HEAD");
    const r = await bareGit(ws, { far, ...d }).git.run({ ...CLONE, dir: "new/c" });
    expect([r.exitCode, left(d.home, d.session)]).toEqual([0, []]);
    sh(tmp, "clone", "-q", far + "/x.git", tmp + "/plain");
    const files = (at: string): string[] => all(at).filter(l => !l.startsWith("./.git/"));
    expect(files(ws + "/new/c")).toEqual(files(tmp + "/plain"));
    sh(ws + "/new/c", "fsck", "--strict");
    expect(sh(ws + "/new/c", "status", "--porcelain")).toBe("");
  });
  test("replaces nothing, and a copy that fails leaves nothing", async () => {
    const from = temp(OTHER_DISK!);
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
    const d = disks(), stop = new AbortController(), lefts: Left[] = [];
    // Right before the copy starts.
    const e = await Cancel.by(stop.signal, () => failure(() => bareGit(ws, { far, ...d }).git.run(CLONE, () => false, null, null, l => { lefts.push(l); }, () => { stop.abort(); })));
    expect(e).toBeInstanceOf(Interrupted);
    expect(lefts).toMatchObject([{ stopped: true, files: false, agent: "c isn't there: nothing was cloned." }]);
    expect([readdirSync(ws), left(d.home, d.session)]).toEqual([[], []]);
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
    const held = (name: string, by: string | null): void => { file(`${clones}/${name}/x`); if (by !== null) writeFileSync(`${clones}/${name}.lock`, by); };
    held("ours", hostId());
    held("theirs", "another-machine 0123\n");
    held("empty", "");
    held("none", null);
    writeFileSync(clones + "/alone.lock", hostId());
    await sweep(home + "/.jharness");
    expect(left(home).sort()).toEqual(["empty", "empty.lock", "none", "theirs", "theirs.lock"]);
    expect(hostId()).toMatch(/^\S.*\n$/);
  });
  test("no folder there, or a link, is nothing to do", async () => {
    const home = temp(), out = dir(tmp, "out");
    await sweep(home + "/.jharness");
    file(out + "/a.lock", hostId());
    dir(home, ".jharness");
    symlinkSync(out, home + "/.jharness/clones");
    await sweep(home + "/.jharness");
    expect(existsSync(out + "/a.lock")).toBeTrue();
  });
  test("a lock that is a link isn't followed", async () => {
    const home = temp(), clones = dir(home, ".jharness/clones"), out = file(tmp + "/out", hostId());
    symlinkSync(out, clones + "/a.lock");
    await sweep(home + "/.jharness");
    await until("the sweep", () => existsSync(out));
    expect(readFileSync(out, "utf8")).toBe(hostId());
  });
});
