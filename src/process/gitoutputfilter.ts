// Spec 216 (D-250): api.git status, diff and show leave out what the file policy hides from file calls: deny-listed files (not those
// in a build folder, D-251), JHarness's own folder (D-248) and the home's credential files. git reads its own objects, not the
// files, so the paths come from git and each is checked with the file policy's `hidden`. Every git run here reads standard output
// apart from git's own messages; listings are parsed as bytes, token by token, and anything that can't be parsed or matched whole
// refuses the call. Patch, file and commit text is never edited: the result is git's own standard output, or the call is refused.
//
// - status runs once with -z; the entries are checked and the porcelain v1 lines written again from their bytes. A rename or copy
//   with one hidden side keeps only the other, as an add or a delete.
// - diff and show first list the paths they touch (--name-only -z --no-renames, every parent of a merge with
//   --diff-merges=separate), then the same selection with each hidden one left out by an :(top,literal,exclude) pathspec is listed
//   again: if that still names a hidden path (a name git stores in other bytes; on macOS a decomposed one), nothing is printed. A
//   diff of the working tree or the index is listed once more after its output.
// - Revs are resolved to full hashes once, so a branch or HEAD that moves meanwhile changes nothing between runs.
// - A rev names commits only, except show REV:PATH, whose path is checked first; a folder's listing there is written here from
//   ls-tree, without the hidden entries. A blob or tree by its hash is refused: its path is unknown.
import { lstatSync } from "node:fs";
import { utf8 as bytes } from "../events/json.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import { MAX_LOOKS, NameChecks } from "./namechecks.ts";
import { cutOff, inTime, OperationException } from "./operationexception.ts";
import { utf8 } from "./otherspellings.ts";
import { FULL_OUTPUT_CHARS, type ProcessResult, type Separate } from "./runner.ts";

/** The most hidden paths one call leaves out; more would make the argument list too long. */
export const MAX_EXCLUDED = 1000;
const MAX_EXCLUDED_CHARS = 262_144;

/** The file policy's `hidden`: whether it hides a workspace-relative path, or an absolute one outside the workspace. */
export type HidesPath = (path: string) => boolean;
/** Runs git with these arguments after the executable. */
export interface Git {
  /** @param literal keeps --literal-pathspecs */
  run(literal: boolean, args: readonly string[]): Promise<Separate>;
  /** When the time these runs share ends, as performance.now(). */
  readonly deadline: number;
}

/** What stands for a file, and for a line of git's, that the agent may not see. */
export const HIDDEN = "hidden from the agent";
export const HIDDEN_LINE = "(a line about a file hidden from the agent)";
/** Any character but those that end a line in Java's patterns. */
const ANY = "[^\\n\\r\\x85\\u2028\\u2029]";
const LINE_END = /[\n\r\x85\u2028\u2029]/;
export const HASH = /^[0-9a-f]{40,64}$/;

/** Spec 227: lists the files the next commit changes. */
export const STAGED = ["diff", "--cached", "--name-only", "-z", "--no-renames", "--no-ext-diff"];
/** Spec 227: lists the files the last commit changed; for a merge, what it brings to the branch. */
export const COMMITTED =
  ["diff-tree", "--root", "-r", "--diff-merges=first-parent", "-z", "--name-only", "--no-commit-id", "--no-renames", "--no-ext-diff", "HEAD"];

/** No answer in time isn't an answer that git knows no such object. */
const LOOKING = "looking up \"rev\"";
const answer = (exitCode: number, text: string, timedOut: boolean): ProcessResult =>
  ({ exitCode, output: text, truncated: false, full: text, fullTruncated: false, timedOut, durationMs: 0, unlisted: [] });

export class GitOutputFilter {
  readonly #git: Git;
  readonly #hidden: HidesPath;
  readonly #root: string;
  readonly #outputChars: number;
  #top = "";
  #prefix = "";
  #outside = false;

  readonly #given: readonly string[];
  /**
   * @param root the workspace's real root
   * @param given what the call itself named, such as its rev: a message may keep that
   */
  constructor(git: Git, hidden: HidesPath, root: string, outputChars: number, given: readonly string[] = []) {
    this.#given = given;
    this.#git = git;
    this.#hidden = hidden;
    this.#root = root;
    this.#outputChars = outputChars;
  }

  // ---- Results ----

