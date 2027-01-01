// Spec 227: the files an api.git add, restore or commit acts on, one by one. A request may name a folder, and git's own walk of it knows
// nothing of the file policy: it staged .env files and threw away changes in files the agent can't see. So git lists what it would act on,
// each path is checked with the file policy's `hidden`, and only the files left are given to git by name, never the folder. The listings
// are read as bytes (-z), and one that can't be read whole refuses the call. Every path is relative to the workspace.
import { accessSync, constants, lstatSync, type Stats } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { inSlices, pacer } from "../events/slices.ts";
import { type Git, GitWords, HIDDEN, HIDDEN_LINE, type HidesPath, tokens } from "./gitwords.ts";
import { NOT_SHOWN } from "./namechecks.ts";
import { cutOff, OperationException } from "./operationexception.ts";
import { utf8 } from "./otherspellings.ts";
import { FULL_OUTPUT_CHARS, type ProcessResult, type Separate } from "./runner.ts";

/** A listing git refused or that can't be read whole; a question is then asked without a count. */
export class Unlisted extends OperationException {}

export interface Selection {
  /** What git gets, by name. */
  readonly files: readonly string[];
  /** The files left out because the file policy hides them; counted, never named. */
  readonly hidden: ReadonlySet<string>;
  /** How many files are left out because their names can't be passed on (not UTF-8). */
  readonly unnamed: number;
  /** add only: those of `files` that leave the index. */
  readonly gone: readonly string[];
  /**
   * restore only: files left as they are because something git would remove stands there, or because a link would take a file's place:
   * /undo can bring neither back.
   */
  readonly inTheWay: readonly string[];
  /** restore only: files left as they are because they changed after the agent's own edit in this turn. */
  readonly changed: readonly string[];
  /** restore only: the files of `files` that are too large for /undo. */
  readonly tooBig: readonly string[];
  /** restore only: those of `files` that are deleted links, which /undo doesn't save. */
  readonly links: readonly string[];
}
/** What an add would do: the call's answer when git refuses all of it, or the files. */
export type Add = { readonly refused: ProcessResult } | {
  readonly refused: null;
  readonly files: Selection;
  /** git's own: 1 when it leaves out a path for its own reasons (ignored, outside a sparse checkout). */
  readonly exitCode: number;
  /** git's messages, without the lines that name a hidden file. */
  readonly warnings: string;
};
/** What a restore asks about each file before it changes any. */
export interface RestoreLimits {
  /** The most files one call changes. */
  readonly maxFiles: number;
  /** The largest file /undo saves. */
  readonly maxBytes: number;
  /** Whether a file changed after the agent's own edit in this turn, so /undo has no copy of it. */
  changedSince: (file: string) => boolean | Promise<boolean>;
}

/** What comes before a path in a --raw listing: ":MODE MODE HASH HASH STATUS". */
export const RAW = /^:[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ [A-Z][0-9]*$/;
/** The most repositories inside this one that an add leaves to be looked at one by one. */
const MAX_NESTED = 500;
/** The folders on the way to a path: a and a/b for a/b/c. */
function parents(path: string): string[] {
  const out: string[] = [];
  for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) out.push(path.slice(0, i));
  return out;
}
/** What is there, not where a link leads, or null for nothing; throws when it can't be looked at. */
function look(p: string): Stats | null {
  try { return lstatSync(p); }
  catch (e) { if (F.isNotFound(e)) return null; throw e; }
}
const tooMany = (what: string): Unlisted =>
  new Unlisted(what + " covers too many files to check them one by one, so nothing was changed; name smaller folders in \"paths\"");
const unreadable = (what: string): Unlisted => new Unlisted(what + " got a listing that can't be read, so nothing was changed");
const late = (what: string): Unlisted => new Unlisted(what + " ran out of time, so nothing was changed");
/** git's answer to a call that changed nothing. */
export const refusedWith = (exitCode: number, text: string, r: { readonly timedOut: boolean; readonly durationMs: number }): ProcessResult =>
  ({ exitCode, output: text, truncated: false, full: text, fullTruncated: false, timedOut: r.timedOut, durationMs: r.durationMs, unlisted: [] });

