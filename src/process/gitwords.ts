// What git and a server print reaches the agent, so it is checked for the names of files that the file policy hides. git words its messages in many ways and a
// server in any, so nothing here goes by a list of messages: every stretch of a line that could be a name is one (spec 255).
import { lstatSync } from "node:fs";
import { utf8 as bytes } from "../events/json.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import { ASK, MAX_LOOKS, NameChecks } from "./namechecks.ts";
import { OperationException } from "./operationexception.ts";
import { FULL_OUTPUT_CHARS, type Separate } from "./runner.ts";

/** The file policy's `hidden`: whether it hides a workspace-relative path, or an absolute one outside the workspace. */
export type HidesPath = (path: string) => boolean;
/** Runs git with these arguments after the executable. */
export interface Git {
  /**
   * @param literal keeps --literal-pathspecs
   * @param work whether the call returns what this prints: no lookup of JHarness's own
   */
  run(literal: boolean, args: readonly string[], work?: boolean): Promise<Separate>;
  /** When the time these runs share ends, as performance.now(). */
  readonly deadline: number;
  /** The repository's top folder, when it is sure without asking to be the workspace (GitRuns.top). */
  readonly top?: string | null;
}

/** What stands for a file, and for a line of git's, that the agent may not see. */
export const HIDDEN = "hidden from the agent";
export const HIDDEN_LINE = "(a line about a file hidden from the agent)";
export const SOMEWHERE_HIDDEN = "a place " + HIDDEN;
/** Any character but those that end a line in Java's patterns. */
const ANY = "[^\\n\\r\\x85\\u2028\\u2029]";
const LINE_END = /[\n\r\x85\u2028\u2029]/;
/** Whose words a line has, and what kind of message it is. */
const LABELS = /^(?:(?:remote|fatal|error|warning|hint): ?)*/;
/** What stands for a line of git's that names a hidden file: whose it was, and why git failed, is still told. */
const insteadOf = (line: string): string => LABELS.exec(line)![0] + HIDDEN_LINE;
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

/** Whether a path of git's is hidden that is relative to this folder, or absolute. */
export function hidesFrom(folder: string, path: string, root: string, hidden: HidesPath): boolean {
  const rel = P.withoutSlashes(path);
  if (rel === "") return false;
  let abs: string;
  try { abs = P.normalize(P.resolve(folder, rel)); }
  catch { return true; }
  // Outside the workspace (the repository holds it): as an absolute path, and by its path in the repository, so a deny-list path
  // glob still counts.
  return hides(abs, root, hidden) || !P.startsWith(abs, root) && !P.startsWith(root, abs) && hidden(rel);
}
/** Whether a path is hidden, goes through a hidden folder, or lies in what git keeps by a hidden name. */
export const namesHidden = (path: string, root: string, hidden: HidesPath): boolean => filesNamed(path).some(f => hidesFrom(root, f, root, hidden));

