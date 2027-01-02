// The checks before git moves the workspace to another commit (switch, pull), and what a switch does. The agent can't change project
// configuration (.jharness/, D-041), so a commit that would is the user's to go to (spec 114); nor may anything be lost that git doesn't
// ask about: a repository nested in this one (spec 229), and what this disk takes for the same name (spec 230).
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import * as Spelling from "../security/spelling.ts";
import type { Workspace } from "../security/workspace.ts";
import { brief, killed, onBranch, type GitClosing } from "./gitclosing.ts";
import { HIDDEN, type HidesPath } from "./gitwords.ts";
import { HARDENING_MAGIC, KEEP_IGNORED } from "./gitrequest.ts";
import { answered, orElse, saidNo, unchecked, type GitRuns } from "./gitruns.ts";
import { MAX, NestedRepositories } from "./nestedrepositories.ts";
import { GitSaid, inTime, OperationException } from "./operationexception.ts";
import { MAX_AT_RISK, OtherSpellings, type Lost } from "./otherspellings.ts";
import { Interrupted } from "./cancel.ts";
import { StillRunning, type ProcessResult } from "./runner.ts";

/**
 * A merge that only moves the branch on. branch.NAME.mergeOptions gives options too, of which the last counts: a stash put back after the merge would merge
 * files, with a program that the repository names, and a squash would leave the branch where it is.
 */
export const FAST_FORWARD: readonly string[] = ["merge", "--ff-only", KEEP_IGNORED, "--no-autostash", "--no-squash", "--commit", "--no-stat",
  "--no-verify-signatures", "--no-edit"];

/** Whether two paths are one file or folder on this disk. */
export type SamePlace = (a: string, b: string) => boolean;

export const configMessage = (doing: string, changed: string, verb: string): string =>
  `${doing} would change .jharness/ (${changed}), JHarness project configuration, which the agent can't change; ask the user to ${verb}`;
export const prefixed = (r: ProcessResult, line: string): ProcessResult => ({ ...r, output: line + r.output, full: line + r.full, unlisted: [] });

/**
 * What a diff is asked for to find changes to a .jharness/, at any depth and in any spelling (`projectFile` then picks them): every name that
 * starts with a dot, or with a character outside ASCII, as one HFS+ ignores may come first.
 */
const PROJECT_CANDIDATES = [".*", "[^ -~]*", "*/.*", "*/[^ -~]*"];
/**
 * The first path of a -z list that lies in a .jharness/, at any depth and in any spelling, or null when none does; HIDDEN_FILE for a hidden
 * one. A line break ends a name too, as git's warnings come in the same output.
 */
function* projectFile(names: string, hidden: HidesPath | null): Generator<void, string | null> {
  for (const entry of names.split("\0")) for (const n of entry.split("\n")) {
    yield;
    if (Spelling.inAnyProjectFolder(n)) return hidden !== null && (yield* hidesNameIn(entry, hidden)) ? HIDDEN_FILE : n;
  }
  return null;
}
const HIDDEN_FILE = "a file " + HIDDEN;
/** The longest path there is, and the most line breaks that are looked behind for the start of a name. */
const PATH_MAX = 4096, MAX_BREAKS = 8;
/**
 * Whether the name that ends this entry is hidden; it may start behind any line break, where a warning ends. One that no disk could hold, or with more line
 * breaks than any real one, counts as hidden: each place is asked about by itself, and a commit can hold any name.
 */
function* hidesNameIn(entry: string, hidden: HidesPath): Generator<void, boolean> {
  if (Buffer.byteLength(entry) > PATH_MAX) return true;
  for (let at = 0, n = 0; ; at = entry.indexOf("\n", at) + 1, n++) {
    yield;
    if (n > MAX_BREAKS || hidden(entry.slice(at))) return true;
    if (!entry.includes("\n", at)) return false;
  }
}
/**
 * The first changed file under a .jharness/, relative to the workspace, a rename as both its names; null when there is none, HIDDEN_FILE for a hidden one. An
 * answer too long to have been kept whole is refused rather than half checked.
 */
