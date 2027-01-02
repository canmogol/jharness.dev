// Spec 232: the lines that end the output of a git call that ran out of time, or of a write that failed: what the call did and left. gitoperations.ts and
// gitswitch.ts note here what the call is about to do; what became of it is then read from the repository, never told from how git ended. The lines hold
// counts, branches, commits, the clone's folder and the lock's path only, so they name no file that is hidden from the agent.
import * as F from "../events/files.ts";
import { SOMEWHERE_HIDDEN } from "./gitwords.ts";
import { clean, count } from "./gitworkfiles.ts";
import { killed } from "./operationexception.ts";
import type { ProcessResult } from "./runner.ts";

/** Where HEAD is. */
export interface Head {
  /** The full name of the current branch, or null when HEAD is a commit of its own. */
  readonly ref: string | null;
  /** The current commit, or null when there is none yet. */
  readonly commit: string | null;
}
/**
 * How far a clone has got: all its commits and files are there; its commits are, but git writes the index once every file is, and there is none; a repository
 * whose HEAD has no commit, as git didn't get that far or the remote has none; no repository yet; or it couldn't be told.
 */
export type Clone = "complete" | "no files" | "no commit" | "unfinished" | "unknown";
/** What tells whose commit one is. */
export interface Made { readonly parents: readonly string[]; readonly message: string }
/** How the repository is read once git has ended. Nothing here fails for an answer that didn't come. */
export interface Repository {
  /** Null when git gives no answer. */
  head(): Promise<Head | null>;
  /** Where git's lock on the index is, when one is there. */
  lock(): Promise<string | null>;
  /** A commit's parents and its message; null when git gives no answer. */
  commit(hash: string): Promise<Made | null>;
  /** The commit a branch points at, null when there is no such branch; undefined when git gives no answer. */
  branch(name: string): Promise<string | null | undefined>;
  /** What there is of a clone in this folder, which exists. */
  clone(folder: string): Promise<Clone>;
}
/** What a call left behind that its result doesn't reach the agent with, or that /undo can't bring back (spec 234). */
export interface Left {
  readonly op: string;
  /** Whether the user stopped the call. */
  readonly stopped: boolean;
  /** For a stopped call, whether its git hasn't ended all the same. */
  readonly running?: true;
  /** Whether it may have changed files on disk that /undo has no copy of. */
  readonly files: boolean;
  /** For a stopped call, what there is to say of it, in words for the user; may be empty. */
  readonly user: string;
  /** The same for the agent. */
  readonly agent: string;
  /** What the user is told once the turn is over, when that is more: nothing else names the files then that a restore changed. */
  readonly later?: string;
}
/** What there is to say of a call that ended by itself, when that was after its turn. */
export function endedLate(op: string): Pick<Left, "user" | "agent"> {
  const said = (reader: Reader): string => `it wasn't stopped in time, and may have done all of it: ${look(reader, op === "commit" ? "log" : "status", "go on")}`;
  return { user: said("user"), agent: said("agent") };
}
/** What there is to say of a call that was stopped while its git goes on: nothing of the repository, which may change yet. */
export function goesOn(op: string, files: boolean): Left {
  const said = (reader: Reader): string =>
    `was told to stop but hasn't ended, and may still change ${files ? "files" : "the repository"}: ${look(reader, op === "commit" ? "log" : "status", "go on")}`;
  return { op, stopped: true, running: true, files, user: said("user"), agent: said("agent") };
}
/** How a git ended, with nothing of its text replaced or added. */
export type Ended = Pick<ProcessResult, "exitCode" | "full" | "timedOut">;

/** Who reads the lines: the agent has api.git, the user git itself. */
type Reader = "agent" | "user";
const look = (reader: Reader, at: string, before: string): string =>
  `look at ${reader === "user" ? "git " + at : `api.git({op: "${at}"})`} before you ${before}.`;