/** Whether a remote's address is a path, as it is or with its escapes undone, that is hidden. One with a host names nothing of the user's. */
export function hidesAddress(address: string, root: string, hidden: HidesPath): boolean {
  // file:// is a path, and so is what follows the name of a helper of git's.
  const at = address.replace(/^(?:[\w+.-]+::)?(?:file:\/\/)?/i, "");
  if (/^[^/]*:/.test(at)) return false;
  let plain = at;
  try { plain = decodeURIComponent(at); } catch { /* it has no escapes */ }
  return [at, plain].some(p => namesHidden(p, root, hidden));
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
/** What the call itself gave, which the agent knows, so that a message may keep it. */
export interface Given {
  /** A rev, a branch, a remote's name, a host. */
  readonly words: readonly string[];
  /** The remote's address, without the .git or slash at its end. */
  readonly addresses: readonly string[];
}
const ADDRESS = /^https:\/\/[^/]+\/./;
const givenBy = (all: readonly string[]): Given => ({
  words: all.filter(g => !ADDRESS.test(g)), addresses: all.filter(g => ADDRESS.test(g)).map(a => P.withoutSlashes(a).replace(/\.git$/, "")),
});
const NOTHING_GIVEN = givenBy([]);

/** The most characters of git's words that a refusal repeats. */
export const MESSAGE_CHARS = 30_000;
/** What the agent may read of git's words in one call. */
export class GitWords {
  readonly #git: Git;
  readonly #hidden: HidesPath;
  readonly #root: string;
  readonly #given: Given;
  /** The repository's top folder, once it is known; the workspace's where there is no repository, as a name can only be the workspace's then. */
  top: string | null = null;
  /**
   * @param root the workspace's real root
   * @param given what the call itself named, such as its rev, and the remote's address: a message may keep that
   */
  constructor(git: Git, hidden: HidesPath, root: string, given: readonly string[] = []) {
    [this.#git, this.#hidden, this.#root, this.#given] = [git, hidden, root, givenBy(given)];
  }

  async #top(): Promise<string | null> {
    if ((this.top ??= this.#git.top ?? null) !== null) return this.top;
    try {
      const r = await this.#git.run(true, ["rev-parse", "--show-toplevel"]), at = r.stdout.toString().replace(/\n$/, "");
      if (r.timedOut) return null;
      if (r.exitCode === 128) this.top = this.#root;
      else if (r.exitCode === 0 && !r.stdoutCut && at !== "") this.top = P.absolute(at);
    } catch (e) { if (!(e instanceof OperationException || e instanceof P.InvalidPath)) throw e; } // out of time, say
    return this.top;
  }
  /**
   * Gives what checks this text, or a part of it, within one call's bounds: each line that names a hidden file is replaced, or left out when it only lists a
   * changed one. A line that can't be checked, within NameChecks' bounds or because git can't say where the repository is, is counted and not shown.
   *
   * @param target the branch that a switch goes to, whose files git may name too
   * @param made the new folder of a clone, from which its names count
   * @returns the check of a part, given its line from which on all may be a server's, and whether it starts or ends inside a line
   */
  async over(text: string, target: string | null = null, made: string | null = null): Promise<(part: string, servers: number, cutStart: boolean, cutEnd: boolean) => Promise<string>> {
    const top = made ?? await this.#top(), folders = [...new Set([top ?? this.#root, this.#root])];
    const checks: NameChecks = new NameChecks(p => {
      // From a workspace below the top a name is the same path twice.
      const answers = new Map<string, boolean>();
      return folders.some(f => hidesFrom(f, p, this.#root, x => {
        let hidden = answers.get(x);
        if (hidden !== undefined) return hidden;
        // An answer takes longer with each folder of the path, with its length, and for a name too long for a disk.
        checks.spend((x.length > 255 ? 7 : 1) * ASK + x.split("/").length + (x.length >> 3));
        answers.set(x, hidden = this.#hidden(x));
        return hidden;
      }));
    }, this.#git.deadline, top === null ? 0 : MAX_LOOKS);
    const judge = judging(checks, this.#given);
    let names: Names | null = null;
    return async (part, servers, cutStart, cutEnd) => {
      const words = { lines: (cutEnd ? asOneLine(part) : part).split("\n"), servers };
      await inSlices(lastFirst(words, checks, judge));
      names ??= await namesIn(this.#git, text, p => checks.hides(p), thereIn(...folders), target);
      return inSlices(withoutNames(words, cutStart, cutEnd, checks, this.#given, names, judge));
    };
  }
  /**
   * The line of a part of git's text from which on all may be a server's. It is looked for in the whole text, before anything of that is cut or replaced.
   *
   * @param at where in `all` the part starts; null when `all` is the part, and what git said before it isn't known
   */
  servers(all: string, at: number | null = 0): number {
    const remote = this.#given.addresses.length > 0;
    if (at === null && remote) return 0;
    let before = 0;
    for (let i = all.indexOf("\n"); i >= 0 && i < (at ?? 0); i = all.indexOf("\n", i + 1)) before++;
    return Math.max(0, serversFrom(all.split("\n"), remote) - before);
  }
  /**
   * The end of git's words, as a refusal may repeat them, and a line break: without the names git had listed, each of which ends in NUL. No line is cut.
   *
   * @param cutStart whether the text starts inside a line
   * @param cutEnd whether it ends inside one
   */
  async message(text: string, cutStart = false, cutEnd = false): Promise<string> {
    let from = Math.max(0, text.length - MESSAGE_CHARS), cut = from === 0 ? cutStart : text[from - 1] !== "\n";
    const listed = text.lastIndexOf("\0") + 1;
    if (listed > from) [from, cut] = [listed, false];
    const last = text.slice(from);
    if (P.isBlank(last)) return last;
    const servers = this.servers(text, cutStart ? null : from);
    const said = await (await this.over(last))(last, servers, cut, cutEnd || text.length >= FULL_OUTPUT_CHARS), shown = said.endsWith("\n") ? said : said + "\n";
    // What stands for a line can be longer than the line.
    return shown.length <= MESSAGE_CHARS ? shown : shown.slice(shown.indexOf("\n", shown.length - MESSAGE_CHARS - 1) + 1);
  }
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
const isNext = (line: string): boolean => line === "" || line.startsWith("\t") || ANOTHER.test(line) || NOT_ABOUT_FILES.test(line) || REJECTED.test(line) || fileNames(line).length > 0
  || /^ \d+ files? changed/.test(line);
const QUOTES = "'\"", MAX_NAME = 4096;

/** git's text on its way to the agent. */
interface Words {
  readonly lines: readonly string[];
  /** The line from which on all may be a server's, so that none passes for one of git's own forms. */
  readonly servers: number;
}
/** Goes through the lines in groups: `group` puts what becomes of the one that starts at `i` into `out` and gives the line after it. */
function* inGroups({ lines, servers }: Words, group: (i: number, out: string[]) => Generator<void, number>): Generator<void, Words> {
  const out: string[] = [];
  let from = Infinity;
  for (let i = 0; i < lines.length;) {
    yield;
    const start = out.length;
    i = yield* group(i, out);
    // A group that holds the server's first line is the server's.
    if (from === Infinity && i > servers) from = start;
  }
  return { lines: out, servers: from };
}
/**
 * The text with each hidden name that holds a line break replaced as a whole. git gives names as they are in lists, one a line behind a tab, and in its
 * messages, so the rest of such a name looks like a line, or a name, of its own, which no glob for the whole one matches.
 *
 * @param given names that the call gave: a message may keep them
 */
function* withoutBrokenNames(words: Words, checks: NameChecks, names: Names, given: Given): Generator<void, Words> {
  const { lines, servers } = words;
  /** A server words its messages as it likes, so there any quote that closes in one of the next lines holds a name. */
  const quotes = (i: number): boolean => {
    let open = i >= servers ? openQuote(lines[i]!, null) : null;
    for (let j = i + 1; open !== null && j < lines.length && j <= i + MAX_BREAKS; j++) if ((open = openQuote(lines[j]!, open)) === null) return true;
    return false;
  };
  return yield* inGroups(words, function* (i, out) {
    const line = lines[i]!;
    if (isListed(line)) return yield* listOf(lines, i, out, checks, names);
    if (MESSAGE.test(line) || quotes(i)) return yield* messageOf(lines, i, out, checks, names.there, given, !MESSAGE.test(line));
    out.push(line);
    return i + 1;
  });
}
/** What a server says, in lines of its own, which git may fill up with spaces. */
const SERVERS = /^remote: ?/;
/** What a server says of a file that is too large, as GitHub does: the only words in which it's certain where the name ends. */
const TOO_LARGE_FILE = /^((?:error|warning): File )((?:(?!\n(?:error|warning): )[^]){1,4096}?)( is [\d.]+ MB; this (?:exceeds|is larger than) GitHub's [^\n]*)$/gm;
/** A branch that wasn't pushed or fetched, up to the reason, which a server words. */
const REJECTED = /^( ! \[[^\]]+\] +[^ ]+(?: +-> +[^ ]+)? +\()([^]*)$/;
/** The text with what a server says freed of hidden names that go on over several of its lines, and with the reason kept where only the name has to go. */
function* withoutServersNames(words: Words, checks: NameChecks, names: Names, given: Given): Generator<void, Words> {
  const { lines } = words;
  return yield* inGroups(words, function* (i, out) {
    let end = i;
    while (end < lines.length && SERVERS.test(lines[end]!)) end++;
    if (end === i) { out.push(lines[i]!); return i + 1; }
    const told = lines.slice(i, end), said = told.map(l => l.replace(SERVERS, "").trimEnd()).join("\n");
    const named = said.replace(TOO_LARGE_FILE, (all, before: string, name: string, after: string) => filesNamed(name, checks).some(f => checks.hides(f)) ? `${before}(a file ${HIDDEN})${after}` : all);
    const shown = (yield* withoutBrokenNames({ lines: named.split("\n"), servers: 0 }, checks, names, given)).lines;
    out.push(...shown.join("\n") === said ? told : shown.map(l => "remote: " + l));
    return end;
  });
}
/**
 * A text that was cut off, with the lines at its end that may belong to one name as one line, which then isn't shown: without the rest of the name nobody can
 * say what they are.
 */
function asOneLine(text: string): string {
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
async function namesIn(git: Git, text: string, hides: HidesPath, onDisk: (name: string) => boolean, target: string | null): Promise<Names> {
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
function* listOf(lines: readonly string[], at: number, out: string[], checks: NameChecks, { there, asked }: Names): Generator<void, number> {
  /** The entries: where each starts and ends, and whether it is hidden, or null for one that is nowhere. */
  const entries: { from: number; to: number; hidden: boolean | null }[] = [];
  let i = at;
  while (isListed(lines[i])) {
    let shown = -1, hidden = -1, name = lines[i]!.slice(1);
    checks.missed = false;
    for (let j = i; ; name += "\n" + lines[j]!) {
      yield;
      if (there(name)) { if (checks.hides(name)) hidden = j; else if (shown < 0) shown = j; }
      if (++j >= lines.length || j > i + MAX_BREAKS || name.length > MAX_NAME) break;
    }
    let to = hidden >= 0 ? hidden : shown >= 0 ? shown : i;
    // Past the bounds a name only counts as hidden, and may be the start of the one that is.
    if (hidden < 0 || checks.missed) while (goesOn(lines[to + 1])) to++;
    const whole = to === hidden || to === shown;
    entries.push({ from: i, to, hidden: whole ? hidden >= 0 : null });
    i = to + 1;
  }
  for (const { from, to, hidden } of entries) {
    yield;
    if (hidden ?? (asked || to - from > MAX_BREAKS || checks.hides(lines.slice(from, to + 1).join("\n").slice(1)))) out.push(BROKEN_NAME);
    else out.push(...lines.slice(from, to + 1));
  }
  return i;
}
/** One of git's messages, from line `at`, with the lines that go on with it, or as far as its quotes go when `quoted`; gives the line after them. */
function* messageOf(lines: readonly string[], at: number, out: string[], checks: NameChecks, there: (name: string) => boolean,
  given: Given, quoted: boolean): Generator<void, number> {
  let end = at + 1, quote = openQuote(lines[at]!, null);
  // Inside quotes anything may be a line of the name, up to where they close; when they never do, up to the next message.
  while (end < lines.length && (quote !== null || !quoted && !isNext(lines[end]!))) {
    if (quote !== null && !lines.slice(end, end + MAX_BREAKS * 8).some(l => openQuote(l, quote) !== quote)) {
      while (end < lines.length && !ANOTHER.test(lines[end]!) && !(end === lines.length - 1 && lines[end] === "")) end++;
      out.push(insteadOf(lines[at]!));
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
    if (j >= end && there(name) && checks.hides(name)) end = j + 1;
  }
  const whole = lines.slice(at, end).join("\n");
  // A name in one of the lines alone is that line's matter, and so is a line too long to check.
  if (end - at > MAX_BREAKS + 1 || (whole.length > MAX_NAME ? end - at > 1 : unsure(whole, there, given)
    || end - at > 1 && (yield* mentions(whole, p => p.includes("\n") && checks.hides(p), given, false, checks)))) out.push(insteadOf(lines[at]!));
  else out.push(...lines.slice(at, end));
  return end;
}
/** The quote still open at the end of a line that starts inside `open`, or null. One opens behind what a name may stand behind, and closes before what may follow one. */
function openQuote(line: string, open: string | null): string | null {
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (open === null) { if (QUOTES.includes(c) && (i === 0 || kindAt(line, i - 1) !== NAME)) open = c; }
    else if (c === open && (i + 1 === line.length || kindAt(line, i + 1) !== NAME)) open = null;
  }
  return open;
}
/** Whether a quoted name in the message has a '?', which git also writes for a control character, and there is no such file. */
function unsure(message: string, there: (name: string) => boolean, given: Given): boolean {
  for (const [, , name] of message.matchAll(/(["'])([^"']*)(?=\1)/g)) if (name!.includes("?") && !name!.includes("://") && !given.words.includes(name!) && !there(name!)) return true;
  return /: ([^\s'"]*)$/.exec(message)?.[1]!.slice(0, -1).includes("?") === true && !message.includes("://");
}
/** Whether one of the folders, from which git may name files, has something of this name. */
const thereIn = (...folders: readonly string[]) => (name: string): boolean => folders.some(f => {
  try { return lstatSync(P.resolve(f, name), { throwIfNoEntry: false }) !== undefined; }
  catch { return false; }
});

/**
 * Lines of git's own that hold a commit's subject, a branch or a URL and no file name; they stay whatever they mention. Every other line that mentions
 * a hidden file goes: git words its messages in too many ways to list those that could.
 */
const NOT_ABOUT_FILES = new RegExp(`^(?:\\[${ANY}+ [0-9a-f]{4,64}\\] |HEAD is now at |Previous HEAD position was |On branch |Switched to |Already on |Your branch |Reset branch `
  + `|branch '|Fast-forwarded |(?:From|To) https:| [*+t=-] \\[|   [0-9a-f]+\\.\\.| \\+ [0-9a-f]+\\.\\.| \\* (?:branch|tag) |  [0-9a-f]{4,64} )${ANY}*$`);
/** Errors of git's that repeat nothing but refs and the remote's address. */
const OWN_ERROR = /^error: (?:cannot (?:lock|update) ref '|failed to push some refs to ')/;
/**
 * The line from which on all may be a server's. git repeats a server's answer, with its line breaks, in the reason for refusing the one branch that a push
 * sends, and in many errors and warnings; so in a call to a remote each of those counts, but for the two that can't. Without one a `fatal:` is git's last word.
 */
function serversFrom(lines: readonly string[], remote: boolean): number {
  const at = lines.findIndex(l => l.startsWith(" ! [remote ") || l.startsWith("fatal: ") || remote && /^(?:error|warning): /.test(l) && !OWN_ERROR.test(l));
  return at < 0 ? Infinity : remote && !lines[at]!.startsWith(" ! ") ? at : at + 1;
}
/** A file git lists under "would be overwritten by checkout:", or in the status a commit of nothing prints. */
const LISTED_LINE = new RegExp(`^\\t${ANY}+$`);

/** What the agent may read in place of a line: that line, another, or null for none. */
type Judge = (line: string, inServers: boolean) => Generator<void, string | null>;
/** Lines that list changed files go without a word when one of those is hidden; another line is replaced. What was found of a line is kept for the call. */
function judging(checks: NameChecks, given: Given): Judge {
  const judged = new Map<string, string | null>(), hides = (p: string): boolean => checks.hides(p);
  function* judge(l: string, own: boolean): Generator<void, string | null> {
    const [, ref, why] = own ? REJECTED.exec(l) ?? [] : [];
    if (why !== undefined) return !checks.fits(l) || (yield* mentions(why, hides, given, true, checks)) ? `${ref!}for a reason that names a file ${HIDDEN})` : l;
    if (own && NOT_ABOUT_FILES.test(l)) return l;
    if (!checks.fits(l)) return null;
    if (fileNames(l).length > 0) {
      if (namesHiddenFile(l, hides)) return own ? null : insteadOf(l);
      if (own) return l;
    }
    if (l === BROKEN_NAME || !(yield* mentions(l, hides, given, own, checks))) return l;
    // git refused because of this file; without a word on it the refusal would name no reason.
    return LISTED_LINE.test(l) ? BROKEN_NAME : insteadOf(l);
  }
  return function* (line, inServers) {
    // A carriage return is a server's, which draws its progress with it.
    const own = !inServers && !SERVERS.test(line) && !line.includes("\r"), key = own + line, before = judged.get(key);
    if (before !== undefined) return before;
    const now = yield* judge(line, own);
    if (!checks.missed) judged.set(key, now);
    return now;
  };
}
/** How many lines at the end of a text are looked at before all else: git ends with its reason, however much a server says before. */
const LAST = 8;
/**
 * Looks at the last lines before the names over several lines, which can use the bounds up. One that turns out to be a part of such a name is replaced
 * whatever is known of it.
 */
function* lastFirst({ lines, servers }: Words, checks: NameChecks, judge: Judge): Generator<void, void> {
  for (let i = lines.length - 1, first = Math.max(0, i - LAST); i >= first; i--) {
    checks.missed = false;
    yield* judge(lines[i]!, i >= servers);
  }
}
/** The text as the agent may read it. */
function* withoutNames(words: Words, cutStart: boolean, cutEnd: boolean, checks: NameChecks, given: Given, there: Names, judge: Judge): Generator<void, string> {
  const { lines, servers } = yield* withoutBrokenNames(yield* withoutServersNames(words, checks, there, given), checks, there, given);
  return yield* checks.lines(lines.join("\n"), cutStart, cutEnd, (l, at) => judge(l, at >= servers));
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

export function namesHiddenFile(line: string, hides: HidesPath): boolean {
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

/** What a character says of where a name starts and ends. */
const NAME = 0, /** In a name between two others, else next to it. */ EITHER = 1, /** Around names, though one may hold it. */ AROUND = 2, BLANK = 3;
type Kind = typeof NAME | typeof EITHER | typeof AROUND | typeof BLANK;
const kindOf = (c: string): Kind => /[\p{L}\p{N}\p{M}_]/u.test(c) ? NAME : "-+.@~/".includes(c) ? EITHER : c === "\t" || /\p{Z}/u.test(c) ? BLANK : AROUND;
const ASCII = Uint8Array.from({ length: 128 }, (_, i) => kindOf(String.fromCharCode(i)));
const isSecondHalf = (line: string, at: number): boolean => at > 0 && line.charCodeAt(at) >> 10 === 0x37 && line.charCodeAt(at - 1) >> 10 === 0x36;
function kindAt(line: string, at: number): Kind {
  const c = line.charCodeAt(at);
  return c < 128 ? ASCII[c] as Kind : kindOf(String.fromCodePoint(line.codePointAt(isSecondHalf(line, at) ? at - 1 : at)!));
}

/** A branch or tag by its full name, as git takes one: no part of it starts with a full stop. */
const REF = /refs\/(?:heads|remotes|tags)(?:\/(?!\.)(?:(?!\.\.)[^\s~^:?*[\\'"(),;/])+)+/g;
/** Before the branch in a link that opens a pull request. */
const PULL = "/pull/new";
interface Wall { readonly from: number; readonly to: number }
/**
 * What in a line is known to be no file's name, so that no name goes over it: the remote's address, a word of the request where git puts it by itself, and in
 * git's own words a ref. In the order of the line, none over another.
 */
function wallsIn(line: string, given: Given, own: boolean): Wall[] {
  const found: Wall[] = [];
  const each = (what: string, wall: (at: number) => Wall | null): void => {
    for (let at = line.indexOf(what); at >= 0; at = line.indexOf(what, at + what.length)) { const w = wall(at); if (w) found.push(w); }
  };
  /** Whether nothing of a name goes on here. */
  const ends = (at: number): boolean => {
    while (at < line.length && kindAt(line, at) === EITHER) at++;
    return at === line.length || kindAt(line, at) !== NAME;
  };
  for (const a of given.addresses) each(a, from => {
    let to = from + a.length;
    if (line.startsWith(".git", to) && (line[to + 4] === "/" || ends(to + 4))) to += 4;
    return line[to] !== "/" && !ends(to) ? null : { from, to: line.startsWith(PULL + "/", to) ? to + PULL.length : to };
  });
  for (const w of given.words) {
    for (const q of QUOTES) each(q + w + q, from => ({ from, to: from + w.length + 2 }));
    if (line.endsWith(": " + w) || line.endsWith(" ref " + w)) found.push({ from: line.length - w.length, to: line.length });
  }
  if (own && line.includes("refs/")) for (const m of line.matchAll(REF)) {
    const from = m.index, to = from + m[0].length;
    if ((from === 0 || kindAt(line, from - 1) >= AROUND) && ends(to)) found.push({ from, to });
  }
  let last = 0;
  return found.sort((a, b) => a.from - b.from || b.to - a.to).filter(w => w.from >= last && (last = w.to) >= 0);
}

/** The most ends tried for one start: a name holds a few of the characters at most that could end it. */
const ENDS = 24;
/** What colors a server's text. */
const COLOR = /\x1b\[[0-9;?]*[@-~]/g;
/**
 * Whether one of git's messages names a hidden file. git words them in many ways (`modified:   .env`, `open(".env")`, `file '.env' would
 * be`), so every stretch of the line that could be a name is tried, spaces inside it included: one starts and ends next to any character that a text puts
 * around names, and goes on over it as well. git's own folder doesn't count: "not a git repository" and a lock file's message name it. The folder it is in
 * does, and so do the names of the repositories and working trees that git keeps in it.
 *
 * @param own whether these are git's own words and not a server's
 * @param work counts what this takes; when that is too much, the line counts as one that names a hidden file
 */
export function* mentions(line: string, hides: HidesPath, given = NOTHING_GIVEN, own = false, work: Work = FREE): Generator<void, boolean> {
  if (!line.includes("\x1b")) return yield* mentionsPlain(line, hides, given, own, work);
  // A color can stand next to a name or in it.
  return (yield* mentionsPlain(line.replace(COLOR, " "), hides, given, own, work)) || (yield* mentionsPlain(line.replace(COLOR, ""), hides, given, own, work));
}
/** For each place in a word of the request where that ends: a stretch in it tells the agent nothing new. */
function knownIn(line: string, { words }: Given): Uint16Array {
  const known = new Uint16Array(line.length + 1);
  for (const w of words) for (let at = line.indexOf(w); at >= 0; at = line.indexOf(w, at + w.length)) for (let i = at; i < at + w.length; i++)
    known[i] = Math.max(known[i]!, at + w.length);
  return known;
}
function* mentionsPlain(line: string, hides: HidesPath, given: Given, own: boolean, work: Work): Generator<void, boolean> {
  const walls = wallsIn(line, given, own), tried = new Set<string>();
  const triesFor = (text: string, known = knownIn(text, given)) => (from: number, to: number, name = text.slice(from, to)): boolean => {
    if (to <= known[from]!) return false;
    if (!work.spend(3 + (name.length >> 6))) return true;
    return !tried.has(name) && (filesNamed(tried.add(name) && name, work).some(hides) || !work.spend(0));
  }, hidden = triesFor(line);
  for (const [quote, from, to] of quoted(line)) {
    yield;
    if (!walls.some(w => w.from < to && w.to > from) && hidden(from, to, quote === '"' ? unescaped(line.slice(from, to)) : undefined)) return true;
  }
  let from = LABELS.exec(line)![0].length, behind = false;
  for (const { from: to, to: next } of [...walls, { from: line.length, to: line.length }]) {
    if (yield* triesIn(line, from, to, behind, hidden)) return true;
    // Before a name a link has parts of its host's, such as blob/main/.
    behind = line[next] === "/";
    from = behind ? next + 1 : next;
    // A link may have the name with escapes.
    const rest = behind ? /^[^\s'"]*/.exec(line.slice(from))![0] : "";
    if (!rest.includes("%")) continue;
    const plain = rest.replace(/(?:%[0-9a-f]{2})+/gi, x => Buffer.from(x.replaceAll("%", ""), "hex").toString());
    if (yield* triesIn(plain, 0, plain.length, true, triesFor(plain))) return true;
  }
  return false;
}
/** @param link whether the stretch starts with the rest of a link to the remote, where a name may start behind any slash */
function* triesIn(line: string, from: number, to: number, link: boolean, hidden: (from: number, to: number) => boolean): Generator<void, boolean> {
  const kinds = new Uint8Array(Math.max(0, to - from)), ends: number[] = [], starts: number[] = [];
  for (let i = from; i < to; i++) kinds[i - from] = kindAt(line, i);
  const kind = (i: number): number => kinds[i - from]!;
  // A full stop or a dash ends a name only where nothing of one follows.
  for (let i = to, over = true; i > from; i--) {
    if (i < to) over = kind(i) === EITHER ? over : kind(i) !== NAME;
    if (over && kind(i - 1) !== BLANK && (i === to || !(kind(i) === EITHER && kind(i - 1) === EITHER) && !isSecondHalf(line, i))) ends.push(i);
  }
  ends.reverse();
  // Behind a dash or a slash a name starts only where one may start before it.
  for (let i = from, may = true; i < to; i++) {
    const before = i === from ? BLANK : kind(i - 1);
    if (link && (kind(i) === BLANK || QUOTES.includes(line[i]!))) link = false;
    may = link && (i === from || line[i - 1] === "/") || (before === EITHER ? may && line[i - 1] !== "." : before !== NAME);
    if (!may || kind(i) === BLANK || isSecondHalf(line, i) || before === EITHER && kind(i) === EITHER && line[i] !== ".") continue;
    starts.push(i);
    // The two sides of a diff.
    if ((line[i] === "a" || line[i] === "b") && line[i + 1] === "/" && i + 2 < to) starts.push(i + 2);
  }
  let next = 0, letter = from;
  for (const start of starts) {
    // Quotes and dots alone are no name.
    while (letter < to && (letter < start || kind(letter) !== NAME)) letter++;
    while (next < ends.length && ends[next]! <= Math.max(start, letter)) next++;
    for (let e = next; e < Math.min(ends.length, next + ENDS); e++) {
      yield;
      if (hidden(start, ends[e]!)) return true;
    }
  }
  return false;
}
/** What counts the steps that a check takes; false when it has taken all that it may (NameChecks). */
type Work = Pick<NameChecks, "spend">;
const FREE: Work = { spend: () => true };
/** What makes a path name more, or less, than itself: an empty part, or one that starts with a full stop. */
const SPECIAL = /\/[./]|^\/$|^\.(?:\.|git)?(?:\/|$)/;
/** What git keeps in its folder by names of the user's. */
const OF_OTHERS: readonly string[] = ["modules", "worktrees"];
/**
 * What a name in a message says of the user's files: itself and each folder that it goes into and leaves with `..`, or for one in git's own folder what is
 * around that, and whose folder in it that is.
 */
function filesNamed(name: string, work: Work = FREE): string[] {
  if (P.isBlank(name)) return [];
  if (!SPECIAL.test(name)) return [P.withoutSlashes(name)];
  work.spend(5);
  const root = name.startsWith("/") ? "/" : "", parts: string[] = [], files = new Set<string>();
  const reached = (): void => {
    if (!work.spend(parts.length)) return;
    const git = parts.indexOf(".git");
    files.add(root + (git < 0 ? parts : parts.slice(0, git)).join("/"));
    if (git >= 0) for (let i = git + 1; i + 1 < parts.length; i++) if (OF_OTHERS.includes(parts[i]!) && work.spend(parts.length)) {
      const inside = parts.slice(i + 1);
      files.add(inside.join("/")).add(inside.filter(x => !OF_OTHERS.includes(x)).join("/"));
    }
  };
  let into = true;
  for (const part of name.split("/")) {
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") {
      if (into) reached();
      parts.pop();
      into = false;
    } else if (part !== "" && part !== ".") { parts.push(part); into = true; }
  }
  reached();
  return [...files].filter(f => !P.isBlank(f) && f !== "/");
}
/** What stands between two quotes that follow each other, and between the first and the last of a kind, as places in the line: a name of any length. */
function quoted(line: string): (readonly [quote: string, from: number, to: number])[] {
  const out: (readonly [string, number, number])[] = [];
  for (const q of QUOTES) {
    const at: number[] = [];
    // Between git's double quotes a backslash takes the next character with it.
    for (let i = line.indexOf(q); i >= 0 && i < line.length; i++) if (line[i] === q) at.push(i); else if (q === '"' && line[i] === "\\") i++;
    for (let i = 1; i < at.length; i++) out.push([q, at[i - 1]! + 1, at[i]!]);
    if (at.length > 2) out.push([q, at[0]! + 1, at.at(-1)!]);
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
