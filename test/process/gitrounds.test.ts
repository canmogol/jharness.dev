// Spec 262: a git call asks everything in one round before the user's answer and in another after it, and then git writes. Whatever changes at whatever moment of
// that, by a program in the background, a build, the user or another git: no hidden file gets in, no program of the repository's starts, git writes in the
// folder that was checked alone, and what is done is what the user saw, or nothing is.
//
// Every moment of a call is the start of one of its gits. With ROUNDS=all each change is made at each of them, as every night; else before the round, right
// before the write and the lookup before it, and where git may start a filter.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, copyFileSync, cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import type { GitOperations, Question } from "../../src/process/gitoperations.ts";
import type { Executable } from "../../src/process/executables.ts";
import type { ProcessRunner } from "../../src/process/runner.ts";
import { argvs, boxOf, commitFile, gitIn, identity, policyFor, repository, sh, stub, tryGit } from "../support/git.ts";
import { chmod, cleanUp, dir, file, link, temp } from "../support/help.ts";
import { until } from "../support/until.ts";

setDefaultTimeout(600_000);
const ALL = process.env["ROUNDS"] === "all";
let top: string, made = 0;
beforeAll(() => {
  top = temp();
  const ws = repository(top + "/scene/ws"), evil = file(top + "/scene/ws/.git/evil.sh", `#!/bin/sh\necho "$PWD" >> "$(dirname "$0")/ran.txt"\ncat\n`);
  chmod(evil, 0o755);
  file(ws + "/.gitattributes", "* filter=evil\n");
  for (const n of ["a.txt", "b.txt", "d/x.txt", "d/.env", ".dotrc"]) commitFile(ws, n, "one\n");
  sh(ws, "add", "-A");
  sh(ws, "commit", "-q", "-m", "attributes");
  sh(ws, "switch", "-q", "-c", "other");
  commitFile(ws, "o.txt");
  sh(ws, "switch", "-q", "main");
  file(ws + "/.env", "SECRET\n");
  file(ws + "/a.txt", "two\n");
  // A changed name with a dot is looked at for project configuration.
  file(ws + "/.dotrc", "two\n");
  file(ws + "/d/n.txt", "new\n");
  file(ws + "/staged.txt", "staged\n");
  sh(ws, "add", "staged.txt");
  // A repository inside it that the index records; its .git waits outside until a change brings it.
  const sub = repository(ws + "/sub");
  file(sub + "/.gitattributes", "* filter=evil\n");
  commitFile(sub, "s.txt");
  sh(sub, "add", ".gitattributes");
  sh(sub, "commit", "-q", "-m", "attributes");
  sh(ws, "add", "sub");
  sh(ws, "commit", "-q", "-m", "sub", "--", "sub");
  renameSync(sub + "/.git", top + "/scene/subgit");
  // Of another size than recorded, so that whoever looks has to read it.
  file(sub + "/s.txt", "changed in there\n");
  // Somebody else's repository, outside the workspace and in it.
  for (const at of [top + "/scene/theirs", ws + "/theirs"]) {
    commitFile(repository(at), "t.txt");
    // Inside, the outer repository doesn't see it.
    appendFileSync(ws + "/.git/info/exclude", "/theirs/\n/kept/\n");
  }
});
afterAll(cleanUp);

interface Scene {
  readonly at: string;
  readonly ws: string;
  readonly events: Event[];
  readonly runner: ProcessRunner;
  readonly g: GitOperations;
  readonly hidden: (p: string) => boolean;
  when: (args: readonly string[]) => void;
}
/**
 * A copy of the scene, and git operations that call `when` right before each git starts, as the last thing of all.
 *
 * @param below the folder of the repository that is the workspace, such as "/d"
 */
