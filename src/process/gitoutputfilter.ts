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
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { asOneLine, type Git, HIDDEN_LINE, hides, type HidesPath, mentions, type Names, namesHiddenFile, namesIn, thereIn, tokens, withoutBrokenNames, withoutGiven, withoutNames } from "./gitwords.ts";
import { MAX_LOOKS, NameChecks } from "./namechecks.ts";
import { cutOff, inTime, OperationException } from "./operationexception.ts";
import { utf8 } from "./otherspellings.ts";
import { FULL_OUTPUT_CHARS, type ProcessResult, type Separate } from "./runner.ts";

/** The most hidden paths one call leaves out; more would make the argument list too long. */
export const MAX_EXCLUDED = 1000;
const MAX_EXCLUDED_CHARS = 262_144;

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