export async function changedProjectFile(g: GitRuns, between: readonly string[], hidden: HidesPath | null): Promise<string | null> {
  // Patterns, so without --literal-pathspecs; they are fixed, and nothing of the request is among the paths.
  // Filters are off, and git doesn't look into the folders of other repositories, whose own configuration names programs too.
  const r = answered(await g.readsFiles([...HARDENING_MAGIC, ...await g.filtersOff(g.checkTime), "diff", "--name-only", "-z", "--relative", "--no-renames",
    "--no-ext-diff", "--no-textconv",
    ...between.length === 0 ? ["--ignore-submodules=dirty"] : [], ...between,
    "--",
    ...PROJECT_CANDIDATES]));
  const f = await inSlices(projectFile(r.full, hidden));
  if (f === null && r.fullTruncated) throw new OperationException("too many changed files to check that .jharness/ stays as it is; ask the user to do it");
  return f;
}

/** Lists the names that `rev` has and the index doesn't, or has as something else, from the repository's top. */
const addedBy = (rev: string): string[] =>
  ["diff", "--cached", "-R", "--name-only", "-z", "--diff-filter=AT", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", rev, "--"];

/** Spec 136: a branch, its upstream and the commits between them; `from` and `to` are full hashes. */
export interface FastForward {
  readonly branch: string;
  readonly from: string;
  readonly to: string;
  readonly moves: boolean;
  /** Such as origin/main. */
  readonly upstream: string;
  /** Such as "2 commits". */
  readonly counted: string;
}
/** Where the branch of an update is, now that git has it at this commit; undefined when git couldn't say. */
function standing({ branch, from, to, upstream }: FastForward, now: string | null | undefined): string {
  const was = brief(from);
  if (now === undefined) return `Where ${branch} is couldn't be read; it was at ${was}.`;
  if (now === from) return `${branch} was left at ${was}.`;
  return `${branch} is now ${now === null ? "gone" : "at " + brief(now)}${now === to ? ` (${upstream})` : ""}; it was at ${was}.`;
}
/** As git says it. */
const SWITCHED = "Switched to branch", NEW = "Switched to a new branch";
const commits = (n: number): string => `${n} commit${n === 1 ? "" : "s"}`;

export class GitSwitch {
  readonly #g: GitRuns;
  readonly #workspace: Workspace;
  readonly #hidden: HidesPath | null;
  readonly #samePlace: SamePlace;
  /** @param hidden keeps hidden files' names out of messages; null for none */
  constructor(g: GitRuns, workspace: Workspace, hidden: HidesPath | null, samePlace: SamePlace) {
    this.#g = g;
    this.#workspace = workspace;
    this.#hidden = hidden;
    this.#samePlace = samePlace;
  }

  // ---- Checks ----

  async refuseConfigChange(rev: string, doing: string, verb: string): Promise<void> {
    const no = await this.#refusal(rev, doing, verb);
    if (no !== null) throw new OperationException(no);
  }
  /**
   * Why the agent can't move the workspace to `rev`: it changes project configuration, or puts something in the place of a repository nested in
   * this one or of what that holds, or of what this disk takes for the same name. Null when it may; a check that gets no answer throws.
   */
  async #refusal(rev: string, doing: string, verb: string): Promise<string | null> {
    const changed = await changedProjectFile(this.#g, ["--ignore-submodules=none", await this.#headOrEmpty(), rev], this.#hidden);
    if (changed !== null) return configMessage(doing, changed, verb);
    const nested = await this.#replacedRepository(rev);
    if (nested !== null) {
      const place = this.#hidesFromTop(nested, await this.#g.topFolder()) ? "a folder " + HIDDEN : nested + "/";
      return `${doing} would put files in the place of ${place}, a repository of its own, or of what it holds, which git may delete and /undo can't bring back; ask the user to ${verb}`;
    }
    const lost = await this.#lostToAnotherSpelling(rev);
    if (lost === null) return null;
    const top = await this.#g.topFolder(), named = this.#shownFromTop(lost.entry, top);
    return `${doing} would put ${this.#shownFromTop(lost.by, top)} in the place of ${this.#shownFromTop(lost.place, top)}, which is the same name on this disk, and ${
      lost.project ? `delete ${named}, JHarness project configuration, which the agent can't change` : "lose the uncommitted changes in " + named}; ask the user to ${verb}`;
  }
  /** A path from the repository's top as a message may name it. */
  #shownFromTop(path: string, top: string): string { return this.#hidesFromTop(path, top) ? HIDDEN_FILE : path; }
  #hidesFromTop(path: string, top: string): boolean {
    if (this.#hidden === null) return false;
    let p: string;
    try { p = P.resolve(RealPath.orAbsolute(top), path); }
    catch { p = P.resolve(top, path); }
    return this.#hidden(P.startsWith(p, this.#workspace.root) ? this.#workspace.relative(p) : p);
  }
  /** The current commit, or without one the empty tree, whose name depends on the repository's hash: everything compared with it is new. */
  async #headOrEmpty(): Promise<string> {
    return await this.#g.commitOf("HEAD") ?? P.strip(answered(await this.#g.asked("hash-object", "-t", "tree", "/dev/null")).full);
  }

  /**
   * A repository nested in this one whose place, or a place in it, `rev` has a file or link for; null when there is none. Without a recorded one
   * that has files, what `rev` adds isn't asked for.
   */
  async #replacedRepository(rev: string): Promise<string | null> {
    const nested = new NestedRepositories();
    // ":/" is the whole repository, as a switch changes all of it when the workspace is a folder of it.
    await this.#g.eachName(b => nested.entry(b), "ls-files", "-s", "-z", "--full-name", "--", ":/");
    if (nested.tooMany) throw new OperationException(`the repository records too many others (over ${MAX}) to check that none is replaced; ask the user to do it`);
    if (nested.isEmpty) return null;
    await inSlices(nested.keepThoseWithFiles(await this.#g.topFolder()));
    if (nested.isEmpty) return null;
    await this.#g.eachName(b => nested.added(b), ...addedBy(rev));
    return nested.replaced;
  }
  /**
   * What git would lose on a disk that takes two spellings for one name, because `rev` adds the other: a .jharness or uncommitted changes. git
   * compares what it replaces with the index by its own rules, and goes on where a folder's files are only known there under the other name.
   */
  async #lostToAnotherSpelling(rev: string): Promise<Lost | null> {
    const g = this.#g, names = new OtherSpellings();
    await g.eachName(b => names.added(b), ...addedBy(rev));
    if (names.isEmpty) return null;
    await g.eachName(b => names.entry(b), "ls-files", "-v", "-z", "--full-name", "--", ":/");
    if (!names.meets) return null;
    await g.eachChanged(b => names.changed(b), "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv",
      "--ignore-submodules=all", await this.#headOrEmpty(), "--");
    if (names.tooMany)
      throw new OperationException(`too many files (over ${MAX_AT_RISK}) would meet another spelling of their name to check that none is lost; ask the user to do it`);
    if (names.nothingAtRisk) return null;
    await g.eachName(b => names.replacing(b), ...addedBy(rev));
    return inSlices(names.lost(await g.topFolder(), this.#samePlace));
  }

  // ---- Fast-forward ----

  /**
   * Spec 136: what switch with update would move, from local refs only (no fetch): null when there is no local branch (git then makes it from the
   * remote branch, as a plain switch does). Refuses a branch with no remote upstream, an upstream not fetched, and a branch that isn't an ancestor
   * of its upstream.
   */
  async fastForward(branch: string): Promise<FastForward | null> {
    const g = this.#g, local = "refs/heads/" + branch, from = await g.commitOf(local);
    if (from === null) return null;
    const ref = P.strip(answered(await g.asked("for-each-ref", "--format=%(upstream)", local)).full);
    if (ref === "" || ref.includes("\n"))
      throw new OperationException(branch + " has no upstream branch, so \"update\" has nothing to fast-forward to; switch without update, or push it with setUpstream first");
    if (!ref.startsWith("refs/remotes/"))
      throw new OperationException(`${branch}'s upstream is ${ref}, not a remote branch; "update" fast-forwards to remote branches only`);
    const upstream = ref.slice("refs/remotes/".length), to = await g.commitOf(ref);
    if (to === null) throw new OperationException(`${branch}'s upstream ${upstream} isn't here yet; fetch it first (api.git({op: "fetch"}))`);
    if (from === to) return { branch, from, to, upstream, moves: false, counted: commits(0) };
    const ahead = await this.#count(`${to}..${from}`);
    if (ahead !== 0)
      throw new OperationException(`${branch} has ${commits(ahead)} that ${upstream} doesn't have; "update" only fast-forwards, so it moved nothing.`
        + " Switch without update, then merge or pull, or ask the user");
    return { branch, from, to, upstream, moves: true, counted: commits(await this.#count(`${from}..${to}`)) };
  }
  async #count(range: string): Promise<number> {
    const r = inTime(await this.#g.asked("rev-list", "--count", range), "counting commits"), n = P.strip(r.full);
    if (r.exitCode === 0 && /^[0-9]{1,9}$/.test(n)) return Number(n);
    throw new GitSaid(`git rev-list failed (exit ${r.exitCode}): `, r.exitCode, r.output, r.truncated);
  }

  // ---- Switching ----

  /** The remotes that have a branch of this name here. */
  async #remotesWith(branch: string): Promise<string[]> {
    const found: string[] = [];
    for (const line of answered(await this.#g.asked("remote")).full.split("\n")) {
      const remote = P.strip(line);
      if (remote !== "" && await this.#g.commitOf(`refs/remotes/${remote}/${branch}`) !== null) found.push(remote);
    }
    return found;
  }
  /** The one to make the local branch from when several remotes have it: checkout.defaultRemote, as for git. */
  async #defaultRemote(branch: string, remotes: readonly string[]): Promise<string> {
    const r = await this.#g.asked("config", "--get", "checkout.defaultRemote"), remote = saidNo(r) ? "" : P.strip(answered(r).full);
    if (!remotes.includes(remote))
      throw new OperationException(`'${branch}' matched multiple (${remotes.length}) remote tracking branches (${remotes.join(", ")})`
        + " and checkout.defaultRemote names none of them; ask the user which one to make it from");
    return remote;
  }

  /**
   * Spec 136: a plain switch is refused when the commit it would check out changes .jharness/. When the branch is only behind an upstream whose
   * .jharness/ matches HEAD's, the error says so and suggests update. Without a local branch it is made from the remote one that was checked: git
   * never searches for one itself, as its search follows the remotes' own settings and could find another.
   */
  async plain(branch: string, timeoutMs: number, closing: GitClosing): Promise<ProcessResult> {
    const g = this.#g;
    let target = await g.commitOf("refs/heads/" + branch), from: string | null = null;
    if (target === null) {
      const remotes = await this.#remotesWith(branch);
      if (remotes.length > 0) {
        from = `refs/remotes/${remotes.length === 1 ? remotes[0]! : await this.#defaultRemote(branch, remotes)}/${branch}`;
        target = await g.commitOf(from);
        if (target === null) throw unchecked(from + " is gone");
      }
    }
    const no = target === null ? null : await this.#refusal(target, "switching to " + branch, "switch");
    if (no !== null) throw new OperationException(no + await this.#updateHint(branch));
    closing.switchesTo(branch);
    return this.#go(from === null ? ["--no-guess", branch] : ["-c", branch, "--track", from], branch, target, from !== null ? NEW : SWITCHED, timeoutMs, closing);
  }
  /** Makes a branch at the current commit and switches to it. */
  create(branch: string, timeoutMs: number, closing: GitClosing): Promise<ProcessResult> {
    closing.makesBranch(branch);
    return this.#go(["-c", branch], branch, null, NEW, timeoutMs, closing);
  }
  /** Makes the first commit of a branch that has none: this one, which is checked. */
  first(branch: string, to: string, timeoutMs: number, closing: GitClosing): Promise<ProcessResult> {
    return this.#go(["--no-track", "-c", branch, to], branch, to, "Already on", timeoutMs, closing);
  }
  /**
   * git switch, which ends by listing the changed files. With a repository nested in this one that would run its programs, so git then says nothing and the
   * list is made here, without looking into it.
   */
  async #go(args: readonly string[], branch: string, target: string | null, done: string, timeoutMs: number, closing: GitClosing): Promise<ProcessResult> {
    const g = this.#g, command = ["switch", KEEP_IGNORED];
    if ((await g.nested(target)).length === 0) return g.changeFiles([...command, ...args], timeoutMs, closing);
    const r = await g.changeFiles([...command, "--quiet", ...args], timeoutMs, closing);
    if (r.exitCode !== 0) return r;
    // The switch is made, whether or not the list is.
    const changed = await orElse(() => g.local(["diff", "--name-status", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty",
      "HEAD", "--"], g.checkTime), null);
    return prefixed(r, `${changed?.exitCode === 0 ? changed.output : ""}${done} '${branch}'\n`);
  }
  async #updateHint(branch: string): Promise<string> {
    try {
      const ff = await this.fastForward(branch);
      if (ff?.moves && await this.#refusal(ff.to, "", "") === null)
        return `. ${branch} is ${ff.counted} behind ${ff.upstream}, whose .jharness/ matches the current one: switch with update: true to fast-forward it and switch`;
    } catch (e) { if (!(e instanceof OperationException)) throw e; } // no upstream, or diverged: no hint
    return "";
  }

  /**
   * Spec 136: switch with update. Every check runs before anything changes: the fast-forward, the .jharness/ check against the final commit, and
   * other worktrees. The branch ref then moves with the old value checked (never forced); if git then refuses the switch (local changes), it moves
   * back. Not when HEAD turns out to be on it, or can't be read: a branch that moves under HEAD shows the upstream's change as one the user staged.
   *
   * @param ff what `fastForward` has just said, which the user agreed to
   */
  async update(branch: string, ff: FastForward | null, timeoutMs: number, closing: GitClosing): Promise<ProcessResult> {
    const g = this.#g;
    if (!ff?.moves) return this.plain(branch, timeoutMs, closing);
    const { from, to, upstream } = ff, local = "refs/heads/" + branch;
    await this.refuseConfigChange(to, `switching to ${branch} at ${upstream}`, "switch");
    const moved = `Fast-forwarded ${branch} from ${brief(from)} to ${brief(to)} (${ff.counted}, ${upstream}).\n`;
    if (local === await g.headRef()) {
      closing.movesTo(to);
      const m = await g.changeFiles([...FAST_FORWARD, to], timeoutMs, closing);
      if (m.exitCode === 0) return prefixed(m, moved);
      if (m.timedOut || closing.inDoubt(m)) closing.add(standing(ff, await g.branch(branch)));
      return m;
    }
    if (answered(await g.asked("worktree", "list", "--porcelain")).full.split("\n").includes("branch " + local))
      throw new OperationException(branch + " is checked out in another worktree; \"update\" won't move it there. Ask the user");
    closing.standsAs(async now => standing(ff, await now.branch(branch)));
    const u = await g.movesRef("-m", "jharness: switch --update to " + upstream, local, to, from);
    // It may have moved the branch all the same.
    if (u.timedOut || killed(u))
      throw new OperationException(`git ${u.timedOut ? "ran out of time" : "was stopped"} while moving ${branch}, so there was no switch. `
        + await this.#goesBack(ff, closing));
    if (u.exitCode !== 0)
      throw new GitSaid(branch + " changed while it was being fast-forwarded; nothing was switched (", u.exitCode, u.output, u.truncated, ")");
    closing.switchesTo(branch, true);
    let s: ProcessResult;
    try { s = await this.#go(["--no-guess", branch], branch, to, SWITCHED, timeoutMs, closing); }
    catch (e) {
      // No more git may run then.
      if (e instanceof Interrupted) throw e;
      // What HEAD says now may change yet, so the branch stays.
      const stands = e instanceof StillRunning ? `${branch} was moved to ${brief(to)} for the switch; it was at ${brief(from)}.` : await this.#goesBack(ff, closing);
      // git didn't start: a lookup without an answer, no process to be had, too many arguments. Its words, when it said some, are still to be checked.
      throw e instanceof GitSaid ? e.followedBy(`. ${stands}`) : new OperationException(`${(e as Error).message}. ${stands}`, { cause: e });
    }
    if (s.exitCode === 0) return prefixed(s, moved);
    const stands = await this.#goesBack(ff, closing), head = await closing.head();
    // Another failure may come once files are changed, such as with HEAD locked.
    const refused = !s.timedOut && !closing.inDoubt(s) && head !== null && !onBranch(head, branch);
    closing.add(refused ? stands.slice(0, -1) + "; nothing was switched." : stands);
    return s;
  }
  /** Moves the branch an update moved back to where it was, once git has ended, and only when HEAD is known to be elsewhere; then says where the branch is. */
  async #goesBack(ff: FastForward, closing: GitClosing): Promise<string> {
    const { branch, from, to } = ff, head = await closing.head();
    if (head !== null && !onBranch(head, branch)) {
      try { await this.#g.movesRef("-m", "jharness: switch --update failed", "refs/heads/" + branch, from, to); }
      catch (e) {
        if (e instanceof Interrupted) throw e;
        if (e instanceof StillRunning) return `Whether ${branch} went back to ${brief(from)} isn't known.`;
        // Where the branch is now says it.
      }
    }
    return standing(ff, await this.#g.branch(branch));
  }
}