  /** A result whose output is this text: the last `outputChars` characters for the model, as a run gives. */
  #result(r: Separate, text: string, cut: boolean): ProcessResult {
    const longer = text.length > this.#outputChars;
    return {
      exitCode: r.exitCode, output: longer ? text.slice(text.length - this.#outputChars) : text, truncated: longer || cut, full: text, fullTruncated: cut,
      timedOut: r.timedOut, durationMs: r.durationMs, unlisted: [],
    };
  }
  /**
   * The output of a run that printed what the model gets: git's standard output as it is. One that failed or timed out is refused,
   * with git's message unless that names a hidden path.
   */
  async #printed(what: string, run: Promise<Separate>): Promise<ProcessResult> {
    const r = await run;
    if (r.exitCode !== 0 || r.timedOut) throw await this.#failed(what, r);
    return this.#result(r, r.stdout.toString(), r.stdoutCut);
  }
  async #failed(what: string, r: Separate): Promise<OperationException> {
    const checks = new NameChecks(p => this.hides(p), this.#git.deadline, MAX_LOOKS), err = P.strip(r.stderr);
    return inSlices(this.#why(what, r, err, checks, await this.#names(err, checks, null)));
  }
  #names(text: string, checks: NameChecks, target: string | null): Promise<Names> {
    return namesIn(this.#git, text, p => checks.hides(p), thereIn(this.#top || this.#root, this.#root), target);
  }
  *#why(what: string, r: Separate, err: string, checks: NameChecks, known: Names): Generator<void, OperationException> {
    // Whole or not at all: one line that names a hidden file, or can't be checked, keeps the message out.
    let names = checks.missed || cutOff(r, r.stderr) || (yield* withoutBrokenNames(err, p => checks.hides(p), known, this.#given)) !== err;
    for (const line of err.split("\n")) {
      if (names) break;
      names = !checks.fits(line) || (yield* mentions(withoutGiven(line, this.#given), p => checks.hides(p))) || checks.missed;
    }
    return new OperationException(what + (r.timedOut ? " ran out of time" : ` failed (exit ${r.exitCode})`) + (err === "" || names ? "" : ": " + err));
  }

  // ---- The repository and paths ----

  /**
   * Finds the repository's top folder and the workspace's place in it: null when found, else git's answer, returned in place of the
   * command's (which is never run unchecked).
   */
  async #repository(): Promise<ProcessResult | null> {
    const r = await this.#git.run(true, ["rev-parse", "--show-toplevel", "--show-prefix"]);
    if (r.exitCode !== 0 || r.stdoutCut || r.timedOut) {
      this.#outside = r.exitCode === 128 && !r.timedOut;
      // Without a repository the names in git's message can only be the workspace's.
      if (this.#outside) [this.#top, this.#prefix] = [this.#root, ""];
      const checks = new NameChecks(p => this.hides(p), this.#git.deadline, this.#outside ? MAX_LOOKS : 0);
      const cut = r.stderr.length >= FULL_OUTPUT_CHARS || cutOff(r, r.stderr);
      const said = P.strip(await inSlices(checks.lines(P.strip(cut ? asOneLine(r.stderr) : r.stderr), false, cut,
        l => this.#line(l, checks)))), found = r.timedOut ? "git was still looking for the repository" : "git found no repository";
      return answer(r.exitCode === 0 ? 128 : r.exitCode, (said || found) + "\n", r.timedOut);
    }
    const [top = "", prefix] = r.stdout.toString().split("\n", 2);
    try {
      if (prefix === undefined || top === "") throw new P.InvalidPath();
      this.#top = P.absolute(top);
    } catch { return answer(128, "git rev-parse gave no repository folder\n", false); }
    this.#prefix = prefix;
    return null;
  }

  *#line(l: string, checks: NameChecks): Generator<void, string> {
    return !checks.fits(l) || (yield* mentions(withoutGiven(l, this.#given), p => checks.hides(p))) ? HIDDEN_LINE : l;
  }
  /** Whether a path git names (relative to the repository's top, '/'-separated) is hidden by the file policy. */
  hides(fromTop: string): boolean {
    const rel = P.withoutSlashes(fromTop);
    if (rel === "") return false;
    let abs: string;
    try { abs = P.normalize(P.resolve(this.#top, rel)); }
    catch { return true; }
    // Outside the workspace (the repository holds it): as an absolute path, and by its path in the repository, so a deny-list path
    // glob still counts.
    return hides(abs, this.#root, this.#hidden) || !P.startsWith(abs, this.#root) && !P.startsWith(this.#root, abs) && this.#hidden(rel);
  }

  // ---- status ----

  /** @param args the status arguments GitOperations built, starting with `status` */
  async status(args: readonly string[]): Promise<ProcessResult> {
    const no = await this.#repository();
    if (no) return no;
    const r = await this.#git.run(true, [args[0]!, "-z", ...args.slice(1)]), cut = r.stdoutCut || r.timedOut;
    if (r.exitCode !== 0 && !r.timedOut) throw await this.#failed("git status", r);
    // A status cut short (its size or its time) loses only its last, partial entry.
    return this.#result(r, await inSlices(this.#entries(tokens(r.stdout, cut, "git status"))), cut);
  }
  *#entries(all: readonly Buffer[]): Generator<void, string> {
    let out = "";
    for (let i = 0; i < all.length; i++) {
      yield;
      const e = all[i]!, head = e.toString("latin1", 0, 3);
      if (i === 0 && head === "## ") { out += e.toString() + "\n"; continue; }
      if (e.length < 4 || !/^[ MTADRCU?!]{2} $/.test(head)) throw new OperationException("git status printed an entry that can't be read, so nothing is shown");
      // The name is checked as the file calls see it: a byte that isn't UTF-8 as U+FFFD.
      const x = head[0]!, y = head[1]!, path = e.subarray(3), shown = !this.hides(path.toString());
      if (!moved(x) && !moved(y)) {
        if (shown) out += `${x}${y} ${quote(path)}\n`;
        continue;
      }
      const from = all[++i];
      if (from === undefined) break;
      const fromShown = !this.hides(from.toString());
      if (shown && fromShown) out += `${x}${y} ${quote(from)} -> ${quote(path)}\n`;
      else if (shown) out += `${moved(x) ? "A" : x}${moved(y) ? "A" : y} ${quote(path)}\n`;
      // Only the source is shown: deleted where it was renamed, unchanged where it was copied.
      else if (fromShown && (x === "R" || y === "R")) out += `${x === "R" ? "D" : " "}${y === "R" ? "D" : " "} ${quote(from)}\n`;
    }
    return out;
  }

  // ---- commit, switch, pull ----

  /** How many files a listing names, and how many of them are hidden; null when git can't list them all. */
  async count(listing: readonly string[]): Promise<{ readonly all: number; readonly hidden: number } | null> {
    if (await this.#repository()) return null;
    const r = await this.#git.run(true, listing);
    if (r.exitCode !== 0 || r.timedOut || r.stdoutCut) return null;
    const all = new Set(tokens(r.stdout, false, "git commit").map(t => t.toString()));
    const checks = new NameChecks(p => this.hides(p), this.#git.deadline, Infinity);
    const hidden = await inSlices(function* (): Generator<void, number> {
      let n = 0;
      for (const f of all) {
        yield;
        if (checks.hides(f)) n++;
      }
      return n;
    }());
    return checks.missed ? null : { all: all.size, hidden };
  }

  /**
   * The output of a commit, switch or pull without the lines that name a hidden path. Lines in the forms git prints about changed files
   * go without a word (` create mode 100644 src/.env`, `M\t.env`, a stat line ` .env | 2 +-`, ` rename src/{a => .env} (100%)`); another
   * line that mentions one is replaced, except those that hold a commit's subject or a branch (`[main 1a2b3c] ...`). These ops print no
   * file text. A line that can't be checked, within NameChecks' bounds or because git can't say where the workspace is, isn't shown.
   *
   * @param target the branch that a switch goes to, whose files git may name too
   * @param made the new folder of a clone, from which its names count
   */
  async withoutHiddenNames(r: ProcessResult, target: string | null = null, made: string | null = null): Promise<ProcessResult> {
    let found = made !== null;
    if (made !== null) this.#top = made;
    else {
      try { found = await this.#repository() === null; }
      catch (e) { if (!(e instanceof OperationException)) throw e; } // out of time
    }
    // No repository: git's message, whose names can only be the workspace's.
    if (this.#outside) found = true;
    const checks = new NameChecks(p => this.hides(p) || made !== null && this.#hidden(p), this.#git.deadline, found ? MAX_LOOKS : 0), all = r.full;
    const cut = cutOff(r, all), text = (s: string): string => cut ? asOneLine(s) : s;
    const same = !r.truncated && r.output === all, at = all.length - r.output.length;
    const whole = !r.truncated || !r.fullTruncated && at > 0 && all.endsWith(r.output) && all[at - 1] === "\n";
    const there = await this.#names(all, checks, target), part = same ? null : await inSlices(withoutNames(text(r.output), !whole, cut, checks, this.#given, there));
    const full = await inSlices(withoutNames(text(all), false, r.fullTruncated || cut, checks, this.#given, there)), shown = part ?? full;
    // What stands for a line can be longer than the line.
    const from = Math.max(0, shown.length - Math.max(this.#outputChars, r.output.length)), lastLine = shown.lastIndexOf("\n", shown.length - 2) + 1;
    const output = from === 0 ? shown : shown.slice(Math.min(shown.indexOf("\n", from - 1) + 1 || lastLine, lastLine));
    return full === all && output === r.output ? r : { ...r, output, truncated: r.truncated || from > 0, full };
  }

  /** Whether a line of commit, switch or pull output names a hidden path, in the forms git prints them. */
  namesHiddenFile(line: string): boolean { return namesHiddenFile(line, p => this.hides(p)); }

  // ---- diff ----

  /**
   * The rev's commits are resolved to hashes once, so every run reads the same ones.
   *
   * @param args the diff arguments GitOperations built, starting with `diff`
   * @param rev the request's rev or null
   */
  async diff(args: readonly string[], rev: string | null): Promise<ProcessResult> {
    const a = rev === null ? args : withRev(args, rev, await this.commits(rev)), no = await this.#repository();
    if (no) return no;
    const hide = await this.#hiddenOf(await this.#git.run(true, listing(a)), "git diff"), run = hide.size === 0 ? a : excluding(a, hide, false);
    // Before anything is printed: the selection with its exclusions must name nothing hidden (git may store a name in other bytes than
    // the exclusion's).
    if (hide.size > 0) await this.#verify(false, listing(run), "git diff");
    const out = await this.#printed("git diff", this.#git.run(hide.size === 0, run));
    // The working tree or the index may have changed while git ran: listed once more, it must name nothing hidden either.
    if (!bothSides(rev)) await this.#verify(hide.size === 0, listing(run), "git diff");
    return out;
  }

  /**
   * Fails closed: lists what `args` selects and refuses the call if any whole token of it is a hidden path, isn't UTF-8, or the listing
   * can't be read whole.
   */
  async #verify(literal: boolean, args: readonly string[], what: string): Promise<void> {
    const v = await this.#git.run(literal, args);
    if (v.exitCode !== 0 || v.stdoutCut || v.timedOut)
      throw new OperationException(what + "'s output couldn't be checked against the file policy, so nothing is shown; run it again, or name fewer \"paths\"");
    await inSlices(this.#noneHidden(tokens(v.stdout, false, what), what));
  }
  *#noneHidden(all: readonly Buffer[], what: string): Generator<void, void> {
    for (const t of all) {
      yield;
      if (this.hides(t.toString())) throw new OperationException(`${what} would show a file the file policy hides (${
        utf8(t) === null ? "a name that isn't UTF-8, which can't be left out" : "it changed while git ran, or its name can't be left out"
      }), so nothing is shown; name the "paths" to show`);
    }
  }

  /** The full hash of a rev's object, or null. */
  async #hash(rev: string): Promise<string | null> {
    const r = inTime(await this.#git.run(true, ["rev-parse", "--verify", "--quiet", rev]), LOOKING), h = P.strip(r.stdout.toString());
    return r.exitCode === 0 && HASH.test(h) ? h : null;
  }

  // ---- show ----

  /** @param args the show arguments GitOperations built, starting with `show` and ending with the rev */
  async show(args: readonly string[], rev: string): Promise<ProcessResult> {
    if (rev.startsWith(":/"))
      throw new OperationException("\"rev\" can't search commit messages (:/text) here; find the commit with api.git({op: \"log\"}) and show it by its hash");
    const c = colon(rev);
    if (c >= 0) return this.#showPath(args, rev, c);
    const target = rev.includes("..") ? await this.commits(rev) : await this.#commitOrTag(rev);
    const a = withRev(args, rev, target), no = await this.#repository();
    if (no) return no;
    // --diff-merges=separate, whatever log.diffMerges says, so every parent's changes of a merge count.
    const list = ["show", "--format=", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all",
      "--diff-merges=separate",
      target.includes("..") ? target : target + "^{commit}"];
    const hide = await this.#hiddenOf(await this.#git.run(true, list), "git show");
    if (hide.size === 0) return this.#printed("git show", this.#git.run(true, a));
    // Fixed commits: the selection with the exclusions, listed before anything is printed, must name nothing hidden.
    await this.#verify(false, excluding(list, hide, true), "git show");
    return this.#printed("git show", this.#git.run(false, excluding(a, hide, true)));
  }
  async #commitOrTag(rev: string): Promise<string> {
    const target = await this.#hash(rev), type = target === null ? "" : await this.#type(target);
    if (type === "tag") {
      const peeled = await this.#type(target + "^{}");
      if (peeled !== "commit") throw new OperationException(`"rev" ${rev} is a tag of a ${peeled}, not of a commit; show a file or folder as REV:PATH, such as HEAD:src/App.java`);
    } else if (type === "tree" || type === "blob")
      throw new OperationException(`"rev" ${rev} names a ${type === "tree" ? "folder" : "file"} by its hash, which can't be checked against the file policy;`
        + " show it as REV:PATH, such as HEAD:src/App.java (HEAD: for the top folder)");
    else if (type !== "commit") throw new OperationException("\"rev\" must name a commit, a tag, a range of commits or REV:PATH; git found no commit " + rev);
    return target!;
  }

  /** show REV:PATH, :PATH or :N:PATH: the path is checked before git reads anything. */
  async #showPath(args: readonly string[], rev: string, colon: number): Promise<ProcessResult> {
    const path = !rev.startsWith(":") ? rev.slice(colon + 1) : /^:[0-3]:/.test(rev) ? rev.slice(3) : rev.slice(1), no = await this.#repository();
    if (no) return no;
    let norm: string;
    try { norm = P.normalize(P.resolve(/^\.{1,2}(\/|$)/.test(path) ? P.withoutSlashes(this.#prefix) : "", path)).replaceAll("\\", "/"); }
    catch { throw new OperationException("\"rev\" has a path git can't read: " + path); }
    if (norm === ".." || norm.startsWith("../")) throw new OperationException(`"rev" names ${path}, which is outside the repository`);
    if (this.hides(norm)) throw new OperationException(`"rev" names ${norm}, which the file policy hides (the deny list, JHarness's own folder or a credential file)`);
    const h = await this.#hash(rev), type = h === null ? "" : await this.#type(h);
    if (type === "blob") return this.#printed("git show", this.#git.run(true, withRev(args, rev, h!)));
    if (type !== "tree")
      throw new OperationException(type === "" ? `"rev" ${rev} names no file or folder git has`
        : `"rev" ${rev} is a ${type}; show a commit, a file or a folder`);
    const r = await this.#git.run(true, ["ls-tree", "-z", h!]);
    if (r.exitCode !== 0 || r.timedOut) throw await this.#failed("git show", r);
    return this.#result(r, await inSlices(this.#folder(rev, norm, tokens(r.stdout, r.stdoutCut, "git show"))), r.stdoutCut);
  }
  *#folder(rev: string, at: string, entries: readonly Buffer[]): Generator<void, string> {
    let out = `tree ${rev}\n\n`;
    for (const t of entries) {
      yield;
      const tab = t.indexOf(9);
      if (tab < 0) throw new OperationException("git ls-tree printed an entry that can't be read, so nothing is shown");
      const name = t.subarray(tab + 1), n = name.toString();
      if (!this.hides(at === "" ? n : at + "/" + n)) out += quote(name) + (t.toString("latin1", 0, tab).includes(" tree ") ? "/\n" : "\n");
    }
    return out;
  }

  /** The object type of a rev (commit, tag, tree, blob), or empty if git finds none. */
  async #type(rev: string): Promise<string> {
    const r = inTime(await this.#git.run(true, ["cat-file", "-t", rev]), LOOKING), t = P.strip(r.stdout.toString());
    return r.exitCode === 0 && /^[a-z]+$/.test(t) ? t : "";
  }

  /**
   * Refuses a rev that doesn't name commits: each side of a range (A..B, A...B), or one commit with an optional ^!, ^@ or ^-N. A blob
   * range (HEAD:a..HEAD:b) would print two files' text. Returns the rev with each commit as its full hash, so every run of the call reads
   * the same commits.
   */
  async commits(rev: string): Promise<string> {
    onlyCommits(rev);
    const dots = rev.indexOf("..");
    if (dots >= 0) {
      const end = rev.startsWith("...", dots) ? dots + 3 : dots + 2;
      // A side left out is HEAD, as git reads it; resolved here so a moving HEAD can't change it between runs.
      return await this.#commit(rev.slice(0, dots) || "HEAD") + rev.slice(dots, end) + await this.#commit(rev.slice(end) || "HEAD");
    }
    const at = rev.lastIndexOf("^"), suffix = at >= 0 && /^\^(!|@|-[0-9]*)$/.test(rev.slice(at)) ? rev.slice(at) : "";
    return await this.#commit(rev.slice(0, rev.length - suffix.length)) + suffix;
  }
  /** The full hash of the commit a rev names; refuses one that names none. */
  async #commit(side: string): Promise<string> {
    const h = await this.#hash(side + "^{commit}");
    if (h === null) throw new OperationException("\"rev\" must name commits, such as main or main..HEAD; git found no commit " + side);
    return h;
  }

  /**
   * The hidden paths a listing names. Refuses a listing that failed, was cut short or can't be read whole, and a hidden path that isn't
   * UTF-8, which no exclusion can name.
   */
  async #hiddenOf(r: Separate, what: string): Promise<Set<string>> {
    if (r.exitCode !== 0 && !r.timedOut) throw await this.#failed(what, r);
    if (r.exitCode !== 0 || r.stdoutCut || r.timedOut)
      throw new OperationException(what + " touches too many files to check them against the file policy in time; name fewer \"paths\" or a smaller range");
    const out = await inSlices(this.#hiddenAmong(tokens(r.stdout, false, what), what));
    let chars = 0;
    for (const p of out) chars += p.length;
    if (out.size > MAX_EXCLUDED || chars > MAX_EXCLUDED_CHARS)
      throw new OperationException(`git touches ${out.size} files the file policy hides, more than can be left out of one call; name fewer "paths"`);
    return out;
  }
  *#hiddenAmong(all: readonly Buffer[], what: string): Generator<void, Set<string>> {
    const out = new Set<string>();
    for (const t of all) {
      yield;
      const p = t.toString();
      if (p === "" || !this.hides(p)) continue;
      if (utf8(t) === null)
        throw new OperationException(what + " touches a file the file policy hides whose name isn't UTF-8, which can't be left out, so nothing is shown; name the \"paths\" to show");
      out.add(p);
    }
    return out;
  }
}

/**
 * Whether an absolute path in one of git's messages is hidden: as git names it, and where it really is, as the workspace's folder may be named in
 * another way. The workspace and the folders above it aren't.
 */
export function hides(abs: string, root: string, hidden: HidesPath): boolean {
  if (P.startsWith(root, abs)) return false;
  const asked = (p: string): boolean => {
    const name = P.startsWith(p, root) ? P.relativize(root, p) : p;
    // As it is, and as the path that it was on Windows.
    return hidden(name) || name.includes("\\") && hidden(name.replaceAll("\\", "/"));
  };
  if (asked(abs)) return true;
  let real: string;
  try { real = RealPath.orAbsolute(abs); }
  catch { return false; }
  return real !== abs && !P.startsWith(root, real) && asked(real);
}

/** The NUL-terminated tokens of -z output; refuses text after the last NUL unless the output was cut. */
export function tokens(b: Buffer, cut: boolean, what: string): Buffer[] {
  const out: Buffer[] = [];
  let start = 0;
  for (let end = b.indexOf(0); end >= 0; end = b.indexOf(0, start)) {
    out.push(b.subarray(start, end));
    start = end + 1;
  }
  if (start < b.length && !cut) throw new OperationException(what + " printed a listing that can't be read, so nothing is shown");
  return out;
}
const moved = (c: string): boolean => c === "R" || c === "C";

const SHORT = new Map([[7, "\\a"], [8, "\\b"], [9, "\\t"], [10, "\\n"], [11, "\\v"], [12, "\\f"], [13, "\\r"], [0x22, "\\\""], [0x5c, "\\\\"]]);
/**
 * A path as git's porcelain v1 status writes it: in double quotes with C escapes when it has to be. From the bytes git printed, so a name
 * that isn't UTF-8 is written as git writes it.
 */
export function quote(path: string | Uint8Array): string {
  const b = Buffer.from(path as string);
  let out = "", plain = true;
  for (const c of b) {
    const short = SHORT.get(c);
    plain &&= c >= 0x21 && c < 0x7f && short === undefined;
    out += short ?? (c < 0x20 || c >= 0x7f ? "\\" + c.toString(8).padStart(3, "0") : String.fromCharCode(c));
  }
  return plain ? out : `"${out}"`;
}

/**
 * The line without a name that the call itself gave, where git repeats it whole: in quotes, behind a colon at the end, or as the start or the end of a link. The
 * agent knows it.
 */
export function withoutGiven(line: string, given: readonly string[]): string {
  for (const g of given) {
    if (line.includes("https://") && line.includes(g)) line = /^https:\/\/[^/]+\/./.test(g) ? line.replaceAll(g + "/", "")
      : line.replace(new RegExp(`(https://\\S*/)${RegExp.escape(g)}(?=\\s*$)`), "$1");
    line = line.replaceAll(`'${g}'`, "''").replaceAll(`"${g}"`, "\"\"");
    if (line.endsWith(": " + g)) line = line.slice(0, -g.length);
  }
  return line;
}

/** What stands for a name in a list of git's that goes on behind a line break. */
const BROKEN_NAME = `\t(a file ${HIDDEN})`;
/** The most line breaks a name is read with; more than any real one has, so what goes on longer counts as hidden (as in gitswitch.ts). */
const MAX_BREAKS = 8;
/** What follows a list of names in git's messages. */
const AFTER_LIST = /^(?:$|Please |Aborting|error: |warning: |fatal: |hint: |\()/;
/** A name behind a word on what became of the file, as git status lists it: that one is escaped. */
const WITH_STATE = /^\t[a-z ]+: /;
/** A message that names files as they are, and what starts another. */
const MESSAGE = /^(?:error|warning|fatal): /, ANOTHER = /^(?:Aborting|error: |warning: |fatal: |hint: )/;
/** Whether what git says next starts with this line, and not the rest of a message. */
const isNext = (line: string): boolean => line === "" || line.startsWith("\t") || ANOTHER.test(line) || NOT_ABOUT_FILES.test(line) || fileNames(line).length > 0
  || /^ \d+ files? changed/.test(line);
const QUOTES = "'\"", MAX_NAME = 4096;

/**
 * The text with each hidden name that holds a line break replaced as a whole. git gives names as they are in lists, one a line behind a tab, and in its
 * messages, so the rest of such a name looks like a line, or a name, of its own, which no glob for the whole one matches.
 *
 * @param given names that the call gave: a message may keep them
 * @param servers whether these are a server's words, without git's own mark of whose they are
 */
export function* withoutBrokenNames(text: string, hides: HidesPath, names: Names, given: readonly string[], servers = false): Generator<void, string> {
  const lines = text.split("\n"), out: string[] = [];
  /** A server words its messages as it likes, so there any quote that closes in one of the next lines holds a name. */
  const quotes = (i: number): boolean => {
    let open = servers ? openQuote(lines[i]!, null) : null;
    for (let j = i + 1; open !== null && j < lines.length && j <= i + MAX_BREAKS; j++) if ((open = openQuote(lines[j]!, open)) === null) return true;
    return false;
  };
  for (let i = 0; i < lines.length;) {
    yield;
    const line = lines[i]!;
    if (isListed(line)) i = yield* listOf(lines, i, out, hides, names);
    else if (MESSAGE.test(line) || quotes(i)) i = yield* messageOf(lines, i, out, hides, names.there, given, !MESSAGE.test(line));
    else { out.push(line); i++; }
  }
  return out.join("\n");
}
/** What a server says, in lines of its own, which git may fill up with spaces. */
const SERVERS = /^remote: ?/;
/** What a server says of a file that is too large, as GitHub does: the only words in which it's certain where the name ends. */
const TOO_LARGE_FILE = /^((?:error|warning): File )((?:(?!\n(?:error|warning): )[^]){1,4096}?)( is [\d.]+ MB; this (?:exceeds|is larger than) GitHub's [^\n]*)$/gm;
/** A branch that wasn't pushed, up to the reason, which the server words. */
const REJECTED = /^( ! \[[^\]]+\] +\S+ -> \S+ \()(.*)\)$/;
/** The text with what a server says freed of hidden names that go on over several of its lines, and with the reason kept where only the name has to go. */
function* withoutServersNames(text: string, hides: HidesPath, names: Names, given: readonly string[]): Generator<void, string> {
  const lines = text.split("\n"), out: string[] = [];
  for (let i = 0; i < lines.length;) {
    yield;
    let end = i;
    while (end < lines.length && SERVERS.test(lines[end]!)) end++;
    if (end === i) { out.push(lines[i++]!); continue; }
    const told = lines.slice(i, end), said = told.map(l => l.replace(SERVERS, "").trimEnd()).join("\n");
    const named = said.replace(TOO_LARGE_FILE, (all, before: string, name: string, after: string) => filesNamed(name).some(hides) ? `${before}(a file ${HIDDEN})${after}` : all);
    const shown = yield* withoutBrokenNames(named, hides, names, given, true);
    out.push(...shown === said ? told : shown.split("\n").map(l => "remote: " + l));
    i = end;
  }
  return out.join("\n");
}
/**
 * A text that was cut off, with the lines at its end that may belong to one name as one line, which then isn't shown: without the rest of the name nobody can
 * say what they are.
 */
export function asOneLine(text: string): string {
  const lines = text.split("\n");
  let from = lines.length - 1;
  while (from > 0 && lines.length - from <= MAX_BREAKS && !isNext(lines[from]!)) from--;
  return [...lines.slice(0, from), lines.slice(from).join(" ")].join("\n");
}
const isListed = (line: string | undefined): line is string => line !== undefined && line.startsWith("\t") && !WITH_STATE.test(line);
/** Whether a line behind a listed name neither lists another nor ends the list: then it goes on with the name. */
const goesOn = (line: string | undefined): boolean => line !== undefined && !AFTER_LIST.test(line) && !isNext(line);

/** What tells the names in git's lists from parts of names. */
export interface Names {
  /** Whether there is something of this name, on the disk or, when git was asked, as far as git knows. */
  readonly there: (name: string) => boolean;
  /** Whether git was asked about the names that aren't on the disk; it isn't when none of them could be a part of a hidden one. */
  readonly asked: boolean;
}
/** The most names that git is asked about; the others count as unknown. */
const MAX_ASKED = 1000, MAX_ASKED_CHARS = 100_000;
/** How many names that aren't on the disk are looked at with their neighbours, before git is asked in any case. */
const MAX_NEIGHBOURS = 20;
/**
 * The names in the lists of `text`, for withoutBrokenNames. A listed file may be gone from the disk (git rm), so git says which names it knows, in the index,
 * HEAD and `target`: three quick runs, only when the list may hold a hidden name in parts.
 *
 * @param onDisk whether there is something of this name on the disk
 */
export async function namesIn(git: Git, text: string, hides: HidesPath, onDisk: (name: string) => boolean, target: string | null): Promise<Names> {
  const names = await inSlices(toAsk(text, hides, onDisk)), known = new Set<string>();
  if (names === null) return { there: onDisk, asked: false };
  const ask: string[] = [];
  let chars = 0;
  for (const n of names) {
    // git refuses the whole question for a name that is no path in the repository.
    if (!n.isWellFormed() || /(?:^|\/)\.{0,2}(?:\/|$)/.test(n)) continue;
    if (ask.length === MAX_ASKED || (chars += n.length) > MAX_ASKED_CHARS) break;
    ask.push(n);
  }
  // Either way a name is one and no pattern; from a folder further down, only the first form counts from the top.
  if (ask.length > 0) for (const args of [["ls-files", "-z", "--full-name", "--", ...ask.map(n => ":(top,literal)" + n)],
    ...["HEAD", ...target === null ? [] : [target]].map(c => ["ls-tree", "-z", "--full-tree", "--name-only", c, "--", ...ask])]) {
    try {
      const r = await git.run(args[0] === "ls-tree", args);
      if (r.exitCode === 0 && !r.timedOut) for (const n of tokens(r.stdout, true, "git " + args[0]!)) known.add(n.toString());
    } catch (e) { if (!(e instanceof OperationException)) throw e; } // out of time: what isn't known isn't shown
  }
  return { there: n => onDisk(n) || known.has(n), asked: true };
}
/** The names to ask git about, or null when nothing in the lists could be a part of a hidden name. */
function* toAsk(text: string, hides: HidesPath, onDisk: (name: string) => boolean): Generator<void, Set<string> | null> {
  const lines = text.split("\n"), ask = new Set<string>(), name = (from: number, to: number): string => lines.slice(from, to + 1).join("\n").slice(1);
  let need = false;
  for (let at = 0; at < lines.length; at++) {
    yield;
    if (!isListed(lines[at])) continue;
    let end = at;
    const gone: number[] = [];
    for (; isListed(lines[end]); end++) {
      yield;
      const from = end;
      while (goesOn(lines[end + 1])) end++;
      if (end > from && end - from <= MAX_BREAKS) ask.add(name(from, end));
      need ||= end > from;
      if (!onDisk(name(from, from))) gone.push(from);
    }
    for (const g of gone) {
      const n = name(g, g);
      ask.add(n);
      need ||= n.includes("?") || end - at > MAX_BREAKS || gone.length > MAX_NEIGHBOURS;
      for (let i = Math.max(at, g - MAX_BREAKS); !need && i <= g; i++) for (let j = Math.max(g, i + 1); !need && j < Math.min(end, i + MAX_BREAKS + 1); j++) {
        yield;
        need = isListed(lines[i]) && hides(name(i, j));
      }
    }
    // git cuts a message that gets too long, in the middle of a name, which then is no path at all.
    need ||= gone.includes(end - 1) && lines[end]?.startsWith("Aborting") === true;
    // A name may go on in what looks like git's next words.
    for (let i = Math.max(at, end - MAX_BREAKS); i < end; i++) for (let j = end; isListed(lines[i]) && j < Math.min(lines.length, i + MAX_BREAKS + 1); j++) {
      yield;
      const n = name(i, j);
      if (!onDisk(n) && hides(n)) { ask.add(n); need = true; }
    }
    at = end - 1;
  }
  return need ? ask : null;
}
/**
 * One list of names, from line `at`; gives the line after it. A name ends where that of a file does. When several do, the longest hidden one counts, as the
 * others may be its parts. When git was asked, a name that is nowhere is a part of another, or git wrote '?' for a control character in it.
 */
function* listOf(lines: readonly string[], at: number, out: string[], hides: HidesPath, { there, asked }: Names): Generator<void, number> {
  /** The entries: where each starts and ends, and whether it is hidden, or null for one that is nowhere. */
  const entries: { from: number; to: number; hidden: boolean | null }[] = [];
  let i = at;
  while (isListed(lines[i])) {
    let shown = -1, hidden = -1, name = lines[i]!.slice(1);
    for (let j = i; ; name += "\n" + lines[j]!) {
      yield;
      if (there(name)) { if (hides(name)) hidden = j; else if (shown < 0) shown = j; }
      if (++j >= lines.length || j > i + MAX_BREAKS || name.length > MAX_NAME) break;
    }
    let to = hidden >= 0 ? hidden : shown >= 0 ? shown : i;
    if (hidden < 0) while (goesOn(lines[to + 1])) to++;
    const whole = to === hidden || to === shown;
    entries.push({ from: i, to, hidden: whole ? hidden >= 0 : null });
    i = to + 1;
  }
  for (const { from, to, hidden } of entries) {
    yield;
    if (hidden ?? (asked || to - from > MAX_BREAKS || hides(lines.slice(from, to + 1).join("\n").slice(1)))) out.push(BROKEN_NAME);
    else out.push(...lines.slice(from, to + 1));
  }
  return i;
}
/** One of git's messages, from line `at`, with the lines that go on with it, or as far as its quotes go when `quoted`; gives the line after them. */
function* messageOf(lines: readonly string[], at: number, out: string[], hides: HidesPath, there: (name: string) => boolean,
  given: readonly string[], quoted: boolean): Generator<void, number> {
  let end = at + 1, quote = openQuote(lines[at]!, null);
  // Inside quotes anything may be a line of the name, up to where they close; when they never do, up to the next message.
  while (end < lines.length && (quote !== null || !quoted && !isNext(lines[end]!))) {
    if (quote !== null && !lines.slice(end, end + MAX_BREAKS * 8).some(l => openQuote(l, quote) !== quote)) {
      while (end < lines.length && !ANOTHER.test(lines[end]!) && !(end === lines.length - 1 && lines[end] === "")) end++;
      out.push(HIDDEN_LINE);
      return end;
    }
    quote = openQuote(lines[end++]!, quote);
  }
  // A name without quotes ends the message, and may go on in lines that look like others: then there is such a file.
  const colon = lines[at]!.lastIndexOf(": ") + 2;
  let name = lines[at]!.slice(colon);
  for (let j = at + 1; j < lines.length && j <= at + MAX_BREAKS; j++) {
    yield;
    name += "\n" + lines[j]!;
    if (j >= end && there(name) && hides(name)) end = j + 1;
  }
  const whole = lines.slice(at, end).map(l => withoutGiven(l, given)).join("\n");
  // A name in one of the lines alone is that line's matter.
  if (end - at > MAX_BREAKS + 1 || end - at > 1 && (whole.length > MAX_NAME || (yield* mentions(whole, p => p.includes("\n") && hides(p)))) || unsure(whole, there)) out.push(HIDDEN_LINE);
  else out.push(...lines.slice(at, end));
  return end;
}
/** The quote still open at the end of a line that starts inside `open`, or null. One opens behind what a name may stand behind, and closes before what may follow one. */
function openQuote(line: string, open: string | null): string | null {
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (open === null) { if (QUOTES.includes(c) && (i === 0 || BEFORE_A_NAME.includes(line[i - 1]!))) open = c; }
    else if (c === open && (i + 1 === line.length || (AFTER_A_NAME + ".?").includes(line[i + 1]!))) open = null;
  }
  return open;
}
/** Whether a quoted name in the message has a '?', which git also writes for a control character, and there is no such file. */
function unsure(message: string, there: (name: string) => boolean): boolean {
  for (const [, , name] of message.matchAll(/(["'])([^"']*\?[^"']*)\1/g)) if (!name!.includes("://") && !there(name!)) return true;
  return /: [^\s'"]*\?[^\s'"]+$/.test(message) && !message.includes("://");
}
/** Whether one of the folders, from which git may name files, has something of this name. */
export const thereIn = (...folders: readonly string[]) => (name: string): boolean => folders.some(f => {
  try { return lstatSync(P.resolve(f, name), { throwIfNoEntry: false }) !== undefined; }
  catch { return false; }
});

/**
 * Lines that hold a commit's subject, a branch or a URL and no file name; they stay whatever they mention. Every other line that mentions
 * a hidden file goes: git words its messages in too many ways to list those that could.
 */
const NOT_ABOUT_FILES = new RegExp(`^(?:\\[${ANY}+ [0-9a-f]{4,64}\\] |HEAD is now at |Previous HEAD position was |On branch |Switched to |Already on |Your branch |Reset branch `
  + `|branch '|Fast-forwarded |(?:From|To) https:| [*+!t-] \\[|   [0-9a-f]+\\.\\.| \\* (?:branch|tag) |  [0-9a-f]{4,64} )${ANY}*$`);
/** A file git lists under "would be overwritten by checkout:", or in the status a commit of nothing prints. */
const LISTED_LINE = new RegExp(`^\\t${ANY}+$`);

function* withoutNames(text: string, cutStart: boolean, cutEnd: boolean, checks: NameChecks, given: readonly string[],
  there: Names): Generator<void, string> {
  const hides = (p: string): boolean => checks.hides(p);
  return yield* checks.lines(yield* withoutBrokenNames(yield* withoutServersNames(text, hides, there, given), hides, there, given), cutStart, cutEnd, function* (l) {
    const [, ref, why] = REJECTED.exec(l) ?? [];
    if (why !== undefined && (!checks.fits(l) || (yield* mentions(why, hides)))) return `${ref!}for a reason that names a file ${HIDDEN})`;
    if (NOT_ABOUT_FILES.test(l)) return l;
    if (!checks.fits(l)) return null;
    if (fileNames(l).length > 0) return namesHiddenFile(l, p => checks.hides(p)) ? null : l;
    if (l === BROKEN_NAME || !(yield* mentions(withoutGiven(l, given), p => checks.hides(p)))) return l;
    // git refused because of this file; without a word on it the refusal would name no reason.
    return LISTED_LINE.test(l) ? BROKEN_NAME : HIDDEN_LINE;
  });
}

const MODE_LINE = new RegExp(`^ (?:(?:create|delete) mode [0-7]{6}|mode change [0-7]{6} => [0-7]{6}) (${ANY}+)$`);
const MOVE_LINE = new RegExp(`^ (?:rename|copy) (${ANY}+) \\([0-9]{1,3}%\\)$`), STATUS_LINE = new RegExp(`^[MADRCTU]\\t(${ANY}+)$`);
/**
 * The name in a line of a stat, such as ` src/a.txt | 2 +-`: what lies before the first bar that a change follows. Not by a pattern, as one
 * would try every space of the line with every other.
 */
function statName(line: string): string | null {
  if (line[0] !== " " || LINE_END.test(line)) return null;
  for (let bar = line.indexOf("|", 3); bar >= 0; bar = line.indexOf("|", bar + 1)) {
    if (line[bar - 1] !== " ") continue;
    const change = /\| +(?:[0-9]+ ?[+-]*$|Bin )/y;
    change.lastIndex = bar;
    if (!change.test(line)) continue;
    let end = bar - 1;
    while (end > 2 && line[end - 1] === " ") end--;
    return line.slice(1, end);
  }
  return null;
}
/** The names in a line of one of the forms whose file name can be told exactly; none for another line. */
const fileNames = (line: string): string[] => [...[MODE_LINE, MOVE_LINE, STATUS_LINE].map(p => p.exec(line)?.[1]), statName(line)].filter(n =>
  typeof n === "string");

function namesHiddenFile(line: string, hides: HidesPath): boolean {
  // A rename's sides are quoted each by itself; a name that holds an arrow is one side.
  return fileNames(line).flatMap(n => [unquoted(n), ...(allSides(P.strip(n)) ?? [".../"]).map(unquoted)])
    // A name git shortened can't be checked whole; it may be a hidden one, so it goes.
    .some(n => n.startsWith(".../") || n !== "" && hides(n));
}
/** A path as git writes it, in quotes and with escapes when it has to: without them. */
function unquoted(p: string): string {
  const s = P.strip(p);
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? unescaped(s.slice(1, -1)) : s;
}
/** Both sides of `a => b` and of `dir/{a => b}/x`; the path itself otherwise. */
export function sides(p: string): string[] {
  const arrow = p.indexOf(" => ");
  if (arrow < 0) return [p];
  const open = p.lastIndexOf("{", arrow), close = p.indexOf("}", arrow);
  if (open < 0 || close < 0) return [p.slice(0, arrow), p.slice(arrow + 4)];
  return inBraces(p, open, arrow, close);
}
function inBraces(p: string, open: number, arrow: number, close: number): string[] {
  const pre = p.slice(0, open), post = p.slice(close + 1);
  return [pre + p.slice(open + 1, arrow) + post, pre + p.slice(arrow + 4, close) + post].map(s => s.replaceAll("//", "/"));
}
/** The most ways a rename is read. */
const MAX_SIDES = 64;
/** All that the sides of a rename may be, as its names may hold an arrow and braces too; null for too many. */
function allSides(p: string): string[] | null {
  const at = (what: string): number[] => Array.from(p.matchAll(new RegExp(RegExp.escape(what), "g")), m => m.index);
  const arrows = at(" => "), opens = at("{"), closes = at("}");
  if (arrows.length === 0) return [p];
  if (arrows.length * (1 + opens.length * closes.length) > MAX_SIDES) return null;
  return arrows.flatMap(arrow => [p.slice(0, arrow), p.slice(arrow + 4), ...opens.filter(o => o < arrow).flatMap(open =>
    closes.filter(c => c > arrow).flatMap(close => inBraces(p, open, arrow, close)))]);
}

const BEFORE_A_NAME = " \t'\"(,:{=>", AFTER_A_NAME = " \t'\"),:;}";
/**
 * Whether one of git's messages names a hidden file. git words them in many ways (`modified:   .env`, `open(".env")`, `file '.env' would
 * be`), so every stretch of the line that could be a name is tried, spaces inside it included. git's own folder doesn't count: "not a git
 * repository" and a lock file's message name it. The folder it is in does, and so does the repository whose git folder is kept in .git/modules.
 */
export function* mentions(line: string, hides: HidesPath): Generator<void, boolean> {
  const hidden = (p: string): boolean => filesNamed(p).some(hides);
  for (const q of cQuoted(line)) {
    yield;
    if (hidden(unescaped(q))) return true;
  }
  const starts: number[] = [], ends: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (i === 0 || BEFORE_A_NAME.includes(line[i - 1]!)) starts.push(i);
    if (AFTER_A_NAME.includes(line[i]!)) ends.push(i);
  }
  ends.push(line.length);
  // A name holds a few of these characters at most, so a long line costs no more than its length.
  let next = 0;
  for (const start of starts) {
    while (next < ends.length && ends[next]! <= start) next++;
    for (const end of ends.slice(next, next + 24)) {
      yield;
      if (hidden(line.slice(start, end))) return true;
    }
  }
  return false;
}
/** What a name in a message says of the user's files: itself, or for one in git's own folder what is around that. */
export function filesNamed(name: string): string[] {
  if (P.isBlank(name)) return [];
  const parts: string[] = [];
  for (const part of name.split("/")) {
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  const git = parts.indexOf(".git"), files = [(name.startsWith("/") ? "/" : "") + (git < 0 ? parts : parts.slice(0, git)).join("/")];
  if (git >= 0 && parts[git + 1] === "modules") {
    // A repository in another has its folder in the other's modules/.
    const inside = parts.slice(git + 2);
    files.push(inside.join("/"), inside.filter(x => x !== "modules").join("/"));
  }
  return files.filter(f => !P.isBlank(f) && f !== "/");
}
/** What stands between double quotes in a line, where a backslash takes the next character with it. In one pass, from the end. */
function cQuoted(line: string): string[] {
  const n = line.length, close = new Int32Array(n + 2).fill(-1), out: string[] = [];
  if (!line.includes('"')) return out;
  for (let i = n - 1; i >= 0; i--) close[i] = line[i] === '"' ? i : line[i] !== "\\" ? close[i + 1]! : i + 1 < n && !LINE_END.test(line[i + 1]!) ? close[i + 2]!
    : -1;
  for (let i = line.indexOf('"'); i >= 0; i = line.indexOf('"', i + 1)) {
    const end = close[i + 1]!;
    if (end < 0) continue;
    out.push(line.slice(i + 1, end));
    i = end;
  }
  return out;
}
/** The name inside git's double quotes, its C escapes undone. */
function unescaped(s: string): string {
  if (!s.includes("\\")) return s;
  const parts = Array.from(s.matchAll(/\\([0-3][0-7]{2})|\\([^])|[^\\]+|\\/g), ([all, octal, c]) =>
    octal !== undefined ? Buffer.of(Number.parseInt(octal, 8))
      : bytes(c === undefined ? all : "abtnvfr".includes(c) ? String.fromCharCode(7 + "abtnvfr".indexOf(c)) : c));
  return Buffer.concat(parts).toString();
}

/** Refuses REV:PATH where commits are asked for: the answer would tell whether there is such a path, hidden or not. */
export function onlyCommits(rev: string): void {
  if (colon(rev) >= 0)
    throw new OperationException("\"rev\" must name commits, such as main or main..HEAD; to see a file at a commit use api.git({op: \"show\", rev: \"REV:PATH\"})");
}
/** The arguments with the request's rev replaced by the resolved one. */
function withRev(args: readonly string[], rev: string, resolved: string): string[] {
  const dash = args.indexOf("--"), at = args.slice(0, dash < 0 ? args.length : dash).lastIndexOf(rev);
  if (at < 0) throw new Error("rev not in the arguments");
  return args.with(at, resolved);
}
/** Whether a rev is a range with a commit named on both sides, so the diff compares two fixed trees. */
function bothSides(rev: string | null): boolean {
  const dots = rev?.indexOf("..") ?? -1;
  return dots > 0 && dots + (rev!.startsWith("...", dots) ? 3 : 2) < rev!.length;
}
/** Index of the first ':' outside @{...}, or -1. */
export function colon(rev: string): number {
  let depth = 0;
  for (let i = 0; i < rev.length; i++) {
    const c = rev[i];
    if (c === "{") depth++;
    else if (c === "}" && depth > 0) depth--;
    else if (c === ":" && depth === 0) return i;
  }
  return -1;
}
/** The diff command's arguments turned into a listing of the paths it touches, both sides of a rename. */
const listing = (args: readonly string[]): string[] =>
  ["diff", "--name-only", "-z", "--no-renames", ...args.slice(1).filter(a => !a.startsWith("--stat") && a !== "--no-color")];
/**
 * The command with each hidden path left out: the request's paths become :(literal) pathspecs, since the call runs without
 * --literal-pathspecs, then one :(top,literal,exclude) pathspec for each hidden path. show also keeps commits whose only changes are hidden
 * (--full-history --sparse).
 */
function excluding(args: readonly string[], hide: ReadonlySet<string>, show: boolean): string[] {
  const dash = args.indexOf("--"), [before, paths] = dash < 0 ? [args, []] : [args.slice(0, dash), args.slice(dash + 1)];
  return [...before, ...show ? ["--full-history", "--sparse"] : [], "--", ...paths.map(p => ":(literal)" + p),
    ...[...hide].map(h => ":(top,literal,exclude)" + h)];
}
