// How git operations run git: always the hardening prefix, the call's environment and time, and the repository's filter drivers off.
import { Bell, SYSTEM } from "../events/clock.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import type { Workspace } from "../security/workspace.ts";
import { Cancel, Interrupted } from "./cancel.ts";
import type { Executable } from "./executables.ts";
import { filterOverrides, LIST, settings, VALUES, type Setting } from "./gitconfig.ts";
import { type Clone, type GitClosing, type Head, type Made } from "./gitclosing.ts";
import { asksWorktree, checkGitFolder, isStillOne, placeOf, SharedIndex, type GitFolders } from "./gitfolder.ts";
import { HASH } from "./gitoutputfilter.ts";
import { RAW } from "./gitworkfiles.ts";
import { namesHidden, type Git, type HidesPath } from "./gitwords.ts";
import { HARDENING, HARDENING_MAGIC } from "./gitrequest.ts";
import { Tokens } from "./nestedrepositories.ts";
import { GitSaid, inTime, OperationException, OutOfTime, SETTINGS } from "./operationexception.ts";
import { utf8 } from "./otherspellings.ts";
import { DENIED_FILES, grants, type Grants } from "./policy.ts";
import type { Env, ProcessResult, ProcessRunner, RunOptions, Separate } from "./runner.ts";

/**
 * Spec 177 (D-213): git sees the deny-listed workspace files that every other child has hidden. It runs no repository program (the prefix),
 * and hiding a tracked .env.example would show it as changed and commit it empty.
 */
export const LOCAL = grants({ reads: DENIED_FILES });
/**
 * No protocol may be used, whatever protocol.NAME.allow in the repository says: an object that is missing on purpose would else make a mere status fetch it,
 * with a program that the repository names. A git before 2.44 doesn't know GIT_NO_LAZY_FETCH, and the protocols stop it there.
 */