export class GitWorkFiles {
  readonly #git: Git;
  readonly #hidden: HidesPath;
  readonly #root: string;
  readonly #words: GitWords;
  readonly #nested: () => Promise<readonly (string | null)[]>;
  /** @param nested the repositories inside this one, from the top of it (GitRuns.nested) */
  constructor(git: Git, hidden: HidesPath, root: string, nested: () => Promise<readonly (string | null)[]> = async () => []) {
    this.#words = new GitWords(git, hidden, root);
    this.#nested = nested;
    this.#git = git;
    this.#hidden = hidden;
    this.#root = root;
  }
  #at(path: string): string { return P.resolve(this.#root, path); }

  // ---- Selections ----

  /**
   * What git add of these paths would stage. The files, and which of them are gone, come from listings. git add --dry-run says what git
   * refuses, and a file it has no line for is left out (outside a sparse checkout, say); its lines decide nothing else, since a name can
   * hold a line break and look like another line.
   */
  async toAdd(paths: readonly string[]): Promise<Add> {
    const inside = await this.#nestedAt(paths), ask = inside.length === 0 ? (...o: string[]) => this.#git.run(true, ["add", "--dry-run", ...o, "--", ...paths])
      : (...o: string[]) => this.#dryRunWithout(inside, paths, o);
    let dry = await ask(), exit = dry.exitCode, unread = false, said = dry.stderr;
    if (exit > 1 && !dry.timedOut) {
      // One file git can't read ends it. If only hidden ones are to blame, the others can still be staged.
      const rest = await ask("--ignore-errors");
      if (rest.exitCode <= 1 && !rest.timedOut && rest.stderr.length < FULL_OUTPUT_CHARS
        && !(await (await this.#words.over(rest.stderr))(rest.stderr, this.#words.servers(rest.stderr), false, false)).split("\n").some(l => /^(error|fatal): /.test(l) && !l.endsWith(HIDDEN_LINE)
          || l.includes(NOT_SHOWN)))
        [dry, exit, unread] = [rest, 0, true];
      // It names every file git can't read, not only the first.
      else if (rest.exitCode <= 1 && !rest.timedOut) said = rest.stderr;
    }
    if (exit > 1 || dry.timedOut) return { refused: refusedWith(exit, await this.#saidBy(dry, said) + "Nothing was staged.\n", dry) };
    if (dry.stdoutCut) throw tooMany("git add");
    const gone = new Set<string>(), tracked = await this.#tracked(paths, gone), nested = new Set(inside);
    const names = tracked.concat(await this.#list("git add", ["ls-files", "-z", "-o", "--exclude-standard", "--", ...paths]));
    const top = await this.#prefix();
    const staged = await inSlices(this.#dryRunHas(names, top, "\n" + dry.stdout.toString("latin1"), unread));
    // One that has another commit now is staged as that commit; the dry run wasn't asked about it.
    if (nested.size > 0) for (const n of tracked) if (nested.has(n.toString()) && !staged.includes(n)) staged.push(n);
    const files = await inSlices(this.#select(staged.concat(await this.#hiddenInTheIndexAt(paths))));
    return { refused: null, files: { ...files, gone: files.files.filter(f => gone.has(f)) }, exitCode: exit, warnings: await this.#saidBy(dry) };
  }
  /**
   * The repositories inside this one that are at or below the paths: git add --dry-run would run git status in each, with that one's own filters
   * (GitRuns.nested).
   */
  async #nestedAt(paths: readonly string[]): Promise<string[]> {
    const all = await this.#nested(), found: string[] = [];
    if (all.length === 0) return [];
    const top = Buffer.from(await this.#prefix(), "latin1").toString();
    for (const n of all) {
      if (n === null) throw new Unlisted("this repository has another inside it whose name isn't valid UTF-8, which git add would run programs of, so nothing was changed; ask the user");
      const name = n.slice(top.length);
      if (n.startsWith(top) && paths.some(p => p === "" || p === "." || P.startsWith(name, p))) found.push(name);
    }
    if (found.length > MAX_NESTED) throw tooMany("git add");
    return found;
  }
  async #dryRunWithout(inside: readonly string[], paths: readonly string[], options: readonly string[]): ReturnType<Git["run"]> {
    const others = paths.filter(p => !inside.includes(p));
    if (others.length === 0) return { exitCode: 0, stdout: Buffer.alloc(0), stdoutCut: false, stderr: "", timedOut: false, durationMs: 0 };
    const r = await this.#git.run(false, ["add", "--dry-run", ...options, "--", ...others.map(p => ":(literal)" + p),
      ...inside.map(p => ":(exclude,literal)" + p)]);
    return { ...r, stderr: r.stderr.replaceAll(":(literal)", "") };
  }
  /** The names that the dry run has a line `add 'NAME'` or `remove 'NAME'` for. It only ever leaves a file out. */
  *#dryRunHas(names: readonly Buffer[], top: string, out: string, unread: boolean): Generator<void, Buffer[]> {
    const lines = new Set(out.split("\n")), found: Buffer[] = [];
    const says = (line: string): boolean => line.includes("\n") ? out.includes(`\n${line}\n`) : lines.has(line);
    for (const n of names) {
      yield;
      const name = `'${top}${n.toString("latin1")}'`;
      if (says("add " + name) || says("remove " + name) || unread && this.#isUnreadable(n)) found.push(n);
    }
    return found;
  }

  /** The tracked files that differ from the index; those no longer there as files go to `gone` too. */
  async #tracked(paths: readonly string[], gone: Set<string>): Promise<Buffer[]> {
    const names: Buffer[] = [];
    for (const { head, name } of await this.#raw("git add",
      ["diff-files", "-z", "--raw", "--abbrev=4", "--no-renames", "--ignore-submodules=dirty", "--relative", "--", ...paths])) {
      names.push(name);
      // The second mode is what is on disk, 000000 for nothing.
      if (head.startsWith("000000", 8)) gone.add(name.toString());
    }
    return names;
  }
  /** A --raw -z listing: ":MODE MODE HASH HASH STATUS", then the path. */
  async #raw(what: string, args: readonly string[]): Promise<{ head: string; name: Buffer }[]> {
    const t = await this.#list(what, args);
    if (t.length % 2 !== 0) throw unreadable(what);
    return Array.from({ length: t.length / 2 }, (_, i) => {
      const head = t[2 * i]!.toString("latin1");
      if (!RAW.test(head)) throw unreadable(what);
      return { head, name: t[2 * i + 1]! };
    });
  }

  /**
   * Hidden index entries that a new file would push out: a file where the entry's folder was, or the other way round. git drops such an
   * entry without a word, and lists it nowhere when it is one it doesn't compare with the disk (skip-worktree). With these in the
   * selection the new file stays out too.
   */
  async #hiddenInTheIndexAt(paths: readonly string[]): Promise<Buffer[]> {
    const at = new Set<string>(), found: Buffer[] = [], turn = pacer();
    for (const k of await this.#list("git add", ["ls-files", "-z", "-k", "--", ...paths])) {
      const f = utf8(k);
      if (f === null) continue;
      const p = f.endsWith("/") ? f.slice(0, -1) : f;
      for (const up of parents(p)) at.add(up);
      at.add(p);
    }
    for (const group of groups([...at])) for (const e of await this.#list("git add", ["ls-files", "-z", "--", ...group])) {
      await turn();
      const f = utf8(e);
      if (f !== null && this.#hidden(f) && (at.has(f) || parents(f).some(p => this.#isFile(p)))) found.push(e);
    }
    return found;
  }
  #isFile(path: string): boolean {
    try { return look(this.#at(path))?.isDirectory() === false; }
    catch { return false; }
  }
  /** The workspace's place in the repository, such as sub/, as git's bytes; empty at the top. */
  async #prefix(): Promise<string> {
    if (this.#git.top) return "";
    const r = await this.#git.run(true, ["rev-parse", "--show-prefix"]), p = r.stdout.toString("latin1");
    if (r.timedOut) throw late("git rev-parse");
    if (r.exitCode !== 0 || !p.endsWith("\n")) throw unreadable("git rev-parse");
    return p.slice(0, -1);
  }
  #isUnreadable(name: Buffer): boolean {
    const f = utf8(name);
    try {
      if (f === null || !look(this.#at(f))?.isFile()) return false;
    } catch { return false; }
    try { accessSync(this.#at(f), constants.R_OK); return false; }
    catch { return true; }
  }

  /** What git restore --staged of these paths would unstage, a file only marked to be added (add -N) too. */
  async toUnstage(paths: readonly string[]): Promise<Selection> {
    return inSlices(this.#select(await this.#list("git restore",
      ["diff", "--cached", "--name-only", "-z", "--ita-visible-in-index", "--no-renames", "--no-ext-diff", "--relative", "--", ...paths])));
  }

  /**
   * What git restore of these paths would change. git replaces whatever stands at a file's place: it removes a folder there with all it
   * holds, and a file or link where a folder of the path should be. Those are left out, as are files where a link would come, since /undo
   * saves plain files only. A deleted link comes back: nothing is lost.
   */
  async toRestore(paths: readonly string[], { maxFiles, maxBytes, changedSince }: RestoreLimits): Promise<Selection> {
    const names: Buffer[] = [], links = new Set<string>(), turn = pacer();
    for (const { head, name } of await this.#raw("git restore",
      ["diff", "--raw", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=all", "--relative", "--", ...paths])) {
      // Marked to be added later (git add -N): git holds no text of it to restore.
      if (head[head.lastIndexOf(" ") + 1] === "A") continue;
      names.push(name);
      if (head.startsWith(":120000")) links.add(name.toString());
    }
    const all = await inSlices(this.#select(names)), files: string[] = [], inTheWay: string[] = [], changed: string[] = [], tooBig: string[] = [],
      back: string[] = [];
    for (const f of all.files) {
      await turn();
      const link = links.has(f);
      if (!this.#plainOrGone(f) || link && F.isThere(this.#at(f))) { inTheWay.push(f); continue; }
      if (await changedSince(f)) { changed.push(f); continue; }
      if (link) back.push(f);
      files.push(f);
      if (this.#size(f) > maxBytes) tooBig.push(f);
    }
    if (files.length > maxFiles)
      throw new OperationException(`restoring ${paths.join(" ")} would change ${files.length} files, and /undo saves at most ${maxFiles}`
        + " a call; name smaller folders, or ask the user to restore them");
    return { ...all, files, inTheWay, changed, tooBig, links: back };
  }

  *#select(names: readonly Buffer[]): Generator<void, Selection> {
    const seen = new Set<string>(), hidden = new Set<string>(), unnamed = new Set<string>();
    for (const n of names) {
      yield;
      const p = utf8(n);
      if (p === null) { unnamed.add(n.toString("latin1")); continue; }
      // A repository inside this one is listed as "folder/"; git records only its commit.
      const f = p.endsWith("/") ? p.slice(0, -1) : p;
      (this.#hidden(f) ? hidden : seen).add(f);
    }
    // Where a file became a folder or the other way round, staging or unstaging one changes the other too. So a visible file that lies above
    // or below a hidden one stays with it.
    const above = new Set([...hidden].flatMap(parents)), files: string[] = [], beside: string[] = [];
    for (const f of seen) {
      yield;
      (above.has(f) || parents(f).some(p => hidden.has(p)) ? beside : files).push(f);
    }
    // A file before what its folder of the same name holds: update-index drops the one entry, then adds the others.
    files.sort();
    return { files, hidden: new Set([...hidden, ...beside]), unnamed: unnamed.size, gone: [], inTheWay: [], changed: [], tooBig: [], links: [] };
  }

  /** Whether a plain file or nothing has this path, and every folder on its way is a real one or missing. */
  #plainOrGone(file: string): boolean {
    try {
      for (const p of parents(file)) {
        const s = look(this.#at(p));
        if (s === null) return true;
        if (!s.isDirectory()) return false;
      }
      return look(this.#at(file))?.isFile() ?? true;
    } catch { return false; }
  }
  #size(file: string): number {
    try { return look(this.#at(file))?.size ?? 0; }
    catch { return 0; }
  }

  // ---- git ----

  /** Runs git with arguments that change nothing: the call's answer when git refuses, ended by `then`, such as for a path it doesn't know; else null. */
  async check(args: readonly string[], then: string): Promise<ProcessResult | null> {
    const r = await this.#git.run(true, args);
    return r.exitCode === 0 && !r.timedOut ? null : refusedWith(r.exitCode, await this.#saidBy(r) + then, r);
  }
  async #list(what: string, args: readonly string[]): Promise<Buffer[]> {
    const r = await this.#git.run(true, args);
    if (r.timedOut) throw late(what);
    if (r.exitCode !== 0) throw new Unlisted(`${what} failed: ${P.strip(await this.#saidBy(r))}`);
    if (r.stdoutCut) throw tooMany(what);
    return tokens(r.stdout, false, what);
  }
  #saidBy(r: Separate, said = r.stderr): Promise<string> { return this.#words.message(said, false, cutOff(r, said)); }
}

/** `files` in groups that each fit one command line (ProcessRunner's limits, with room to spare). */
export function groups(files: readonly string[]): string[][] {
  const out: string[][] = [];
  let bytes = Infinity;
  for (const f of files) {
    const n = Buffer.byteLength(f) + 1;
    if (bytes + n > 400_000 || out.at(-1)!.length === 2000) {
      out.push([]);
      bytes = 0;
    }
    out.at(-1)!.push(f);
    bytes += n;
  }
  return out;
}

// ---- Words ----

export const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/** What a result says about the files left out; empty when there are none. */
export function leftOut(s: Selection, done: string, user: string): string {
  const n = s.hidden.size;
  return (n === 0 ? "" : `Left out ${count(n, "file")} ${HIDDEN} (the deny list, or a credential file): not ${done}, and left as ${n === 1 ? "it is" : "they are"}`
      + `. Only the user can ${user}${n === 1 ? " it" : " them"}, with git outside JHarness.\n`)
    + (s.unnamed === 0 ? "" : `Left out ${count(s.unnamed, "file")} whose name isn't valid text here, so it can't be checked.\n`)
    + (s.inTheWay.length === 0 ? "" : `Not restored: ${names(s.inTheWay)} (a link, or something else stands in its place that git would remove and /undo couldn't`
      + " bring back). Move that away first, or ask the user.\n")
    + (s.changed.length === 0 ? "" : `Not restored: ${names(s.changed)} (someone else, perhaps the user, changed it in this turn after an edit of yours; /undo has no`
      + " copy of that). Ask the user, or restore it in a later turn.\n")
    + (s.links.length === 0 ? "" : `/undo doesn't remove ${names(s.links)}, which came back as a link.\n`);
}

const NAMES = 10, NAME_CHARS = 100;
/** Up to 10 names, comma-separated, fit to show. */
export const names = (files: readonly string[]): string => joined(files, ", ");
/** Up to 10 paths as a command line shows them, fit to show. */
export const shownArguments = (files: readonly string[]): string => joined(files, " ");
/** A name with none of the characters the questions use around names; any other is shown in double quotes. */
const PLAIN = /^[^ \t\n\v\f\r"'\\(),;:]+$/;
const joined = (files: readonly string[], between: string): string =>
  files.slice(0, NAMES).map(f => PLAIN.test(f) ? clean(f, NAME_CHARS) : `"${clean(f, NAME_CHARS)}"`).join(between)
    + (files.length > NAMES ? ` and ${files.length - NAMES} more` : "");

const ESCAPED: Readonly<Record<string, string>> = { "\n": "\\n", "\r": "\\r", "\t": "\\t", '"': '\\"', "\\": "\\\\" };
/**
 * Text the model chose, fit for a question: one line, at most `max` characters, with line breaks, escape codes and characters that reorder
 * or hide text written out, and a double quote or backslash escaped, so none of it can pass for part of the question around it.
 */
export function clean(text: string, max: number): string {
  let out = "";
  for (const c of text) {
    const code = c.codePointAt(0)!, hex = code.toString(16);
    const s = ESCAPED[c] ?? (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(c) ? code > 0xffff ? `\\u{${hex}}` : "\\u" + hex.padStart(4, "0") : c);
    if (out.length + s.length > max) return out + "…";
    out += s;
  }
  return out;
}
