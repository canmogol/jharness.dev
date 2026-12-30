// What git and a server print reaches the agent, so it is checked for the names of files that the file policy hides. git words its messages in many ways and a
// server in any, so nothing here goes by a list of messages: every stretch of a line that could be a name is one (spec 255).
import { lstatSync } from "node:fs";
import { utf8 as bytes } from "../events/json.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import type { NameChecks } from "./namechecks.ts";
import { OperationException } from "./operationexception.ts";
import type { Separate } from "./runner.ts";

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

export function* withoutNames(text: string, cutStart: boolean, cutEnd: boolean, checks: NameChecks, given: readonly string[],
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