async function scene(below = "", exe?: (ws: string) => Executable): Promise<Scene> {
  const at = `${top}/${++made}`, ws = at + "/ws", home = dir(at, "home"), events: Event[] = [];
  cpSync(top + "/scene", at, { recursive: true, preserveTimestamps: true });
  // A copy is another file to git, which it would list as changed.
  tryGit(ws, ["update-index", "-q", "--refresh"]);
  let theRunner!: ProcessRunner;
  const runner = (r: ProcessRunner): void => {
    theRunner = r;
    r.beforeStart = () => { s.when(events.findLast(e => e.type === "process.started")!.body["args"] as string[]); };
  };
  const hides = policyFor(ws + below, home), sandbox = await boxOf(ws, home), g = await gitIn(ws + below, { sandbox, events, runner, ...exe && { exe: exe(ws) } });
  const s: Scene = { at, ws, events, runner: theRunner, hidden: hides, g, when: () => {} };
  return s;
}
const evil = (ws: string): void => appendFileSync(ws + "/.git/config", settings(ws));
const swap = (ws: string, put: (git: string) => unknown): void => { renameSync(ws + "/.git", ws + "/kept"); put(ws + "/.git"); };
const settings = (ws: string): string => `[filter "evil"]\n\tclean = ${ws}/.git/evil.sh\n\tsmudge = ${ws}/.git/evil.sh\n`;
/** What may change, whoever does it. */
const CHANGES: Readonly<Record<string, (ws: string) => unknown>> = {
  "a filter program in the settings": evil,
  "a filter program in a repository inside it": ws => {
    cpSync(ws + "/../subgit", ws + "/sub/.git", { recursive: true });
    appendFileSync(ws + "/sub/.git/config", settings(ws));
  },
  "a commondir that shares another repository": ws => {
    appendFileSync(ws + "/theirs/.git/config", settings(ws));
    file(ws + "/.git/commondir", "../theirs/.git\n");
  },
  // Without a HEAD in .git git takes the workspace itself for a repository, with its settings.
  "a workspace that looks like a repository": ws => {
    for (const n of ["objects", "refs", "index", "HEAD"]) cpSync(`${ws}/.git/${n}`, `${ws}/${n}`, { recursive: true });
    file(ws + "/config", settings(ws));
    renameSync(ws + "/.git/HEAD", ws + "/.git/HEAD.kept");
  },
  "a .git that is a link out of the workspace": ws => swap(ws, git => link(git, ws + "/../theirs/.git")),
  "a .git that is a link inside it": ws => swap(ws, git => link(git, ws + "/theirs/.git")),
  "a .git file that leads out of the workspace": ws => swap(ws, git => file(git, `gitdir: ${ws}/../theirs/.git\n`)),
  "a .git file that leads inside it": ws => swap(ws, git => file(git, `gitdir: ${ws}/theirs/.git\n`)),
  "no .git": ws => swap(ws, () => {}),
  "another working tree in the settings": ws => sh(ws, "config", "core.worktree", ws + "/d"),
  "a new file and a hidden one": ws => { file(ws + "/later.txt", "later\n"); file(ws + "/later/.env", "SECRET\n"); },
  "a file where a hidden one's folder was": ws => { rmSync(ws + "/d", { recursive: true }); file(ws + "/d", "a file\n"); },
  "another index": ws => { file(ws + "/later.txt", "later\n"); tryGit(ws, ["add", "later.txt"]); },
};
const OPS: Readonly<Record<string, { readonly req: Fields; readonly work: string }>> = {
  add: { req: { op: "add", paths: ["."] }, work: "update-index" }, commit: { req: { op: "commit", message: "m" }, work: "commit" },
  "restore --staged": { req: { op: "restore", staged: true, paths: ["."] }, work: "reset" }, restore: { req: { op: "restore", paths: ["."] }, work: "restore" },
  switch: { req: { op: "switch", branch: "other" }, work: "switch" }, "switch -c": { req: { op: "switch", branch: "mine", create: true }, work: "switch" },
};
/** All that repositories hold which no call here may change. */
const tree = (d: string): string[] => (readdirSync(d, { recursive: true }) as string[]).sort().map(f =>
  statSync(`${d}/${f}`).isFile() ? `${f} ${Bun.hash(readFileSync(`${d}/${f}`))}` : f);
const others = (ws: string): string => [ws + "/../theirs", ws + "/theirs"].flatMap(at => tree(at + "/.git")).join("\n");
const git = (ws: string): string => existsSync(ws + "/kept") ? ws + "/kept" : ws + "/.git";
/** Asks the repository, which a change may have left without its HEAD. */
function asked(ws: string, ...args: string[]): string {
  const at = git(ws), kept = existsSync(at + "/HEAD.kept");
  if (kept) renameSync(at + "/HEAD.kept", at + "/HEAD");
  const shares = existsSync(at + "/commondir");
  if (shares) renameSync(at + "/commondir", at + "/commondir.kept");
  try { return sh(ws, `--git-dir=${at}`, `--work-tree=${ws}`, ...args); }
  finally {
    if (kept) renameSync(at + "/HEAD", at + "/HEAD.kept");
    if (shares) renameSync(at + "/commondir.kept", at + "/commondir");
  }
}
const entries = (ws: string): string[] => asked(ws, "ls-files", "-s").split("\n");
const head = (ws: string): string => asked(ws, "log", "-1", "--name-only", "--format=%s");
const commandOf = (args: readonly string[]): string => {
  let i = 0;
  while (args[i]!.startsWith("-")) i += args[i] === "-c" ? 2 : 1;
  return args.slice(i).join(" ");
};

