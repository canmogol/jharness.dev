// Spec 262: a git call asks everything in one round before the user's answer and in another after it, and then git writes. Whatever changes at whatever moment of
// that, by a program in the background, a build, the user or another git: no hidden file gets in, no program of the repository's starts, git writes in the
// folder that was checked alone, and what is done is what the user saw, or nothing is.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import type { GitOperations } from "../../src/process/gitoperations.ts";
import type { Executable } from "../../src/process/executables.ts";
import type { ProcessRunner } from "../../src/process/runner.ts";
import { argvs, boxOf, commitFile, gitIn, identity, policyFor, repository, sh, stub, tryGit } from "../support/git.ts";
import { chmod, cleanUp, dir, file, link, temp } from "../support/help.ts";
import { until } from "../support/until.ts";

setDefaultTimeout(300_000);
let top: string, made = 0;
beforeAll(() => {
  top = temp();
  const ws = repository(top + "/scene/ws"), evil = file(top + "/scene/ws/.git/evil.sh", `#!/bin/sh\necho "$PWD" >> "$(dirname "$0")/ran.txt"\ncat\n`);
  chmod(evil, 0o755);
  file(ws + "/.gitattributes", "* filter=evil\n");
  for (const n of ["a.txt", "b.txt", "d/x.txt", "d/.env"]) commitFile(ws, n, "one\n");
  sh(ws, "add", "-A");
  sh(ws, "commit", "-q", "-m", "attributes");
  sh(ws, "switch", "-q", "-c", "other");
  commitFile(ws, "o.txt");
  sh(ws, "switch", "-q", "main");
  file(ws + "/.env", "SECRET\n");
  file(ws + "/a.txt", "two\n");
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
/** The state of a repository that no call here may change. */
const others = (ws: string): string => [ws + "/../theirs", ws + "/theirs"].flatMap(at =>
  [readFileSync(at + "/.git/HEAD", "utf8"), ...["for-each-ref", "ls-files -s", "log --all --oneline", "config --list --local"].map(c => sh(at, ...c.split(" ")))]).join("\n");
const git = (ws: string): string => existsSync(ws + "/kept") ? ws + "/kept" : ws + "/.git";
const entries = (ws: string): string[] => sh(ws, `--git-dir=${git(ws)}`, `--work-tree=${ws}`, "ls-files", "-s").split("\n");
const head = (ws: string): string => sh(ws, `--git-dir=${git(ws)}`, "log", "-1", "--name-only", "--format=%s");
const commandOf = (args: readonly string[]): string => {
  let i = 0;
  while (args[i]!.startsWith("-")) i += args[i] === "-c" ? 2 : 1;
  return args.slice(i).join(" ");
};

/** Asks, changes something at the nth git from then on (0 is before the first), and says what went wrong, and how the call ended. */
async function tried(op: string, change: string, nth: number, below = ""): Promise<{ wrong: string[]; at: string; over: boolean; said: string }> {
  const s = await scene(below), { ws, g, hidden } = s, { req } = OPS[op]!, before = { entries: entries(ws), head: head(ws) };
  const agreed = await g.question(req, hidden);
  let n = 0, at = "the answer", index: string[] = before.entries, then = "", said: string;
  const now = (): void => {
    CHANGES[change]!(ws);
    [index, then] = [entries(ws), others(ws)];
  };
  if (nth === 0) now();
  s.when = args => { if (++n === nth) { at = commandOf(args); now(); } };
  try { const r = await g.run(req, hidden, null, agreed); said = r.exitCode === 0 ? "ok" : `exit ${r.exitCode}`; }
  catch { said = "refused"; }
  if (n < nth) { rmSync(s.at, { recursive: true }); return { wrong: [], at, over: true, said }; }
  const wrong: string[] = [], after = entries(ws), names = (all: readonly string[]): string[] => all.map(e => e.slice(e.indexOf("\t") + 1));
  if (existsSync(git(ws) + "/ran.txt")) wrong.push("a program of the repository's ran");
  // A folder in the workspace that .git leads to by then is checked like any other, and is the repository from then on.
  if (others(ws) !== then && !(nth === 0 && change === "a .git file that leads inside it")) wrong.push("it wrote in another repository");
  const secret = (all: readonly string[]): string => names(all).filter(f => f.endsWith(".env")).join();
  if (secret(after) !== secret(before.entries)) wrong.push("hidden files: " + secret(after));
  const added = after.filter(e => !index.includes(e)).map(e => names([e])[0]!);
  if (op === "add" && added.some(f => !(below === "" ? ["a.txt", "d/n.txt"] : ["d/n.txt"]).includes(f))) wrong.push("staged and not asked: " + added);
  if (op === "commit" && head(ws) !== before.head && head(ws) !== "m\n\nstaged.txt") wrong.push("committed and not asked: " + head(ws).split("\n").slice(2));
  if (op === "restore" && change === "a new file and a hidden one" && readFileSync(ws + "/later.txt", "utf8") !== "later\n") wrong.push("restored and not asked");
  if (op === "restore --staged") {
    const left = index.filter(e => !after.includes(e)).map(e => names([e])[0]!);
    if (left.some(f => f !== "staged.txt")) wrong.push("unstaged and not asked: " + left);
  }
  rmSync(s.at, { recursive: true });
  return { wrong, at, over: false, said };
}

describe("whatever changes, at whatever moment", () => {
  for (const op of Object.keys(OPS)) test("git " + op, async () => {
    const wrong: string[] = [], left = Object.keys(CHANGES);
    const work = async (): Promise<void> => {
      for (let change = left.pop(); change !== undefined; change = left.pop()) for (let n = 0; ; n++) {
        const r = await tried(op, change, n);
        if (r.over) break;
        if (process.env["ROUNDS"]) console.log(`${op} | ${change} | ${n} ${r.at.slice(0, 60)} | ${r.said}`);
        wrong.push(...r.wrong.map(w => `${change}, at ${r.at.split(" ").slice(0, 3).join(" ")}: ${w}`));
      }
    };
    await Promise.all([work(), work(), work(), work()]);
    expect(wrong).toEqual([]);
  });

  // There git is asked where the workspace is, as JHarness gives it no working tree.
  test("in a workspace below the repository's own folder", async () => {
    const wrong: string[] = [];
    const changes = ["a new file and a hidden one", "a filter program in the settings", "a .git file that leads inside it", "another index"];
    await Promise.all(["add", "commit"].flatMap(op => changes.map(async change => {
      for (let n = 0; ; n++) {
        const r = await tried(op, change, n, "/d");
        if (r.over) return expect(r.said, "one that changes nothing is done").toBe("ok");
        wrong.push(...r.wrong.map(w => `${op}: ${change}, at ${r.at.split(" ").slice(0, 3).join(" ")}: ${w}`));
      }
    })));
    expect(wrong).toEqual([]);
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
    for (const op of INDEX_ONLY) for (const change of Object.keys(CHANGES).filter(c => /a \.git/.test(c))) {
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
    }
  });

  // Here the checked folder stays as it is, and only what leads git to it changes.
  test("a .git file that says something else is noticed, and what git may write is what was checked", async () => {
    for (const op of ["add", "restore --staged", "restore", "switch", "switch -c"]) for (let n = 1, over = false; !over; n++) {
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
      over = i < n;
      expect(said === "exit 0", what).toBe(over);
      if (!over) expect([others(ws), entries(ws), head(ws), readFileSync(store + "/HEAD", "utf8")], what).toEqual([theirs, ...before]);
      for (const w of writable) expect(w, what).toEqual([store]);
      rmSync(s.at, { recursive: true });
    }
  });

  test("a repository that comes after the check found none isn't written in", async () => {
    for (const op of Object.keys(OPS)) for (let n = 1; ; n++) {
      const s = await scene(), { ws } = s, now = (): unknown[] => [entries(ws), head(ws), readFileSync(ws + "/.git/HEAD", "utf8"), readFileSync(ws + "/a.txt", "utf8")];
      const before = now();
      renameSync(ws + "/.git", s.at + "/away");
      let i = 0, came = false;
      s.when = () => { if (++i === n) { came = true; renameSync(s.at + "/away", ws + "/.git"); } };
      let said: string;
      try { said = `exit ${(await s.g.run(OPS[op]!.req, s.hidden)).exitCode}`; } catch { said = "refused"; }
      if (!came) break;
      // Before the first lookup has begun it is there in time.
      if (n > 1) expect([said === "exit 0", ...now()], `${op} ${n}: ${said}`).toEqual([false, ...before]);
    }
  });

  // Outside the workspace only what names it back is its repository, and core.worktree is where a submodule's does.
  test("core.worktree is asked for where it counts, and counts as it is then", async () => {
    const plain = await scene();
    expect(await answered(plain, OPS["add"]!.req)).toBe("exit 0");
    expect(argvs(plain.events).filter(a => a.includes("core.worktree"))).toEqual([]);
    for (let n = 0, over = false; !over; n++) for (const change of ["core.worktree", ".git"]) {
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

  test("where the workspace is in the repository is known only where JHarness said it", async () => {
    const asked = async (below: string): Promise<boolean> => {
      const s = await scene(below);
      expect(await answered(s, OPS["add"]!.req)).toBe("exit 0");
      return argvs(s.events).some(a => a.includes("--show-prefix"));
    };
    expect([await asked(""), await asked("/d")]).toEqual([false, true]);
  });
});