const lookAtStatus = (reader: Reader): string => look(reader, "status", "go on");
const ONLY_FETCHED = "Nothing was merged; the fetch may have updated the remote's branches.";
const CHANGING = ["switch", "pull", "restore", "add", "commit", "push", "clone"];
/** git's first line when a switch or merge had nothing to do. */
const THERE_ALREADY = /^Already (?:on '|up to date\.)/;
export const brief = (hash: string): string => hash.slice(0, 12);
const HEADS = "refs/heads/";
const words = (message: string): string => message.replace(/\s+/g, " ").trim();
export const onBranch = (h: Head | null, branch: string): boolean => h !== null && h.ref === HEADS + branch;
const shown = ({ ref, commit }: Head): string =>
  ref === null ? "at " + brief(commit!) : "on " + clean(ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref, 300);

export { killed };

/**
 * How git's output begins when it refuses a switch or merge before it changes any file. Its messages are in English here (LC_ALL). Only its first line counts,
 * after the hints and the line on what a merge is about to do: git prints file names as they are, so what follows may be part of one. A first line of another
 * kind, a warning too, may hold one itself.
 */
const REFUSED = new RegExp("^(?:" + [
  // Files that would be lost, or are in conflict.
  "error: Your local changes to the following files would be overwritten by ",
  "error: The following untracked working tree files would be (?:overwritten|removed) by ",
  "error: Updating the following directories would lose untracked files in them:",
  "error: Refusing to remove the current working directory:",
  "error: you need to resolve your current index first",
  "error: Merging is not possible because you have unmerged files",
  // A merge, rebase or another command that isn't finished.
  "fatal: cannot switch branch (?:while|in the middle of) ",
  "fatal: You have not concluded your ",
  // No such branch, or one that can't be had.
  "fatal: Not possible to fast-forward, aborting",
  "fatal: refusing to merge unrelated histories",
  "fatal: invalid reference: ",
  "fatal: a branch is expected, got ",
  "fatal: '[^']*' is already (?:used by worktree|checked out) at ",
  // git locks the index first of all.
  "(?:error|fatal): Unable to create '[^']*/index\\.lock': ",
].join("|") + ")");
const MERGING = /^Updating [0-9a-f]+\.\.[0-9a-f]+$/;
/** git's first line that is neither a hint nor what a merge is about to do; empty when there is none. */
function firstLine(text: string): string {
  for (let at = 0; at < text.length;) {
    const end = text.indexOf("\n", at), line = text.slice(at, end < 0 ? text.length : end);
    if (!line.startsWith("hint:") && !MERGING.test(line)) return line;
    if (end < 0) break;
    at = end + 1;
  }
  return "";
}

const lockLine = (lock: string, reader: Reader, hidden: boolean): string =>
  `${reader === "agent" && hidden ? "A lock of git's in " + SOMEWHERE_HIDDEN : clean(lock, 4096)} is there: another git is running, or one that was stopped left it. Git can't`
  + ` change files or commit until it is gone. JHarness doesn't delete it; ${reader === "user" ? "you" : "the user"} may, once no git runs.`;

const CLONED: Readonly<Record<Clone, string>> = {
  complete: "is there and complete, so the clone was made.",
  // api.git works on the workspace's own repository only.
  "no files": "is there with its commits, but not all its files are checked out: ask the user to run git reset --hard in it.",
  "no commit": "is there without a commit, so it is unfinished, or the remote is empty: ask the user to look, and to delete it before you clone again.",
  unfinished: "is there and unfinished: ask the user to delete it before you clone again.",
  unknown: "is there; it may be complete or unfinished: ask the user to look before you clone again.",
};
const CLONED_FOR_USER: Readonly<Record<Clone, string>> = {
  complete: CLONED.complete,
  "no files": "is there with its commits, but not all its files are checked out: git reset --hard in it does that.",
  "no commit": "is there without a commit, so it is unfinished, or the remote is empty.",
  unfinished: "is there and unfinished: delete it before it is cloned again.",
  unknown: "is there; it may be complete or unfinished.",
};

export class GitClosing {
  readonly #op: string;
  readonly #hides: (path: string) => boolean;
  #repository: Repository;
  #ms: number;
  #writes = false;
  /** Whether git was started on the step noted last, which changes something. */
  #begun = false;
  /** Whether a pull's fetch was started, which moves the remote's branches as they come. */
  #fetching = false;
  #stands: ((now: Repository) => Promise<string>) | null = null;
  /** Whether a step under way changes the repository before the one noted last begins. */
  #prepares = false;
  /** For a restore whose files were saved: how many differ from their copies, or -1; of how many; how many had none. */
  #restored = { changed: -1, saved: 0, unsaved: 0 };
  /** Whether its turn was undone before what it left could be looked at. */
  #undone = false;
  /** Where HEAD goes: to this branch, or with its branch to this commit. */
  #branch: string | null = null;
  #commit: string | null = null;
  #first = false;
  #fromElsewhere = false;
  #makes = false;
  /** Before a commit; undefined for another op. */
  #before: Head | null | undefined;
  #message = "";
  #ours: Promise<boolean> | null = null;
  #done: string | null = null;
  #count = 0;
  #folder: { readonly path: string; readonly shown: string } | null = null;
  /** Spec 271: whether the clone came to its place, or why it couldn't; and how far it had got, once that was asked. */
  #placed: boolean | string = false;
  #got: Clone | null = null;
  readonly #notes: string[] = [];
  #after: Promise<Head | null> | null = null;

  /** @param hides whether a path names a file hidden from the agent */
  constructor(op: string, ms: number, repository: Repository, hides: (path: string) => boolean) {
    this.#hides = hides;
    this.#op = op;
    this.#ms = ms;
    this.#repository = repository;
  }

  // ---- What the call is about to do ----

  /**
   * A step that moves HEAD to this branch, once all files are changed.
   *
   * @param elsewhere whether HEAD is known to be elsewhere now
   */
  switchesTo(branch: string, elsewhere = false): void { 
    [this.#writes, this.#begun, this.#prepares, this.#branch, this.#fromElsewhere] = [true, false, false, branch, elsewhere];
  }
  /** A step that makes this branch at the current commit and moves HEAD to it; it changes no file. */
  makesBranch(branch: string): void { this.switchesTo(branch); this.#makes = true; }
  /**
   * A step that moves HEAD, and its branch, to this commit, once all files are changed.
   *
   * @param first whether the branch has no commit yet: it is on HEAD already, and all the same everything is to be done
   */
  movesTo(commit: string, first = false): void { [this.#writes, this.#begun, this.#commit, this.#first] = [true, false, commit, first]; }
  /** A commit on top of this, with this message. */
  commitsOn(head: Head | null, message: string): void { [this.#writes, this.#before, this.#message] = [true, head, message]; }
  /** Steps that each stage, unstage or restore some files: `word` is "staged", "unstaged" or "restored". */
  changesFiles(word: string): void { [this.#writes, this.#done] = [true, word]; }
  /** A command that takes git's lock on the index, though it changes nothing yet, such as an add's dry run. */
  locksIndex(): void { this.#writes = true; }
  /** git has started on the step noted last. */
  begins(): void { this.#begun = true; }
  get begun(): boolean { return this.#begun; }
  /** A pull has gone to the remote, before it merges anything. */
  fetches(): void { this.#fetching = true; }
  /** What to say of a call that is stopped from here on, where a lesser step changes the repository, whether or not its next step has begun. */
  standsAs(what: (now: Repository) => Promise<string>): void { [this.#stands, this.#prepares] = [what, true]; }
  /** What a restore left: of `saved` files so many changed, -1 when that isn't known, and `unsaved` more were never saved. */
  restored(changed: number | "undone", saved: number, unsaved: number): void {
    this.#undone = changed === "undone";
    this.#restored = { changed: changed === "undone" ? -1 : changed, saved, unsaved };
  }
  /** The time of the step that comes now, when it isn't the call's own. */
  gets(ms: number): void { this.#ms = ms; }
  /** The longest time a step of this call got so far. */
  get ms(): number { return this.#ms; }
  /** So many more files are done for certain. */
  did(files: number): void { this.#count += files; }
  /** A clone for this folder, which isn't there yet. Until `placed` or `notPlaced` nothing of it is. */
  clones(path: string, as: string): void { this.#folder = { path, shown: clean(as, 300) }; }
  /** The clone is in its place. @param got how far git had got with it, or null when nobody asked */
  placed(got: Clone | null): void { [this.#placed, this.#got] = [true, got]; }
  /** The clone was made, couldn't be put in its place for this reason, and is gone. */
  notPlaced(why: string): void { this.#placed = why; }
  /** The new folder of a clone, or null. */
  get folder(): string | null { return this.#folder?.path ?? null; }
  /** A sentence to add, about what the call knows. */
  add(sentence: string): void { this.#notes.push(sentence); }

  // ---- What became of it ----

  /**
   * What a call left that the user stopped.
   *
   * @param now reads the repository
   * @param gone whether git has ended
   */
  async stopped(now: Repository, gone: boolean): Promise<Left> {
    if (!gone && this.#op === "clone" && this.#begun) {
      const said = "was told to stop but hasn't ended; nothing of it comes into the workspace.";
      return { op: this.#op, stopped: true, running: true, files: false, user: said, agent: said };
    }
    if (!gone && (this.#begun || this.#prepares)) return goesOn(this.#op, this.#op === "restore" ? this.#done === "restored" : this.#begun && this.#changesFiles);
    this.#repository = now;
    // What was asked before may have been stopped too.
    this.#after = this.#ours = null;
    const stands = await this.#stands?.(now) ?? "", begun = this.#begun, lock = begun && this.#writes ? await now.lock() : null;
    const left = async (reader: Reader, whole = true): Promise<string> => [begun ? await this.#state(reader, whole) : this.#fetching ? ONLY_FETCHED : "", stands,
      lock === null ? "" : lockLine(lock, reader, this.#hides(lock))].filter(s => s !== "").join(" ") || (whole && !begun && CHANGING.includes(this.#op) ? "Nothing was changed." : "");
    const user = await left("user", false), later = await left("user");
    return { op: this.#op, stopped: true, files: begun && this.#changesFiles, user, agent: await left("agent"), ...later !== user && { later } };
  }
  /** What a call that ended by itself, with this result of git's or none, may have done to files that /undo has no copy of. */
  ended(r: Ended | null): Left {
    const none = r !== null && this.#op !== "restore"
      && (r.exitCode === 0 ? !this.#first && THERE_ALREADY.test(firstLine(r.full)) : !r.timedOut && !killed(r) && !this.inDoubt(r));
    return { op: this.#op, stopped: false, files: this.#begun && this.#changesFiles && !none, user: "", agent: "" };
  }
  /** Whether the step changes files that /undo has no copy of. */
  get #changesFiles(): boolean {
    switch (this.#op) {
      case "switch": return !this.#makes;
      case "pull": return this.#writes;
      case "clone": return this.#placed === true;
      case "restore": return this.#done === "restored" && (this.#restored.changed < 0 || this.#restored.unsaved > 0);
      default: return false;
    }
  }

  /** Where HEAD is now that git has ended, or null when git can't say; read once, so that all that is done and said of it agrees. */
  head(): Promise<Head | null> { return this.#after ??= this.#repository.head(); }
  /** Whether HEAD is at a commit that this call made. Someone else may commit meanwhile, so it has to be on top of the one before, and to have the message. */
  committed(): Promise<boolean> { return this.#ours ??= this.#committed(); }
  async #committed(): Promise<boolean> {
    if (!this.#before) return false;
    const now = (await this.head())?.commit ?? null, before = this.#before.commit;
    if (now === null || now === before) return false;
    const made = await this.#repository.commit(now);
    // A merge that is committed has more parents. git tidies the blank lines and ends of lines of a message.
    return made !== null && (made.parents[0] ?? null) === before && words(made.message) === words(this.#message);
  }
  /**
   * Whether a switch or merge failed in a way that may have changed files. A switch ends with 1 only when it refuses, before it changes any; a merge does so
   * for a file it couldn't replace too, and only what it says tells the two apart.
   */
  inDoubt(r: Ended): boolean {
    if (r.timedOut || r.exitCode === 0 || this.#branch === null && this.#commit === null) return false;
    if (killed(r)) return true;
    if (this.#makes || this.#branch !== null && r.exitCode === 1) return false;
    return !REFUSED.test(firstLine(r.full));
  }

  /** The lines for this result, each with its line break; empty when there is nothing to say. */
  async lines(r: Ended): Promise<string> {
    const said: string[] = [];
    if (r.timedOut) said.push(`Time ran out (${this.#ms} ms), so git was stopped.`, await this.#state("agent"));
    // It failed on its way, or was ended from outside, perhaps when its work was done.
    else if (this.#writes && killed(r) || this.inDoubt(r) || r.exitCode !== 0 && this.#fromElsewhere && onBranch(await this.head(), this.#branch!))
      said.push(await this.#state("agent"));
    else if (typeof this.#placed === "string") said.push(await this.#state("agent"));
    const line = [...said, ...this.#notes].filter(s => s !== "").join(" "), lock = this.#writes && r.exitCode !== 0 ? await this.#repository.lock() : null;
    return (line === "" ? "" : line + "\n") + (lock === null ? "" : lockLine(lock, "agent", this.#hides(lock)) + "\n");
  }
  /** @param whole also of files that count as the turn's changes, which are named and which /undo reverts */
  async #state(reader: Reader, whole = true): Promise<string> {
    switch (this.#op) {
      case "switch": return this.#writes ? this.#moved("the switch was made", reader) : "";
      case "pull": return this.#writes ? this.#moved("the pull is done", reader) : ONLY_FETCHED;
      case "commit": {
        if (this.#before === undefined) return "";
        if (await this.committed()) return `The commit was made: ${brief((await this.head())!.commit!)}.`;
        const now = await this.head();
        if (this.#before !== null && now !== null) return now.commit === this.#before.commit ? "No commit was made."
          : (now.commit === null ? "HEAD moved to a branch without a commit meanwhile, so whether this call's was made isn't known:"
            : `HEAD moved to ${brief(now.commit)} meanwhile, and that commit isn't known to be this call's:`)
              + " " + look(reader, "log", "commit again");
        return "Whether the commit was made couldn't be read: " + look(reader, "log", "commit again");
      }
      case "add": case "restore": {
        if (this.#done === null) return "";
        if (this.#undone) return `/undo took back its turn meanwhile, so what it restored since isn't known: ${lookAtStatus(reader)}`;
        const { changed, saved, unsaved } = this.#restored, n = Math.max(this.#count, changed);
        if (changed < 0 || unsaved > 0)
          return `${count(n, "file")} ${n === 1 ? "was" : "were"} ${this.#done} for certain, and more may be: ${lookAtStatus(reader)}`;
        if (!whole) return "";
        return changed === 0 ? "No file was restored."
          : `${changed} of ${count(saved, "file")} ${changed === 1 ? "was" : "were"} restored, perhaps not all in full: ${lookAtStatus(reader)}`;
      }
      case "push": return "The remote may have taken the push: fetch before you push again.";
      case "clone": {
        const { path, shown } = this.#folder!;
        if (typeof this.#placed === "string")
          return `The clone was made, but couldn't be put in its place: ${this.#placed}. So it was removed, and another one downloads everything again.`;
        if (!F.isThere(path)) return shown + " isn't there: nothing was cloned.";
        if (!this.#placed) return shown + " is there, but not from this clone: nothing was cloned.";
        return `${shown} ${(reader === "user" ? CLONED_FOR_USER : CLONED)[this.#got ?? await this.#repository.clone(path)]}`;
      }
      default: return "";
    }
  }
  /** git moves HEAD last, so when it is where it should be, all is done. */
  async #moved(so: string, reader: Reader): Promise<string> {
    const h = await this.head();
    if (h === null) return "Where HEAD is couldn't be read, and files may be half changed: " + lookAtStatus(reader);
    const there = this.#branch !== null ? onBranch(h, this.#branch) : h.commit === this.#commit;
    return `HEAD is ${shown(h)}${there ? `, so ${so}.` : ", and files may be half changed: " + lookAtStatus(reader)}`;
  }
}