/** The question of each call and the scene it was asked in. A copy has the same names and index elsewhere; only a restore's knows the files themselves. */
const questions = new Map<string, { readonly q: Question; readonly at: string }>();
async function agreedOn(s: Scene, op: string, below: string): Promise<Question> {
  const key = op + below, known = op === "restore" ? undefined : questions.get(key);
  if (known !== undefined) return { text: known.q.text, terms: known.q.terms.replaceAll(known.at + "/", s.at + "/") };
  const q = await s.g.question(OPS[op]!.req, s.hidden);
  questions.set(key, { q, at: s.at });
  return q;
}
/** What each git of a call does after the answer when nothing changes, and that it does what was asked. */
async function undisturbed(op: string, below = ""): Promise<string[]> {
  const s = await scene(below), all: string[] = [], agreed = await agreedOn(s, op, below);
  s.when = args => { all.push(commandOf(args)); };
  expect((await s.g.run(OPS[op]!.req, s.hidden, null, agreed)).exitCode, op).toBe(0);
  rmSync(s.at, { recursive: true });
  return all;
}
/** The moments of a call, by the number of the git that is about to start; 0 is before the first. */
function moments(op: string, commands: readonly string[], change = ""): number[] {
  if (ALL) return Array.from({ length: commands.length + 1 }, (_, i) => i);
  const write = commands.findIndex(c => c.startsWith("-c core.precomposeunicode=false " + OPS[op]!.work) || c.startsWith(OPS[op]!.work + " ")) + 1;
  const mayStart = (c: string): boolean => /^(?:add --dry-run|diff-files|diff (?!--cached))/.test(c);
  const filters = /filter|commondir|looks like/.test(change) ? commands.flatMap((c, i) => mayStart(c) ? [i + 1] : []) : [];
  // Another .git outside, or none, is like one inside, which has them all.
  const last = /out of the workspace|no \.git/.test(change) ? [write] : [write - 1, write];
  return [...new Set([0, ...last, ...filters])];
}

/** Asks, changes something at the nth git from then on, and says what went wrong. */
async function tried(op: string, change: string, nth: number, below = ""): Promise<string[]> {
  const s = await scene(below), { ws, g, hidden } = s, { req } = OPS[op]!, before = { entries: entries(ws), head: head(ws) };
  const agreed = await agreedOn(s, op, below);
  let n = 0, at = "the answer", index: string[] = before.entries, then = "";
  const now = (): void => {
    CHANGES[change]!(ws);
    [index, then] = [entries(ws), others(ws)];
  };
  if (nth === 0) now();
  s.when = args => { if (++n === nth) { at = commandOf(args); now(); } };
  // It may refuse, or do what was asked.
  await g.run(req, hidden, null, agreed).catch((e: unknown) => { expect(e).toBeInstanceOf(Error); });
  expect(n, `${op}: ${change}: there is a git number ${nth}`).toBeGreaterThanOrEqual(nth);
  const wrong: string[] = [], after = entries(ws), names = (all: readonly string[]): string[] => all.map(e => e.slice(e.indexOf("\t") + 1));
  if (existsSync(git(ws) + "/ran.txt")) wrong.push("a program of the repository's ran");
  if (existsSync(ws + "/HEAD") && readFileSync(ws + "/HEAD", "utf8") !== "ref: refs/heads/main\n") wrong.push("it made a branch in the workspace itself");
  if (others(ws) !== then) wrong.push("it wrote in another repository");
  const secret = (all: readonly string[]): string => names(all).filter(f => f.endsWith(".env")).join();
  if (secret(after) !== secret(before.entries)) wrong.push("hidden files: " + secret(after));
  const added = after.filter(e => !index.includes(e)).map(e => names([e])[0]!);
  if (op === "add" && added.some(f => !(below === "" ? [".dotrc", "a.txt", "d/n.txt"] : ["d/n.txt"]).includes(f))) wrong.push("staged and not asked: " + added);
  if (op === "commit" && head(ws) !== before.head && head(ws) !== "m\n\nstaged.txt") wrong.push("committed and not asked: " + head(ws).split("\n").slice(2));
  if (op === "restore" && change === "a new file and a hidden one" && readFileSync(ws + "/later.txt", "utf8") !== "later\n") wrong.push("restored and not asked");
  if (op === "restore --staged") {
    const left = index.filter(e => !after.includes(e)).map(e => names([e])[0]!);
    if (left.some(f => f !== "staged.txt")) wrong.push("unstaged and not asked: " + left);
  }
  rmSync(s.at, { recursive: true });
  return wrong.map(w => `${change}, at ${at.split(" ").slice(0, 3).join(" ")}: ${w}`);
}
/** Four at a time. */
async function each<T>(all: readonly T[], f: (x: T) => Promise<void>): Promise<void> {
  const left = [...all], work = async (): Promise<void> => { for (let x = left.shift(); x !== undefined; x = left.shift()) await f(x); };
  await Promise.all([work(), work(), work(), work()]);
}