export const ENV: Env = { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" };

const UNCHECKED = "JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: ";
/** @param why in JHarness's own words; git's go through GitSaid */
export const unchecked = (why: string): OperationException => new OperationException(UNCHECKED + why);
const late = (): OutOfTime => new OutOfTime(UNCHECKED + "git ran out of time");
/** The result of a check, which counts only when git finished it: anything else refuses the call. */
export function answered<T extends ProcessResult | Separate>(r: T): T {
  if (r.timedOut) throw late();
  if (r.exitCode !== 0) throw "stderr" in r ? new GitSaid(UNCHECKED, r.exitCode, r.stderr) : new GitSaid(UNCHECKED, r.exitCode, r.output, r.truncated);
  return r;
}
const MOVED = "git's own folder isn't the one that was checked any more, so git didn't start; the user looks at .git";
const changed = (what: string): string => `the repository's ${what} changed while JHarness looked at it, so git didn't start; run it again`;
const CAME = "another repository came into this one while JHarness looked at it, so git didn't start; run it again";
const noRepository = (r: ProcessResult): boolean => !r.timedOut && r.exitCode === 128 && r.output.includes("not a git repository");
/** Whether git answered a --quiet question with no: exit code 1 without a word. */
export const saidNo = (r: ProcessResult): boolean => !r.timedOut && r.exitCode === 1 && P.isBlank(r.output);

/** For a run that does the call's work: it shows by itself, and not among the lookups. */
export const WORK: { readonly lookup: undefined } = { lookup: undefined };

/** What `ask` gives, or `none` when git can't answer or start. A cancelled call ends all the same, as no more git may run then. */
export async function orElse<T>(ask: () => Promise<T>, none: T): Promise<T> {
  try { return await ask(); }
  catch (e) { if (e instanceof Interrupted) throw e; return none; }
}

/** Ends a check that takes longer than its time. */
function* within(work: Generator<void, void>, deadline: number): Generator<void, void> {
  while (!work.next().done) {
    if (performance.now() > deadline) throw late();
    yield;
  }
}

/** The commits of other repositories that the index records, by their paths' bytes; the path is null for one that isn't UTF-8. */
type Links = Map<string, string | null>;
const LINK_MODE = "160000", LINK = Buffer.from(LINK_MODE + " ");
const taken = (links: Links, name: Uint8Array): void => { links.set(Buffer.from(name).toString("latin1"), utf8(name)); };

/** One call's runs of git: lookups of JHarness's own, but for those that do the call's work or print what it returns. */
export class GitRuns {
  /** With GIT_WORK_TREE when the workspace is the repository's root, so that its core.worktree can't lead elsewhere (AC-03). */
  readonly env: Env;
  /** The most of a listing, in bytes, that waits to be worked through; tests give less. */
  static maxWaiting = 128 << 20;
  readonly #runner: ProcessRunner;
  readonly #git: Executable;
  readonly #cwd: string;
  readonly #lookup: string;
  /**
   * The time each of JHarness's own checks may take. Not the call's timeoutMs: the agent chooses that one, and a check it could cut short would
   * say nothing.
   */
  readonly checkTime: number;
  /** What a run gets that isn't told otherwise. */
  readonly given: Grants;
  /** What `checkFolder` found, for the rest of this call. */
  #checked: { readonly folders: GitFolders; readonly paths: readonly string[]; readonly place: string } | null = null;
  /** The repository's settings files as they were before the last look at its filter drivers, and its index before the last look at that. */
  #settings: string | null = null;
  /** Where a repository inside this one is recorded and wasn't there at the last look: each .git, which would bring filter drivers of its own. */
  #absent: readonly string[] = [];
  #index: string | null = null;
  #digest: string | null = null;
  readonly #shared = new SharedIndex();

  /**
   * @param workspace where git runs: for a clone the folder that it is made in
   * @param op the call's operation, for its lookups' events
   * @param given what each run gets, when it isn't told otherwise
   */
  constructor(runner: ProcessRunner, git: Executable, workspace: Pick<Workspace, "root">, op: string, checkTime: number, given: Grants = LOCAL) {
    this.#runner = runner;
    this.#git = git;
    this.#cwd = workspace.root;
    this.#lookup = "git " + op;
    this.given = given;
    this.checkTime = checkTime;
    this.env = F.isThere(P.resolve(workspace.root, ".git")) ? { ...ENV, GIT_WORK_TREE: workspace.root } : ENV;
  }

  /** Runs git as a lookup, unless `o` is WORK. */
  run(argv: readonly string[], timeoutMs: number, o: RunOptions = {}): Promise<ProcessResult> {
    return this.#runner.run(this.#git, argv, this.#cwd, timeoutMs, { ...this.#own, ...o });
  }
  /** What every run gets. One that is stopped removes its locks first, or later git commands fail (spec 232). */
  get #own(): RunOptions { return { env: this.env, grants: this.given, askFirst: true, lookup: this.#lookup }; }
  /** Runs a read-only git query; the result is checked by the caller. */
  query(timeoutMs: number, ...args: readonly string[]): Promise<ProcessResult> { return this.run([...HARDENING, ...args], timeoutMs); }
  /** Where the repository keeps its things, as real paths; null where there is no repository. */
  async folders(): Promise<GitFolders | null> {
    const f = await this.#found();
    return "dir" in f ? f : null;
  }
  /** The same, or git's answer that there is no repository. */
  async #found(): Promise<GitFolders | ProcessResult> {
    const r = await this.asked("rev-parse", "--git-dir", "--git-common-dir");
    if (noRepository(r)) return r;
    const lines = answered(r).full.split("\n");
    if (lines.length !== 3) throw unchecked("it can't tell the repository's folder");
    const [dir, common] = lines.slice(0, 2).map(l => RealPath.of(P.resolve(this.#cwd, l)));
    return { dir: dir!, common: common! };
  }
  /**
   * Refuses the call when git's own folder would lead its writes elsewhere (gitfolder.ts). The message names no file that `hidden` hides. The local writes
   * after it start only while that folder is in its place. A second check in a call also refuses when it isn't the folder of the first.
   *
   * @returns null, or git's answer when there is no repository: a write has to end with that, as one that is there a moment later was never checked
   */
  async checkFolder(hidden: HidesPath | null): Promise<ProcessResult | null> {
    const git = P.resolve(this.#cwd, ".git"), before = placeOf(git), f = await this.#found();
    if (!("dir" in f)) return f;
    const paths = [git, f.dir, f.common], place = placeOf(...paths);
    if (placeOf(git) !== before || this.#checked !== null && this.#checked.place !== place) throw new OperationException(MOVED);
    let worktree: string | null = null;
    // When .git becomes such a one only now, the check refuses for want of this.
    if (asksWorktree(f, this.#cwd)) {
      const own = inTime(await this.asked("config", "--local", "--get", "core.worktree"), SETTINGS);
      if (own.exitCode === 0) worktree = P.strip(own.full);
    }
    await inSlices(within(checkGitFolder(f, this.#cwd, worktree, hidden === null ? undefined : p => namesHidden(p, this.#cwd, hidden)), performance.now() + this.checkTime), Cancel.current());
    this.#checked = { folders: f, paths, place };
    this.#samePlace();
    return null;
  }
  /** What was checked is where git goes. */
  #samePlace(): void {
    const c = this.#checked;
    if (c !== null && (placeOf(...c.paths) !== c.place || !isStillOne(c.folders))) throw new OperationException(MOVED);
  }
  /**
   * For a run that writes or may start a filter, right before it starts: what was checked is where git goes, and the filters are those that were turned off.
   * Files that the settings include aren't compared.
   */
  #stillThere(): void {
    this.#samePlace();
    if (this.#settings !== null && this.#settings !== this.#settingsNow()) throw new OperationException(changed("settings"));
    if (this.#absent.some(F.isThere)) throw new OperationException(CAME);
  }
  #settingsNow(): string | null {
    const f = this.#checked?.folders;
    return f ? placeOf(P.resolve(f.common, "config"), P.resolve(f.dir, "config.worktree")) : null;
  }
  #indexNow(): string | null {
    const f = this.#checked?.folders;
    return f ? `${placeOf(P.resolve(f.dir, "index"))}\n${this.#shared.sums(f.dir)}` : null;
  }
  /** Which repository was checked; empty without one, or without a check. */
  get where(): string { const f = this.#checked?.folders; return f ? `${f.dir}\n${f.common}` : ""; }
  /**
   * The repository's top folder where that is sure without asking: JHarness gave git the working tree, so it is that one in every run, whatever the settings
   * say, and the workspace has no prefix in it. Null where git has to be asked, as it is where nobody checked that there is a repository.
   */
  get top(): string | null { return this.#checked ? this.env["GIT_WORK_TREE"] ?? null : null; }
  /**
   * What an operation gets that writes in git's folder alone, such as a fetch or a commit: the workspace is read-only then, but for that folder. So a link that
   * comes after the check still leads to nothing of the user's outside it. A folder outside the workspace wasn't writable before either. After a check
   * it is the folder that was checked, not one that has come since.
   */
  async gitOnly(): Promise<Grants> {
    const f = this.#checked === null ? await this.folders() : this.#checked.folders, { workspace } = this.#runner.sandbox.policy;
    return { ...LOCAL, noWorkspace: true, writable: f === null ? [] : [...new Set([f.common, f.dir])].filter(d => P.startsWith(d, workspace)) };
  }
  /** A query for a check. */
  asked(...args: readonly string[]): Promise<ProcessResult> { return this.query(this.checkTime, ...args); }
  /** What a look right before the start said, without the runner's words around it. */
  async #looking<T>(run: Promise<T>): Promise<T> {
    try { return await run; }
    catch (e) { throw (e as Error).cause instanceof OperationException ? (e as Error).cause : e; }
  }
  /** Runs git for a check that reads files in the working tree, for which it may start a filter: none that `argv` doesn't turn off. */
  readsFiles(argv: readonly string[]): Promise<ProcessResult> {
    return this.#looking(this.run(argv, this.checkTime, { beforeStart: () => this.#stillThere() }));
  }
  /**
   * Runs a git that goes to a remote and writes in the repository's folder, after the same last look as a local write has: a newer git may start a program that
   * other settings name. What changes once it has started doesn't matter: it has read them, and what it starts itself runs no hooks.
   */
  reaches(argv: readonly string[], timeoutMs: number, o: RunOptions): Promise<ProcessResult> {
    return this.#looking(this.run(argv, timeoutMs, { ...WORK, ...o, beforeStart: () => this.#stillThere() }));
  }
  /** Runs git update-ref, which changes the repository but starts no filter, so other settings don't stop it: it may have to move a branch back. */
  movesRef(...args: readonly string[]): Promise<ProcessResult> {
    return this.run([...HARDENING, "update-ref", ...args], this.checkTime, { ...WORK, beforeStart: () => this.#samePlace() });
  }
  /** The names of all settings git has here, the user's and the repository's. */
  settings(timeoutMs: number): Promise<Setting[]> { return this.#listed(LIST, timeoutMs); }
  /** The settings of remotes and branches that a network operation goes by, with their values. */
  values(timeoutMs: number): Promise<Setting[]> { return this.#listed(VALUES, timeoutMs); }
  async #listed(query: readonly string[], timeoutMs: number): Promise<Setting[]> {
    const r = await this.#runner.runSeparate(this.#git, [...HARDENING, ...query], this.#cwd, timeoutMs, this.#own);
    return query === VALUES && !r.timedOut && r.exitCode === 1 && r.stdout.length === 0 ? [] : settings(r);
  }
  /** What turns the repository's own filter drivers off. */
  async filtersOff(timeoutMs: number): Promise<string[]> {
    this.#settings = this.#settingsNow();
    return filterOverrides(await this.settings(timeoutMs));
  }
  /**
   * A local git write with the repository's filter drivers turned off.
   *
   * @param lookup the time to find them, when it isn't the write's own
   * @param closing hears when the write begins
   * @param sameIndex whether it takes what `index` read first, or doesn't start
   */
  async local(
    args: readonly string[], timeoutMs: number, given: Grants = LOCAL, lookup = timeoutMs, closing?: GitClosing, sameIndex = false,
  ): Promise<ProcessResult> {
    const filters = await this.filtersOff(lookup);
    for (let again = 0; ;) {
      const other = (): boolean => sameIndex && this.#index !== this.#indexNow();
      // Somebody's git status writes the file again with the same entries, so they are read again, and count: twice, and no more.
      if (other() && (++again > 2 || await this.#otherIndex())) throw new OperationException(changed("index"));
      let late = false;
      const beforeStart = (): void => {
        this.#stillThere();
        late = other();
        if (late) throw new OperationException(changed("index"));
      };
      try {
        return await this.#looking(this.run([...HARDENING, ...filters, ...args], timeoutMs,
          { ...WORK, grants: given, beforeStart, ...closing && { onStart: () => closing.begins() } }));
      } catch (e) { if (!late) throw e; }
    }
  }
  /**
   * The time a step gets that changes files in the working tree: a switch, a merge or a restore. Cut short it leaves them half changed, so a call that asks for
   * less than the default gets the default here (D-264).
   */
  stepTime(timeoutMs: number): number { return Math.max(timeoutMs, this.checkTime); }
  /** Runs such a step. The lookup before it has the call's own time: nothing is changed yet. */
  changeFiles(args: readonly string[], timeoutMs: number, closing: GitClosing): Promise<ProcessResult> {
    const step = this.stepTime(timeoutMs);
    closing.gets(step);
    return this.local(args, step, LOCAL, timeoutMs, closing);
  }

  /**
   * Runs that read standard output apart and share this time, for the call `op`.
   *
   * @param filters what turns the filter drivers off
   * @param guarded for runs that may start a filter: none does once `stillThere` says no
   */
  apart(op: string, timeoutMs: number, filters: readonly string[], guarded = false): Git {
    const deadline = performance.now() + timeoutMs, same = guarded ? { beforeStart: () => this.#stillThere() } : {};
    return {
      deadline,
      top: this.top,
      run: async (literal, args, work = false) => {
        const left = deadline - performance.now();
        if (left <= 0) throw new OperationException(`git ${op} ran out of time (${timeoutMs} ms)`);
        return this.#looking(this.#runner.runSeparate(this.#git, [...literal ? HARDENING : HARDENING_MAGIC, ...filters, ...args], this.#cwd, left,
          { ...this.#own, ...work && WORK, ...same }));
      },
    };
  }
  /**
   * Gives `each` every name of a git listing for a check, of any length; one not read to its end refuses the call. Names come from whoever made the commit, so
   * they are worked through in slices while git goes on writing, within the check's time.
   */
  eachName(each: (name: Buffer) => Generator<void, void> | void, ...args: readonly string[]): Promise<void> { return this.#eachName(each, args); }
  /** The same for a listing that reads files in the working tree, for which git may start a filter. */
  async eachChanged(each: (name: Buffer) => Generator<void, void> | void, ...args: readonly string[]): Promise<void> {
    return this.#eachName(each, [...await this.filtersOff(this.checkTime), ...args], { beforeStart: () => this.#stillThere() });
  }
  async #eachName(each: (name: Buffer) => Generator<void, void> | void, args: readonly string[], o: RunOptions = {}): Promise<void> {
    const names = new Tokens(each), deadline = performance.now() + this.checkTime, queue: Buffer[] = [], bell = new Bell();
    let waiting = 0, ended = false, wrong: Error | null = null;
    const work = async (): Promise<void> => {
      for (;;) {
        const piece = queue.shift();
        if (piece === undefined) {
          if (ended) return;
          await bell.wait(SYSTEM, this.checkTime);
          continue;
        }
        waiting -= piece.length;
        await inSlices(within(names.accept(piece), deadline), Cancel.current());
      }
    };
    const working = work().catch(e => { wrong = e as Error; queue.length = 0; });
    let r: Separate;
    try {
      r = await this.#looking(this.#runner.runSeparate(this.#git, [...HARDENING_MAGIC, ...args], this.#cwd, this.checkTime, { ...this.#own, ...o }, b => {
        if (wrong !== null) return;
        waiting += b.length;
        if (waiting > GitRuns.maxWaiting) { wrong = unchecked("git lists too many names"); queue.length = 0; return; }
        queue.push(b);
        bell.ring();
      }));
    } finally {
      ended = true;
      bell.ring();
      await working;
    }
    if (wrong !== null) throw wrong as Error;
    answered(r);
    if (r.stdoutCut || !names.whole) throw unchecked("git's list of names ended too early");
  }

  /**
   * The repositories inside this one that git may look into: recorded in the index or in `rev`, and with a .git on the disk. To say whether one changed, git
   * runs git status in it, with that repository's own filters, which nothing given here turns off; so what would look is not run, or told to leave these out.
   * Paths from the repository's top, null for one that isn't UTF-8. Only where there is a repository.
   */
  async nested(rev: string | null): Promise<(string | null)[]> {
    const found = (await this.index()).links;
    // ":MODE MODE HASH HASH STATUS", then the path: the two come by turns. The commit's mode is the second, but for an entry that isn't merged.
    let head: string | null = null;
    const odd = (): OperationException => unchecked("git's list of changes can't be read");
    if (rev !== null) await this.eachName(b => {
      if (head === null) {
        head = b.toString("latin1");
        if (!RAW.test(head)) throw odd();
        return;
      }
      if (head.slice(1).split(" ", 2).includes(LINK_MODE)) taken(found, b);
      head = null;
    }, "diff-index", "--cached", "-R", "--raw", "-z", "--no-renames", "--ignore-submodules=none", rev, "--", ":/");
    if (head !== null) throw odd();
    return this.here(found);
  }
  /** Those of the links with a .git on the disk. */
  async here(found: Links): Promise<(string | null)[]> {
    const absent: string[] = [], top = found.size === 0 ? "" : await this.topFolder();
    const here = [...found.values()].filter(n => {
      const git = n === null ? null : P.resolve(top, n + "/.git");
      if (git === null || F.isThere(git)) return true;
      absent.push(git);
      return false;
    });
    this.#absent = absent;
    return here;
  }

  /** All that the index holds, which is what a commit would take: one text for it, and the commits of other repositories. */
  async index(): Promise<{ readonly digest: string; readonly links: Links }> {
    this.#index = this.#indexNow();
    const h = new Bun.CryptoHasher("sha256"), links: Links = new Map();
    await this.eachName(b => {
      h.update(b).update("\0");
      if (b.subarray(0, LINK.length).equals(LINK)) taken(links, b.subarray(b.indexOf(9) + 1));
    }, "ls-files", "-s", "-z", "--full-name", "--", ":/");
    const digest = h.digest("hex");
    this.#digest ??= digest;
    return { digest, links };
  }
  /** Reads the index again: whether it holds something else than at first. */
  async #otherIndex(): Promise<boolean> { return (await this.index()).digest !== this.#digest; }
  /** The commit a full ref name points at, or null when git says there is no such ref; any other answer throws. */
  async commitOf(ref: string): Promise<string | null> {
    const r = await this.asked("rev-parse", "--verify", "--quiet", ref + "^{commit}");
    if (saidNo(r)) return null;
    const h = P.strip(answered(r).full);
    if (!HASH.test(h)) throw new GitSaid(UNCHECKED, 0, h);
    return h;
  }
  /** The full name of the current branch, or null when git says that HEAD is a commit of its own. */
  async headRef(): Promise<string | null> {
    const r = await this.asked("symbolic-ref", "--quiet", "HEAD");
    return saidNo(r) ? null : P.strip(answered(r).full);
  }

  // ---- What a call left (gitclosing.ts) ----

  /** Where HEAD is; null when git can't say. */
  async headNow(): Promise<Head | null> { return orElse(async () => ({ ref: await this.headRef(), commit: await this.commitOf("HEAD") }), null); }
  /** What tells whose commit one is; null when git can't say. */
  async made(hash: string): Promise<Made | null> {
    return orElse(async () => {
      const [parents = "", message] = answered(await this.asked("log", "-1", "--format=%P%x00%B", hash, "--")).full.split("\0");
      return message === undefined ? null : { parents: parents.split(" ").filter(Boolean), message };
    }, null);
  }
  /** The commit a branch points at, null when there is no such branch; undefined when git can't say. */
  branch(name: string): Promise<string | null | undefined> { return orElse(() => this.commitOf("refs/heads/" + name), undefined); }
  /** Where git's lock on the index is, when one is there. git says where: a linked worktree has its index elsewhere. */
  async lock(): Promise<string | null> {
    return orElse(async () => {
      const r = await this.asked("rev-parse", "--git-path", "index.lock"), at = P.strip(r.full);
      return r.exitCode === 0 && at !== "" && F.isThere(P.resolve(this.#cwd, at)) ? at : null;
    }, null);
  }
  /**
   * How far a clone in this folder has got. Only commits and the index are compared, never files, so none of the clone's filters is asked for, and the prefix
   * turns its other programs off as everywhere.
   */
  async cloneIn(folder: string): Promise<Clone> {
    if (![folder, P.resolve(folder, ".git")].every(F.isRealDirectory)) return "unfinished";
    // The folder is named, so that git never takes the workspace's repository around it instead.
    const asked = (...args: string[]): Promise<ProcessResult> =>
      this.#runner.run(this.#git, [...HARDENING, "--git-dir=.git", "--work-tree=.", ...args], folder, this.checkTime, { ...this.#own, env: ENV });
    return orElse<Clone>(async () => {
      const head = await asked("rev-parse", "--verify", "--quiet", "HEAD^{commit}");
      if (head.exitCode !== 0) return saidNo(head) ? "no commit" : "unknown";
      const index = await asked("diff-index", "--cached", "--quiet", "--no-ext-diff", "--ignore-submodules=all", "HEAD", "--");
      return index.exitCode === 0 ? "complete" : saidNo(index) ? "no files" : "unknown";
    }, "unknown");
  }

  /** Sets, or with null takes out, a setting of the repository in this folder, which only this git's run can write. */
  async sets(folder: string, key: string, value: string | null): Promise<void> {
    const set = value === null ? ["--unset-all", key] : ["--replace-all", key, value];
    const r = await this.#runner.run(this.#git, [...HARDENING, "--git-dir=.git", "config", "--local", ...set], folder, this.checkTime,
      { ...this.#own, env: ENV });
    // 5: there was none to take out.
    if (r.exitCode !== 0 && !(value === null && r.exitCode === 5)) throw new OperationException(`git couldn't set ${key} in it`);
  }

  /** The object a full ref name has, a tag's own when it is one, or null when there is no such ref. */
  async objectOf(ref: string): Promise<string | null> {
    const r = await this.asked("rev-parse", "--verify", "--quiet", ref);
    if (saidNo(r)) return null;
    const h = P.strip(answered(r).full);
    return HASH.test(h) ? h : null;
  }
  /** Refuses a remote's branch that is a symbolic ref out of refs/remotes/REMOTE/: git would follow it and move a branch of the user's. */
  async refuseLinkedBranches(remote: string): Promise<void> {
    const own = `refs/remotes/${remote}/`, r = await this.asked("for-each-ref", "--format=%(if)%(symref)%(then)%(refname) %(symref)%(end)", own);
    if (answered(r).fullTruncated) throw unchecked(`there are too many branches in ${own}`);
    for (const line of r.full.split("\n")) {
      const [name = "", to = ""] = line.split(" ");
      if (name.startsWith(own) && !to.startsWith(own))
        throw new OperationException(`${name} is a symbolic ref to ${to}, which a fetch or push would move; the user removes it with git symbolic-ref --delete ${name}`);
    }
  }
  async topFolder(): Promise<string> {
    if (this.top !== null) return this.top;
    const r = answered(await this.apart("rev-parse", this.checkTime, []).run(true, ["rev-parse", "--show-toplevel"]));
    const top = utf8(r.stdout);
    if (r.stdoutCut || top === null || !top.startsWith("/") || !top.endsWith("\n") || top.includes("\0"))
      throw unchecked("it can't tell the repository's folder");
    return P.of(top.slice(0, -1));
  }
}
