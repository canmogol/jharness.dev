// Asks this port and JHarness 0.0.6's own Java classes what git calls say and leave that run out of time, are stopped, killed, fail or can't be looked up, on copies of random
// repositories in the real sandbox: a stand-in git does something else for one command, and the time of one command is out once that one has made a file, or at once.
// And the closing lines for made-up answers of git.
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fields } from "../../src/events/json.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { GitClosing, killed, type Clone, type Head, type Left, type Repository } from "../../src/process/gitclosing.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import type { Waiting } from "../../src/process/runner.ts";
import { file } from "../../test/support/help.ts";
import { Gen } from "../../test/support/gen.ts";
import { commitFile, GIT, gitIn, holds, outOfTimeAt, repository, sh, stub, tryGit } from "../../test/support/git.ts";

const [given = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(given, { recursive: true });
const out = realpathSync(given), work = join(out, "tree");
rmSync(work, { recursive: true, force: true });
const chance = (one: number): boolean => g.below(one) === 0;
const text = (of: readonly string[], most: number): string => Array.from({ length: g.below(most + 1) }, () => g.of(of)).join("");
const dir = (p: string): string => { mkdirSync(p, { recursive: true }); return p; };
const questions: Fields[] = [], what: string[] = [], answers: unknown[] = [], counts = new Map<string, number>();
function ask(q: Fields, a: unknown, kind: string): void {
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
  what.push(JSON.stringify(q).slice(0, 900));
  questions.push(q);
  answers.push(a);
}

const told = (l: Left): unknown[] => [l.op, l.stopped, l.files, l.user, l.agent];

// ---- The lines for what git may have said ----

const SAID = ["error: Your local changes to the following files would be overwritten by merge:\n\ta\n", "error: Your local changes to the following files would be overwritten by checkout:\n",
  "error: The following untracked working tree files would be removed by checkout:\n", "error: The following untracked working tree files would be lost\n",
  "error: Updating the following directories would lose untracked files in them:\n", "error: Refusing to remove the current working directory:\n",
  "error: you need to resolve your current index first\n", "error: Merging is not possible because you have unmerged files.\n", "fatal: cannot switch branch while rebasing\n",
  "fatal: cannot switch branch in the middle of a merge\n", "fatal: You have not concluded your merge (MERGE_HEAD exists).\n", "fatal: Not possible to fast-forward, aborting.\n",
  "fatal: refusing to merge unrelated histories\n", "fatal: invalid reference: x\n", "fatal: a branch is expected, got commit 'x'\n", "fatal: 'x' is already used by worktree at '/y'\n",
  "fatal: 'x' is already checked out at '/y'\n", "fatal: Unable to create '/w/.git/index.lock': File exists.\n", "error: Unable to create '/w/.git/HEAD.lock': File exists.\n",
  "fatal: 'it's' is already checked out at '/y'\n", "hint: x\n", "hint:\n", "hint: y", "Updating 1a2b..3c4d\n", "Updating 1a2b..3c4d", "Updating 1a2B..3c4d\n", "Updating x\n", "\n", "\r\n", "\r", " ",
  "\u0085", "\u2028", "Aborting\n", "warning: a\n", "a.txt: needs merge\n", "error: "];
const HASHES = ["0123456789abcdef0123456789abcdef01234567", "0123456789abcdef0123456789abcdef01234568", "a".repeat(64), "abc"];
const NAMES = ["main", "feature/x", "a\u202eb", "x\"y", "é", "n".repeat(320)];
const heads = (): Head | null => chance(5) ? null : chance(3) ? { ref: null, commit: g.of(HASHES) }
  : { ref: g.of(["refs/heads/", "refs/heads/", "refs/heads/", "refs/x/"]) + g.of(NAMES), commit: chance(5) ? null : g.of(HASHES) };
const CLONES: readonly Clone[] = ["complete", "no files", "no commit", "unfinished", "unknown"], folder = dir(work + "/there");
for (let i = 0; i < 20_000 * k; i++) {
  const op = g.of(["switch", "switch", "pull", "pull", "commit", "add", "restore", "push", "clone", "fetch", "log"]);
  const q = {
    kind: "lines", op, ms: g.of([1, 60_000, 600_000]), head: heads(), lock: g.of([null, null, ".git/index.lock", "/a b/\n.git/index.lock"]), clone: g.of(CLONES),
    exit: g.of([0, 1, 1, 128, 128, 129, 130, 137, 143, 192, 193, 255, -1]), late: chance(3), said: text(SAID, 4),
    does: Array.from({ length: g.below(6) }, () => g.of<() => unknown[]>([
      () => ["switchesTo", g.of(NAMES), chance(2)], () => ["makesBranch", g.of(NAMES)], () => ["movesTo", g.of(HASHES)], () => ["commitsOn", heads()],
      () => ["changesFiles", g.of(["staged", "unstaged", "restored"])], () => ["locksIndex"], () => ["gets", g.below(9) + 1], () => ["did", g.below(3)], () => ["add", g.of(["One.", "Two."])],
      () => ["begins"], () => ["begins"], () => ["begins"], () => ["fetches"], () => ["standsAs", "Main is there."], () => ["restored", g.below(3) - 1, 2, g.below(2)],
    ])()),
    folder: [chance(2) ? folder : folder + "/gone", g.of(["c", "a\tb"])],
  };
  // HEAD's commit is always known once it is on no branch.
  const before = q.does.findLast(d => d[0] === "commitsOn")?.[1] as Head | null | undefined;
  // A HEAD that is without a commit all of a sudden: 0.0.6 says that no commit was made, and here nothing is claimed.
  if (op === "commit" && before?.commit != null && q.head?.commit === null) q.head = null;
  const repository: Repository = { head: async () => q.head, lock: async () => q.lock, clone: async () => q.clone,
    // Here whose commit it is was read from git; 0.0.6 takes any for its own.
    branch: async () => null, commit: async () => ({ parents: before?.commit == null ? [] : [before.commit], message: "m" }) }, c = new GitClosing(op, q.ms, repository);
  c.clones(q.folder[0]!, q.folder[1]!);
  for (const [name, ...args] of q.does) (c as unknown as Record<string, (...a: unknown[]) => void>)[name as string]!(
    ...name === "standsAs" ? [async () => args[0]] : args, ...name === "commitsOn" ? ["m"] : []);
  const r = { exitCode: q.exit, full: q.said, timedOut: q.late };
  ask(q, [await c.lines(r), c.inDoubt(r), killed(r), await c.committed(), c.ms, told(c.ended(r)), told(await c.stopped(repository, true))], "lines");
}

// ---- Whole operations ----

const home = dir(work + "/home"), tmp = dir(work + "/tmp");
const SWITCH = "switch --no-overwrite-ignore", MERGE = "merge --ff-only", COMMIT = "commit --no-verify", COPIES = ["one", "two"] as const;
const REACHED = ": > .git/reached", STUCK = `exec REAL -c "filter.slow.smudge=${REACHED}; exec sleep 60" -c filter.slow.clean=cat -c filter.slow.required=true "$@"`;
/** What the stand-in does, each with whether its time then runs out. */
const DOES: readonly (readonly [does: string, late: boolean])[] = [
  [STUCK, true], [STUCK, true], [`REAL "$@"; ${REACHED}; exec sleep 60`, true], [`REAL "$@"; ${REACHED}; exec sleep 60`, true], [`${REACHED}; exec sleep 60`, true],
  [`trap '' TERM; echo x > .git/index.lock; ${REACHED}; while :; do sleep 1; done`, true], [`echo some; ${REACHED}; exec sleep 60`, true],
  ["REAL \"$@\"; kill -9 $$", false], ["kill -9 $$", false], ["echo half > .git/x; exit 1", false], ["exit 255", false], ["echo 'error: unable to unlink a'; exit 128", false],
  ["REAL \"$@\"; exit 128", false],
];
for (let n = 0; n < 220 * k; n++) {
  const at = repository(`${work}/repos/r${n}`), here = (...a: string[]): string => sh(at, ...a);
  here("symbolic-ref", "HEAD", "refs/heads/work");
  file(at + "/.gitattributes", "*.slow filter=slow\n");
  file(at + "/z.slow", "old\n");
  here("add", ".gitattributes", "z.slow");
  commitFile(at, "a.txt", "old\n");
  here("branch", "up");
  here("branch", "same");
  here("switch", "-q", "-c", "next");
  file(at + "/z.slow", "new\n");
  here("add", "z.slow");
  commitFile(at, "a.txt", "new\n");
  for (const [key, v] of [["remote.origin.url", "https://example.invalid/x.git"], ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
    ["branch.up.remote", "origin"], ["branch.up.merge", "refs/heads/up"]]) here("config", key!, v!);
  here("update-ref", "refs/remotes/origin/up", "HEAD");
  here("switch", "-q", g.of(["work", "work", "work", "up"]));
  if (chance(6)) here("switch", "-q", "--detach");
  if (chance(4)) file(at + "/a.txt", "mine\n");
  if (chance(4)) { file(at + "/n.txt", "n\n"); here("add", "."); }
  if (chance(12)) tryGit(at, ["merge", "--no-commit", "--no-ff", "next"]);
  if (chance(8)) file(at + "/.git/HEAD.lock", "");
  if (chance(8)) file(at + "/.git/index.lock", "");
  const paths = [g.of([".", "a.txt", "nope"])];
  const [req, command] = g.of<readonly [Fields, string]>([
    [{ op: "switch", branch: "up", update: true }, g.of([SWITCH, MERGE, SWITCH, MERGE, "update-ref"])], [{ op: "switch", branch: "up", update: true }, SWITCH],
    [{ op: "switch", branch: g.of(["up", "next", "same", "nope"]) }, SWITCH],
    [{ op: "switch", branch: g.of(["made", "up"]), create: true }, SWITCH], [{ op: "commit", message: "m" }, COMMIT], [{ op: "commit", message: "m" }, COMMIT],
    [{ op: "add", paths }, g.of(["update-index --add", "add --dry-run"])], [{ op: "restore", paths }, "restore --"], [{ op: "restore", staged: true, paths }, "reset -q"],
    [{ op: "log" }, "log"], [{ op: "branch" }, "for-each-ref"], [{ op: "status" }, "status"],
  ]);
  // A lookup whose time is out at once instead, of those that both make by the same words.
  const lookups = ["rev-parse --verify --quiet HEAD^{commit}", "rev-parse --short HEAD", "symbolic-ref -q HEAD", "symbolic-ref --quiet HEAD", "rev-parse --show-prefix", "rev-list --count",
    "worktree list --porcelain", "rev-parse --show-toplevel --show-prefix", "rev-parse --verify --quiet HEAD"];
  const lookup = chance(4) ? g.of(lookups) : null, [does, late] = lookup === null ? g.of(DOES) : ["REAL \"$@\"; exit $?", false], timeoutMs = chance(3) ? [30_000] : [];
  if (timeoutMs.length > 0) req["timeoutMs"] = timeoutMs[0]!;
  const [ours, theirs] = COPIES.map(s => { const c = `${work}/${s}/r${n}/repo`; cpSync(at, c, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true }); return c; }) as [string, string];
  for (const c of [ours, theirs]) stub(c, command, does.replaceAll("REAL", `'${GIT.path}'`));
  const at_ = outOfTimeAt(ours + "/.git/reached", a => late && holds(a, command));
  // What then ends it is Esc, at the same point, or its time.
  const stops = late && chance(2), stop = new AbortController(), left_: Left[] = [];
  const waiting: Waiting = async (ended, args, ms) => lookup !== null && holds(args, lookup) ? false : (async () => {
    const inTime = await at_(ended, args, Math.max(ms, 60_000));
    if (inTime || !stops) return inTime;
    stop.abort();
    return ended.then(() => true);
  })();
  const ops = await gitIn(ours, { exe: stub(ours, command, does.replaceAll("REAL", `'${GIT.path}'`)), waiting, sandbox: await ChildSandbox.detect(sessionPolicy(ours, tmp, home)) });
  let answer: unknown;
  try { const r = await Cancel.by(stop.signal, () => ops.run(req, () => false, null, null, l => { left_.push(l); })); answer = [r.exitCode, r.output, r.full, r.timedOut]; }
  catch (e) { answer = (e instanceof OperationException ? "refused: " : "error: ") + (e as Error).message; }
  answer = [answer, left_.map(told)];
  ask({ kind: "late", root: theirs, home, tmp, command, late, stops, lookup, req, does }, [answer, ...left(ours)], "late");
}
/** What is there afterwards. */
function left(at: string): unknown[] {
  const lock = existsSync(at + "/.git/index.lock");
  rmSync(at + "/.git/index.lock", { force: true });
  // A commit made on no branch has its time in its hash.
  return [lock, existsSync(at + "/.git/HEAD.lock"), readFileSync(at + "/.git/HEAD", "utf8").replace(/^[0-9a-f]{40}/, "a commit"),
    ...["a.txt", "z.slow"].map(f => existsSync(`${at}/${f}`) ? readFileSync(`${at}/${f}`, "utf8") : "none"),
    ...[["status", "--porcelain"], ["for-each-ref", "--format=%(refname) %(tree)"], ["log", "-1", "--format=%T %s"]].map(a => tryGit(at, a).text)];
}

const lines = (all: readonly unknown[]): string => all.map(a => JSON.stringify(a)).join("\n") + "\n";
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), lines(answers));
writeFileSync(join(out, "what"), what.join("\n") + "\n");
console.log([...counts].map(([kind, n]) => `${n} ${kind}`).join(", "));
process.exit(0);