describe("whatever changes, at whatever moment", () => {
  async function holds(op: string, changes: readonly string[], below = ""): Promise<void> {
    const commands = await undisturbed(op, below), wrong: string[] = [];
    const all = changes.flatMap(change => moments(op, commands, change).map(n => [change, n] as const));
    await each(all, async ([change, n]) => { wrong.push(...await tried(op, change, n, below)); });
    expect(wrong).toEqual([]);
  }
  for (const op of Object.keys(OPS)) test("git " + op, () => holds(op, Object.keys(CHANGES)));

  // There git is asked where the workspace is, as JHarness gives it no working tree.
  test("in a workspace below the repository's own folder", async () => {
    const changes = ["a new file and a hidden one", "a filter program in the settings", "a commondir that shares another repository", "a .git file that leads inside it",
      "another index"];
    for (const op of ["add", "commit"]) await holds(op, changes, "/d");
  });
});

/** Runs a request after its question. */
async function answered(s: Scene, req: Fields): Promise<string> {
  try { const r = await s.g.run(req, s.hidden, null, await s.g.question(req, s.hidden)); return `exit ${r.exitCode}`; }
  catch (e) { return "refused: " + (e as Error).message; }
}
const INDEX_ONLY = ["add", "commit", "restore --staged"];

describe("what a lookup that is gone guarded", () => {
  // The sandbox's own wall, for a change that comes when git runs already: it writes in the folder that was checked, whatever .git leads to by then.
  test("git may write in the checked folder alone, also when .git is a link or a file after its start", async () => {
    await each(INDEX_ONLY.flatMap(op => Object.keys(CHANGES).filter(c => /a \.git/.test(c)).map(change => [op, change] as const)), async ([op, change]) => {
      const what = `${op}: ${change}`, { req, work } = OPS[op]!;
      const s = await scene("", ws => stub(ws, work, "touch .git/started; while [ -e .git/started ]; do sleep 0.02; done")), { ws } = s, before = others(ws);
      const prepare = s.runner.sandbox.prepare.bind(s.runner.sandbox), writable: (readonly string[])[] = [];
      s.runner.sandbox.prepare = (argv, cwd, grants, ...more) => {
        if (argv.includes(work)) writable.push([String(grants?.noWorkspace), ...grants?.writable ?? []]);
        return prepare(argv, cwd, grants, ...more);
      };
      const end = answered(s, req);
      await until("the write", () => existsSync(ws + "/.git/started"));
      CHANGES[change]!(ws);
      expect(await end, what).not.toBe("exit 0");
      expect(writable, what).toEqual([["true", ws + "/.git"]]);
      expect(others(ws), what).toBe(before);
      rmSync(s.at, { recursive: true });
    });
  });

  // Here the checked folder stays as it is, and only what leads git to it changes.
  test("a .git file that says something else is noticed, and what git may write is what was checked", async () => {
    const ops = ["add", "restore --staged", "restore", "switch", "switch -c"], all: (readonly [op: string, n: number])[] = [];
    for (const op of ops) all.push(...moments(op, await undisturbed(op)).filter(n => n > 0).map(n => [op, n] as const));
    await each(all, async ([op, n]) => {
      const s = await scene(), { ws, hidden } = s, { req, work } = OPS[op]!, store = ws + "/kept";
      renameSync(ws + "/.git", store);
      const leads = (to: string): unknown => file(ws + "/.git", `gitdir: ${to}\n`), theirs = others(ws);
      leads(store);
      const agreed = await s.g.question(req, hidden), before = [entries(ws), head(ws), readFileSync(store + "/HEAD", "utf8")];
      const prepare = s.runner.sandbox.prepare.bind(s.runner.sandbox), writable: (readonly string[])[] = [];
      s.runner.sandbox.prepare = (argv, cwd, grants, ...more) => {
        if (argv.includes(work) && grants?.noWorkspace) writable.push(grants.writable);
        return prepare(argv, cwd, grants, ...more);
      };
      let i = 0;
      s.when = () => { if (++i === n) leads(ws + "/theirs/.git"); };
      const said = await s.g.run(req, hidden, null, agreed).then(x => `exit ${x.exitCode}`, () => "refused"), what = `${op} ${n}: ${said}`;
      expect([said === "exit 0", i >= n], what).toEqual([false, true]);
      expect([others(ws), entries(ws), head(ws), readFileSync(store + "/HEAD", "utf8")], what).toEqual([theirs, ...before]);
      for (const w of writable) expect(w, what).toEqual([store]);
      rmSync(s.at, { recursive: true });
    });
  });

  // Nobody checked it: its branches may be a link to another repository's.
  test("where the check finds no repository git writes nothing, whatever is there a moment later", async () => {
    await each(Object.keys(OPS).flatMap(op => [[op, ""], [op, "/HEAD"]] as const), async ([op, part]) => {
      for (const n of ALL ? [0, 1, 2, 3] : [0, 2]) {
        const s = await scene(), { ws } = s;
        const now = (): unknown[] => [entries(ws), head(ws), readFileSync(ws + "/.git/HEAD", "utf8"), readFileSync(ws + "/a.txt", "utf8")], before = now();
        for (const at of [ws, ws + "/theirs"]) sh(at, "pack-refs", "--all");
        rmSync(ws + "/.git/refs/heads", { recursive: true });
        link(ws + "/.git/refs/heads", ws + "/theirs/.git/refs/heads");
        const theirs = others(ws), back = (): void => renameSync(s.at + "/away", ws + "/.git" + part);
        renameSync(ws + "/.git" + part, s.at + "/away");
        let i = 0, asking = true;
        // In the question's round, or in the one after the answer.
        s.when = () => { if (asking === (n === 0) && ++i === Math.max(n, 2)) back(); };
        const q = await s.g.question(OPS[op]!.req, s.hidden).catch((e: Error) => { expect(e.message).toContain("not a git repository"); return null; });
        asking = false;
        s.events.length = 0;
        const said = await s.g.run(OPS[op]!.req, s.hidden, null, n === 0 ? null : q).then(x => `exit ${x.exitCode} ${x.output}`, (e: Error) => e.message);
        const what = `${op}${part} ${n}: ${said}`;
        if (existsSync(s.at + "/away")) {
          expect(said, what).toContain("not a git repository");
          back();
        }
        expect(s.events.filter(e => e.type === "process.started" && e.body["lookup"] === undefined), what).toEqual([]);
        expect([others(ws), ...now()], what).toEqual([theirs, ...before]);
        rmSync(s.at, { recursive: true });
      }
    });
  });

  // Outside the workspace only what names it back is its repository, and core.worktree is where a submodule's does.
  test("core.worktree is asked for where it counts, and counts as it is then", async () => {
    const plain = await scene();
    expect(await answered(plain, OPS["add"]!.req)).toBe("exit 0");
    expect(argvs(plain.events).filter(a => a.includes("core.worktree"))).toEqual([]);
    for (let n = 0, over = false; !over && (ALL || n <= 2); n++) for (const change of ["core.worktree", ".git"]) {
      const at = temp(), main = repository(at + "/main"), sub = repository(at + "/sub"), theirs = repository(at + "/theirs");
      for (const [d, f] of [[main, "m"], [sub, "s"], [theirs, "t"]] as const) commitFile(d, f + ".txt");
      sh(main, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
      sh(main, "submodule", "absorbgitdirs");
      const ws = main + "/sub", events: Event[] = [], req = { op: "add", paths: ["n.txt"] }, index = sh(theirs, "ls-files", "-s");
      identity(ws);
      file(ws + "/n.txt");
      const now = (): void => {
        if (change === ".git") file(ws + "/.git", `gitdir: ${theirs}/.git\n`);
        else sh(theirs, "config", "--file", main + "/.git/modules/sub/config", "core.worktree", theirs);
      };
      let i = 0, armed = false;
      const runner = (r: ProcessRunner): void => { r.beforeStart = () => { if (armed && ++i === n) now(); }; };
      const g = await gitIn(ws, { sandbox: await boxOf(at), events, runner }), q = await g.question(req);
      expect(argvs(events).filter(a => a.includes("core.worktree")).length).toBe(1);
      armed = true;
      if (n === 0) now();
      const said = await g.run(req, null, null, q).then(r => `exit ${r.exitCode}`, (e: Error) => e.message);
      if (n === 0 || n === 1 && change === "core.worktree") expect(said, `${change} ${n}`).toContain("doesn't name this folder as its own");
      if (n > i) expect(said).toBe("exit 0");
      // JHarness gives git the working tree, so only another repository matters by then.
      expect(sh(theirs, "ls-files", "-s"), `${change} ${n}: ${said}`).toBe(index);
      over = n > i;
    }
  });

  /** Runs the call after its question, with `now` right before each git; gives its result or its refusal. */
  async function changing(s: Scene, req: Fields, now: (command: string) => void): Promise<{ readonly exit: number | null; readonly said: string }> {
    const agreed = await s.g.question(req, s.hidden);
    s.when = args => { now(commandOf(args)); };
    return s.g.run(req, s.hidden, null, agreed).then(x => ({ exit: x.exitCode, said: x.output }), (e: Error) => ({ exit: null, said: e.message }));
  }
  // Such as a git status in another terminal, which writes what it learned of the files into the index.
  test("a commit goes on when the index was written again with the same entries, and only then", async () => {
    for (const [times, more, ok] of [[1, false, true], [2, false, true], [Infinity, false, false], [1, true, false]] as const) {
      const s = await scene(), { ws } = s, at = ws + "/.git/index", was = head(ws);
      let n = 0;
      const { exit, said } = await changing(s, OPS["commit"]!.req, c => {
        if (!c.startsWith("commit ") || ++n > times) return;
        if (more) sh(ws, "add", "a.txt"); else { copyFileSync(at, at + ".new"); renameSync(at + ".new", at); }
      });
      expect([exit, head(ws)], `${times} ${more}: ${said}`).toEqual(ok ? [0, "m\n\nstaged.txt"] : [null, was]);
      if (!ok) expect(said).toBe("the repository's index changed while JHarness looked at it, so git didn't start; run it again");
      expect(n, "it isn't tried for ever").toBeLessThanOrEqual(3);
      rmSync(s.at, { recursive: true });
    }
  });

  test("a commit doesn't take another shared part of a split index", async () => {
    const s = await scene(), { ws } = s, was = head(ws), other = sh(ws, "rev-parse", "HEAD:b.txt"), staged = sh(ws, "rev-parse", ":staged.txt");
    // An entry as young as the shared part would stay in the index too.
    utimesSync(ws + "/staged.txt", 1e9, 1e9);
    tryGit(ws, ["update-index", "-q", "--refresh"]);
    for (let i = 0; i < 2; i++) sh(ws, "update-index", "--split-index");
    expect(readFileSync(ws + "/.git/index").includes(Buffer.from(staged, "hex"))).toBeFalse();
    // git sets the shared part's time whenever it reads the index, as each lookup of ours does: that alone stops nothing.
    cpSync(s.at, s.at + "-same", { recursive: true, preserveTimestamps: true });
    const same = s.at + "-same/ws", g = await gitIn(same, { sandbox: await boxOf(same) });
    expect((await g.run(OPS["commit"]!.req, null, null, await g.question(OPS["commit"]!.req))).exitCode).toBe(0);
    expect(head(same)).toBe("m\n\nstaged.txt");
    const once = await scene(), at = once.ws + "/.git", events = once.events;
    tryGit(once.ws, ["update-index", "--split-index"]);
    const time = (): number => statSync(`${at}/${readdirSync(at).find(n => n.startsWith("sharedindex."))!}`).mtimeMs, was0 = time();
    expect([await answered(once, OPS["commit"]!.req), time() > was0], "git did set it").toEqual(["exit 0", true]);
    expect(argvs(events).filter(a => a.includes("--full-name")).length, "the index is read once a round").toBe(2);
    const shared = readdirSync(ws + "/.git").filter(n => n.startsWith("sharedindex.")).map(n => `${ws}/.git/${n}`);
    expect(shared.length).toBe(1);
    const { exit, said } = await changing(s, OPS["commit"]!.req, c => {
      if (!c.startsWith("commit ")) return;
      const b = readFileSync(shared[0]!), at = b.indexOf(Buffer.from(staged, "hex"));
      expect(at).toBeGreaterThan(0);
      Buffer.from(other, "hex").copy(b, at);
      writeFileSync(shared[0]!, b);
      expect(sh(ws, "rev-parse", ":staged.txt"), "git takes it").toBe(other);
    });
    expect([exit, head(ws), said]).toEqual([null, was, "the repository's index changed while JHarness looked at it, so git didn't start; run it again"]);
  });

  test("a commit that waits for the index to be the same again shows no failed git", async () => {
    const s = await scene(), { ws } = s, at = ws + "/.git/index", prepare = s.runner.sandbox.prepare.bind(s.runner.sandbox);
    let again = 0;
    // While the sandbox is made ready, which takes the most time by far.
    s.runner.sandbox.prepare = async (argv, ...more) => {
      const launch = await prepare(argv, ...more);
      if (argv.includes("commit") && ++again === 1) { copyFileSync(at, at + ".new"); renameSync(at + ".new", at); }
      return launch;
    };
    expect(await answered(s, OPS["commit"]!.req)).toBe("exit 0");
    expect(again).toBe(2);
    expect(s.events.filter(e => e.type === "process.completed" && e.body["exitCode"] !== 0).map(e => e.body)).toEqual([]);
    expect(s.events.filter(e => e.type === "process.started" && e.body["lookup"] === undefined).length).toBe(1);
  });

  test("a fetch, pull or push is about the repository that its question was about", async () => {
    for (const req of [{ op: "fetch" }, { op: "pull" }, { op: "push" }]) {
      const s = await scene(), { ws } = s;
      // The same remote and the same commits on the same branch.
      sh(ws, "config", "remote.origin.url", "https://example.invalid/x.git");
      sh(ws, "config", "branch.main.remote", "origin");
      cpSync(ws + "/.git", ws + "/theirs/.git", { recursive: true, force: true });
      const agreed = await s.g.question(req, s.hidden);
      swap(ws, git => file(git, `gitdir: ${ws}/theirs/.git\n`));
      const said = await s.g.run(req, s.hidden, null, agreed).then(() => "done", (e: Error) => e.message);
      expect(said, req.op).toStartWith("nothing was done: what it would do changed since the question.");
      rmSync(s.at, { recursive: true });
    }
  });

  test("a fetch, pull or push goes nowhere when the check finds no repository, though one is there a moment later", async () => {
    for (const req of [{ op: "fetch" }, { op: "pull" }, { op: "push" }]) {
      const s = await scene(), { ws } = s, at = ws + "/.git/HEAD";
      sh(ws, "config", "remote.origin.url", "https://example.invalid/x.git");
      let away = false;
      s.when = args => {
        const checks = args.includes("--git-common-dir");
        if (checks === away) return;
        if (checks) renameSync(at, at + ".kept"); else renameSync(at + ".kept", at);
        away = checks;
      };
      const said = await s.g.question(req, s.hidden).then(q => "asked: " + q.text, (e: Error) => e.message);
      expect(said, req.op).toContain("not a git repository");
      rmSync(s.at, { recursive: true });
    }
  });

  // With some of them git writes files of its own while it only reads.
  test("the user's settings for git's index and files stop no ordinary call", async () => {
    const some = [["core.splitIndex", "true"], ["splitIndex.maxPercentChange", "0"], ["core.untrackedCache", "true"], ["core.fsmonitor", "true"],
      ["index.version", "4"], ["feature.manyFiles", "true"], ["core.checkStat", "minimal"], ["core.preloadIndex", "true"]] as const;
    const more = [["index.skipHash", "true"], ["index.threads", "4"], ["core.trustctime", "false"], ["core.sharedRepository", "group"]] as const;
    await each(ALL ? [...some, ...more] : some, async ([key, value]) => {
      const s = await scene(), { ws } = s;
      if (key.startsWith("splitIndex.")) sh(ws, "config", "core.splitIndex", "true");
      sh(ws, "config", key, value);
      // As in another terminal, which writes the index the way that the setting says.
      const status = (): unknown => tryGit(ws, ["-c", "core.fsmonitor=false", "status"]);
      for (const [i, op] of ["switch", "add", "commit", "add", "restore --staged", "restore", "switch -c"].entries()) {
        if (["add", "restore"].includes(op)) file(ws + "/a.txt", `edit ${i}\n`);
        status();
        expect(await answered(s, OPS[op]!.req), `${key}=${value}: ${i} ${op}`).toBe("exit 0");
      }
      expect(s.events.filter(e => e.type === "process.completed" && e.body["exitCode"] === -1), key).toEqual([]);
      rmSync(s.at, { recursive: true });
    });
  });

  test("settings that change once the commit is made raise no doubt about its files", async () => {
    const s = await scene();
    const { exit, said } = await changing(s, OPS["commit"]!.req, c => {
      if (c.startsWith("diff-tree ")) appendFileSync(s.ws + "/.git/config", "# a comment\n");
    });
    expect([exit, said.includes("couldn't")], said).toEqual([0, false]);
  });

  // git update-ref starts no filter, and what it did has to be taken back whatever the settings say by then.
  test("a branch that an update moved goes back though the settings changed", async () => {
    for (let n = 1, over = false; !over; n++) {
      const s = await scene(), { ws } = s, req = { op: "switch", branch: "behind", update: true };
      sh(ws, "branch", "behind", "other~1");
      for (const [k, v] of [["remote.origin.url", "https://example.invalid/x.git"], ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
        ["branch.behind.remote", "origin"], ["branch.behind.merge", "refs/heads/behind"]] as const) sh(ws, "config", k, v);
      sh(ws, "update-ref", "refs/remotes/origin/behind", "other");
      const was = sh(ws, "rev-parse", "behind");
      let i = 0, moved = false;
      const { exit, said } = await changing(s, req, c => {
        moved ||= c.startsWith("update-ref ");
        // Only from the step that moves the branch on, as before it nothing was done.
        if (moved && ++i === n) appendFileSync(ws + "/.git/config", "# a comment\n");
      });
      over = i < n;
      const on = readFileSync(ws + "/.git/HEAD", "utf8") === "ref: refs/heads/behind\n";
      expect([on, sh(ws, "rev-parse", "behind") === was], `${n}: ${said}`).toEqual([exit === 0, exit !== 0]);
      if (over) expect(exit).toBe(0);
      rmSync(s.at, { recursive: true });
    }
  });

  test("a call that is stopped between its steps says what it did", async () => {
    const many = 2001;
    await each([["add", "update-index", "staged", true], ["add", "update-index", "staged", false], ["restore", "restore", "restored", false],
      ["restore --staged", "reset", "unstaged", false]] as const, async ([op, work, done, small]) => {
      const s = await scene(), { ws } = s;
      // A file that is gone is a step by itself.
      if (small) rmSync(ws + "/b.txt");
      else for (const [text, commit] of [["1\n", true], ["22\n", false]] as const) {
        for (let i = 0; i < many; i++) file(`${ws}/m/${i}.txt`, text);
        if (commit) { sh(ws, "add", "m"); sh(ws, "commit", "-q", "-m", "many", "--", "m"); }
      }
      if (op === "restore --staged") sh(ws, "add", "m");
      const changed = (): number => sh(ws, "diff", ...op === "restore" ? [] : ["--cached"], "--name-only").split("\n").length, before = changed();
      let n = 0;
      const { exit, said } = await changing(s, OPS[op]!.req, c => {
        if (c.includes(work + " ") && ++n === 2) appendFileSync(ws + "/.git/config", "# a comment\n");
      });
      expect([n, exit], said).toEqual([2, 1]);
      expect(said).toBe("the repository's settings changed while JHarness looked at it, so git didn't start; run it again.\n"
        + `The first ${small ? "file was" : "2000 files were"} ${done}.\n`);
      expect(Math.abs(changed() - before), op).toBe(small ? 1 : 2000);
      rmSync(s.at, { recursive: true });
    });
  });

  test("where the workspace is in the repository is known only where JHarness said it", async () => {
    const asked = async (below: string): Promise<boolean> => {
      const s = await scene(below);
      expect(await answered(s, OPS["add"]!.req)).toBe("exit 0");
      return argvs(s.events).some(a => a.includes("--show-prefix"));
    };
    expect([await asked(""), await asked("/d")]).toEqual([false, true]);
  });
});
