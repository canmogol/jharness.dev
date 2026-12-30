// Globs for files the agent may never read or write (D-041). A glob without '/' matches the file or folder name at any
// depth; a glob with '/' matches the path relative to the workspace or mount; a folder glob x/** also matches the folder x
// itself, at any depth. What names a folder counts for everything in it, and vault/, /vault, ./vault and **/vault are read
// as in .gitignore (D-255), except in a list made by `only`. A name is denied when the glob as written or in Unicode NFC
// matches the name as given or in NFC, so it matches whatever its normalization (spec 216). What a list denies it denies in
// any case, on every system (D-317), and what a glob denies with case kept it denies too, or [!a-z]* would no longer hide TOKENS;
// what gives something back keeps case where the file system does.
//
// Since D-318 the list is the user's to change (protectedfiles.ts): its lines come in an order, and one with a "!" opens again what lines before it protect. A
// path is asked about from the top down, and what one of its folders is denied for stays denied. What is FIXED and what files.deny names no line opens.
import { readdirSync } from "node:fs";
import * as F from "../events/files.ts";
import { anything, canonical, nfc, type Part, parts, Pattern, slash, type Steps, valid } from "../events/glob.ts";
import * as P from "../events/paths.ts";
import { atOnce } from "../events/slices.ts";
import { type Line, SHIPPED, withoutTop } from "./protectedfiles.ts";
import * as Spelling from "./spelling.ts";

/** Whether a workspace-relative path is a real build folder. */
export type BuildFolder = (prefix: string) => boolean;

/** What no file of the user's opens. Spec 206: *.bodies.jsonl, the model body log, for a workspace that holds ~/.jharness (the home folder). */
export const FIXED: readonly string[] = [".git/**", "*.bodies.jsonl"];
/**
 * Spec 213 (D-249): build and dependency folders, by exact name, whose contents the deny list leaves alone inside the
 * workspace: builds and package managers delete and recreate them.
 */
export const BUILD_FOLDERS: readonly string[] = ["node_modules", "target"];
/** Whether a list that gives something back ignores case: on macOS, whose file system does. Elsewhere .ENV is another file than .env. */
export const READS_IGNORE_CASE = process.platform === "darwin";

/**
 * How a list reads its globs. "denied": one with '/' that names a folder counts for everything in it, and the marks are read
 * as in .gitignore. "as-written", for what may be read back: each matches only what it says, since more would show more.
 * "exception", for a line that opens: narrower still, as x/** is from the top only; but a leading / or ./ says from the top, as in a line that protects.
 */
type Reading = "denied" | "as-written" | "exception";
interface Options {
  /** Whether FIXED counts, and without `lines` the shipped ones. */
  builtIn?: boolean;
  /** The lines of the user's files of protected files, in their order. */
  lines?: readonly Line[];
  ignoreCase?: boolean;
  /** Whether that one way alone counts, as for a question about an entry and the folders above it, which must be asked in the same. */
  oneWay?: boolean;
  reading?: Reading;
  /** Those of the globs that aren't the user's: matching a path against them is given up after PATH_STEPS. */
  bounded?: readonly string[];
  /** Called when a first path takes more. */
  onSpent?: (() => void) | undefined;
}
/**
 * The steps that all bounded globs together may take for one path. One that needs more is denied, and isn't read back: a project's list is asked about every
 * path before anyone trusts the project, and the host has one thread. 500 ordinary globs took 15,000 steps at most for paths of 12 folders with
 * their own words in them; all of these steps take some 6 ms.
 */
const PATH_STEPS = 100_000;
/** An answer that took this many steps is kept, as each call asks about the same paths again; so many characters of paths are, some 10 MB. */
const DEAR = 1000, MAX_KEPT_CHARS = 5_000_000;

/**
 * The one meaning of a deny glob, whatever marks it is written with: `name`, at every level or from the top of the workspace
 * or mount only, with everything in it. A leading / or ./ says from the top, a leading double star and / every level. Without a mark a
 * glob with no '/' counts at every level, one with a '/' from the top, and a folder glob x/** at every level. A trailing /
 * or /** changes nothing else; a file of that name is denied too, so the answer doesn't depend on what is on disk.
 */
interface Meaning {
  /** The glob without those marks; empty when it names nothing (/, ./, .). */
  readonly name: string;
  readonly everyLevel: boolean;
  /** Whether it was written with one that rg would read otherwise. */
  readonly marked: boolean;
  /** Whether it was written with a mark that says from the top, and none that says every level. */
  readonly anchored: boolean;
}
/** "\/" is a '/' like any other; every other escape stays. */
const plainSlashes = (glob: string): string => glob.replace(/\\([^])/g, (all, next: string) => next === "/" ? "/" : all);
function meaningOf(written: string): Meaning {
  let g = P.withoutSlashes(plainSlashes(written));
  let top = false, every = false;
  for (;;) {
    if (g.startsWith("**/")) { g = g.slice(3); every = true; }
    else if (g.startsWith("/") || g.startsWith("./")) { g = g.slice(g.indexOf("/") + 1); top = true; }
    else break;
  }
  const marked = g !== written, folder = g.endsWith("/**");
  if (folder) g = g.slice(0, -3);
  return { name: g === "." ? "" : g, everyLevel: every || !top && (folder || !g.includes("/")), marked, anchored: top && !every };
}
/** The meaning for another name, as a glob. */
const withName = (m: Meaning, name: string): string => (m.everyLevel ? "**/" : "/") + name;
/** Whether the meaning holds all that `written` matches as written: it is the plain name, or the name at every level. */
const says = (m: Meaning, written: string): boolean => written === m.name || m.everyLevel && written === "**/" + m.name;

/** Case folded fully, as APFS compares names, without the characters HFS+ ignores in one. */
const fold = (s: string): string => Spelling.fold(Spelling.withoutIgnored(s));
/**
 * `fold` of a valid glob, which is a valid glob again. Folding all of it can break one: the range of a class is turned around ([_-a]), or a character it leaves
 * out was escaped or stood before the end of a group. Then the parts between the characters of the syntax are folded one by one, and such a class stays as
 * written: it matches in any case anyway.
 */
function foldGlob(glob: string): string {
  const all = fold(glob);
  if (valid(all)) return all;
  return glob.replace(/\\([^])|\[[^\]]*\]|[^\\[{},*?/]+/gu, (part: string, escaped?: string) => {
    if (escaped !== undefined) return [...fold(escaped)].map(c => "\\" + c).join("");
    const folded = fold(part);
    return part.startsWith("[") && !valid(folded) ? part : folded;
  });
}
/** As Java compares: the Turkish İ and ı are an i too, which Unicode's simple folding leaves out. */
const plainI = (s: string): string => s.replace(/[\u0130\u0131]/g, "i");
/** The same of a glob, but for its classes, where it would move the end of a range: a Pattern that ignores case has an i there for all of them. */
const plainIs = (glob: string): string => glob.replace(/\\[^]|\[[^\]]*\]|[\u0130\u0131]/g, m => m.startsWith("[") ? m : plainI(m));
/**
 * One text for globs that a Pattern which ignores case reads alike. The range of a class can hold others when its ends change case,
 * so such a glob is like no other.
 */
const sameInAnyCase = (glob: string): string => /\[[^\]]*-/.test(glob) ? glob : canonical(glob);
function any(patterns: readonly Pattern[], forms: readonly string[], steps: Steps | null): boolean {
  for (const m of patterns) for (const f of forms) if (m.matches(f, steps)) return true;
  return false;
}
/** In any folder, and with everything in it. */
const BELOW: Part = { either: [[anything, slash], []] }, CONTENTS: Part = { either: [[slash, anything], []] };

/** A glob without its last parts that hold no character of a name: only stars, and dots between stars. */
function withoutAnyNames(glob: string): string {
  let g = glob;
  while (/^$|^\*$|^\*[*.]*\*$/.test(g.slice(g.lastIndexOf("/") + 1)) && g !== "") g = g.slice(0, Math.max(g.lastIndexOf("/"), 0));
  return g;
}
/** The most choices in braces that are asked one by one for one entry, over all globs, and the most characters they may have together. */
const MAX_CHOICES = 1000, MAX_CHOICE_CHARS = 50_000;
interface Room { choices: number; chars: number }
/**
 * A valid glob without its braces: one for each choice. Null when there is no room for them: each group multiplies them, and a
 * project's list is read before the user trusts the project.
 */
function alternatives(glob: string, room: Room): string[] | null {
  let out = [""], before: string[] | null = null, done: string[] = [];
  for (let i = 0, end: number; i < glob.length; i = end) {
    const c = glob[i];
    end = c === "\\" ? i + 2 : c === "[" ? glob.indexOf("]", i) + 1 : i + 1;
    if (c === "{") before = out;
    else if (before && c === ",") {
      done = [...done, ...out];
      if (done.length > room.choices) return null;
      out = before;
    } else if (before && c === "}") {
      out = [...done, ...out];
      [done, before] = [[], null];
    } else {
      // None is longer than what was read of the glob.
      if ((done.length + out.length) * end > room.chars) return null;
      const part = glob.slice(i, end);
      out = out.map(o => o + part);
    }
  }
  room.choices -= out.length;
  room.chars -= out.reduce((n, o) => n + o.length, 0);
  return room.choices < 0 ? null : out;
}

/**
 * What is asked of a path: whether it is named as an entry of a folder, whatever that folder is; whether it or a folder above it is; or that of a folder, with
 * all that a glob as written says of what lies in one.
 */
type Kind = "entry" | "path" | "folders";
/** A path that several globs are asked about, with the forms of it that they need, each worked out once. */
class Asked {
  #path: string | null = null;
  #name: string | null = null;
  #forms: readonly string[] | null = null;
  #nameForms: readonly string[] | null = null;
  #names: readonly string[] | null = null;
  /** @param clean whether `given` has no '/' too many */
  constructor(readonly given: string, readonly ignoreCase: boolean, readonly clean = false) {}
  get path(): string { return this.#path ??= this.clean ? this.given : P.of(this.given); }
  /** The last name; empty for the path "/". */
  get name(): string { return this.#name ??= this.clean ? this.given.slice(this.given.lastIndexOf("/") + 1) : P.fileName(this.path) ?? ""; }
  get forms(): readonly string[] { return this.#forms ??= formsOf(this.path, this.ignoreCase); }
  get nameForms(): readonly string[] { return this.#nameForms ??= formsOf(this.name, this.ignoreCase); }
  /** The names in all forms of the path. */
  get names(): readonly string[] { return this.#names ??= this.forms.length === 1 ? P.names(this.forms[0]!) : this.forms.flatMap(P.names); }
}
/**
 * The forms of a name or path that every pattern is matched against: as given and in NFC, as each glob is compiled as
 * written and in NFC. Both count, as NFC lengthens some characters (U+0958 becomes two), so a '?' or a class written with
 * one still matches the name as written. When case is ignored, the folded forms of both count too. No form joins anything
 * across a '/', so a path's forms hold those of each name in it.
 */
function formsOf(name: string, ignoreCase: boolean): readonly string[] {
  // Most names have one form, and a walk asks about each file of the workspace.
  if (ignoreCase && /^[\0-\x7f]*$/.test(name)) return [name.toLowerCase()];
  const n = nfc(name), given = n === name ? [name] : [name, n];
  return ignoreCase ? [...new Set([...given, ...given.map(fold)].map(f => canonical(plainI(f))))] : given;
}

interface How { readonly ignoreCase: boolean; readonly oneWay: boolean; readonly reading: Reading }
/** How a line that opens is read. */
const EXCEPTION: How = { ignoreCase: READS_IGNORE_CASE, oneWay: false, reading: "exception" };
const NONE: ReadonlySet<string> = new Set();
/** Globs compiled together. They say what they name, and know nothing of lines that open it again nor of how else a name can be read. */
class Globs {
  readonly #how: How;
  readonly #byName: Pattern[] = [];
  /** The globs with '/' as written, but for those that #named says too. */
  readonly #byPath: Pattern[] = [];
  /** What the globs' meanings name, matched against the whole path. */
  readonly #named: Pattern[] = [];
  /** The same, matching also everything in it: one match for a path and all its folders, none by itself. */
  readonly #namedWithContents: Pattern[] = [];
  /** When case is ignored, the globs with a class that leaves letters out, with case kept: without, such a class leaves out both cases of them. */
  readonly #caseKept: Globs | null = null;
  /** The globs with '/' as written, matching also everything in what they match: for all folders above a path in one match. */
  #byPathWithContents: readonly Pattern[] | null = null;
  readonly #asWritten: { readonly parts: readonly Part[]; readonly bounded: boolean }[] = [];

  constructor(globs: readonly string[], how: How, bounded = NONE) {
    this.#how = how;
    const { ignoreCase, oneWay, reading } = how;
    for (const written of globs) {
      // The glob as written and in NFC, when that differs; a name matching either form is denied.
      const asGiven = [written, nfc(written)];
      // When case is ignored also folded, as the names are, since APFS folds case fully (ß is ss). Most globs say the same then, and are matched once.
      const all = ignoreCase ? [...asGiven.map(plainIs), ...asGiven.map(foldGlob)] : asGiven;
      for (const g of new Map(all.map(g => [ignoreCase ? sameInAnyCase(g) : g, g])).values()) this.#compile(g, bounded.has(written));
    }
    const negated = ignoreCase && !oneWay && reading === "denied" ? globs.filter(g => g.includes("[!")) : [];
    if (negated.length > 0) this.#caseKept = new Globs(negated, { ...how, ignoreCase: false }, bounded);
  }
  #compile(written: string, bounded: boolean): void {
    const g = this.#how.reading === "exception" ? withoutTop(written) : written;
    const pattern = (ps: readonly Part[]): Pattern => new Pattern(ps, this.#how.ignoreCase, bounded), re = (x: string): Pattern => pattern(parts(x));
    const m = re(g), meaning = meaningOf(g), read = this.#how.reading === "denied" && meaning.name !== "";
    // A folder glob also applies below nested folders, e.g. sub/.git/config.
    const plain = plainSlashes(g), also = this.#how.reading !== "exception" && plain.endsWith("/**") ? [plain.slice(0, -3), "**/" + plain, "**/" + plain.slice(0, -3)] : [], more = also.map(re);
    if (g === written && !g.includes("/")) this.#byName.push(m);
    else if (!read || !says(meaning, g)) {
      this.#byPath.push(m, ...more);
      this.#asWritten.push(...[g, ...also].map(x => ({ parts: parts(x), bounded })));
    }
    if (!read) return;
    // What it means, on top of what it matches as written; the contents of what it names go with it.
    if (meaning.everyLevel && !meaning.name.includes("/")) {
      this.#byName.push(re(meaning.name));
      // A "**" inside a name crosses folders ("a**b" is a/x/b too), so one name at a time doesn't find it all.
      if (!meaning.name.includes("**")) return;
    }
    const named = [...meaning.everyLevel ? [BELOW] : [], ...parts(meaning.name)];
    this.#named.push(pattern(named));
    this.#namedWithContents.push(pattern([...named, CONTENTS]));
  }
  /** @param steps counted down by the globs that are bounded; below 0 the answer says nothing */
  match(kind: Kind, q: Asked, steps: Steps | null): boolean {
    return this.#match(kind, q, steps) || this.#caseKept !== null && this.#caseKept.match(kind, new Asked(q.given, false, q.clean), steps);
  }
  #match(kind: Kind, q: Asked, steps: Steps | null): boolean {
    if (kind === "entry") return this.#byName.length > 0 && any(this.#byName, q.nameForms, steps) || this.#byPath.length > 0 && any(this.#byPath, q.forms, steps)
      || this.#named.length > 0 && any(this.#named, q.forms, steps);
    if (kind === "folders") this.#byPathWithContents ??= this.#asWritten.map(({ parts, bounded }) => new Pattern([...parts, CONTENTS], this.#how.ignoreCase, bounded));
    // An absolute path has no folders from the workspace's top, so only its whole form counts.
    return any(kind === "folders" ? this.#byPathWithContents! : this.#byPath, q.forms, steps)
      || any(kind === "path" && P.isAbsolute(q.path) ? this.#named : this.#namedWithContents, q.forms, steps)
      || this.#byName.length > 0 && any(this.#byName, q.names, steps);
  }
}

/**
 * What denies a path. `line`: the line of the user's files, which can open it again, unless what it names is a `folder` above the path. `each`: it names whatever
 * lies in what it names, too, as x/** and * do, so that opening the folder alone opens nothing.
 */
export type Why = { readonly by: "fixed" | "settings" | "project" } | { readonly by: "line"; readonly line: Line; readonly folder: boolean; readonly each: boolean };
/** A name that no line means. */
const ANY = "\u0001".repeat(9);
/** A list that may be replaced by another while a session runs. Who asks it more than once for one answer keeps the one it began with. */
export interface Current { readonly now: DenyList }

interface Alone { readonly line: Line; readonly globs: Globs; readonly ignoreCase: boolean }
/** Each line alone, compiled once for each way to read it, for all lists that have it. */
const COMPILED = new WeakMap<Line, Map<string, Globs>>();
function alone(line: Line, list: How): Alone {
  const how: How = line.opens ? EXCEPTION : list, key = Object.values(how).join(), all = COMPILED.get(line) ?? new Map<string, Globs>();
  COMPILED.set(line, all);
  let globs = all.get(key);
  if (globs === undefined) all.set(key, globs = new Globs([line.glob], how));
  return { line, globs, ignoreCase: how.ignoreCase };
}
/** Those of the lines that name a path in this way. */
function naming(lines: readonly Alone[], kind: Kind, path: string): Alone[] {
  const ignored = new Asked(path, true, true), kept = new Asked(path, false, true);
  return lines.filter(l => l.globs.match(kind, l.ignoreCase ? ignored : kept, null));
}
/** The last of the lines that names an entry, whatever its folders are. */
function last(lines: readonly Alone[], entry: string): Line | null {
  const ignored = new Asked(entry, true, true), kept = new Asked(entry, false, true);
  return lines.findLast(l => l.globs.match("entry", l.ignoreCase ? ignored : kept, null))?.line ?? null;
}
/** A path's folders from the top down, and then the path. */
function* downTo(path: string): Generator<string> {
  for (let end = path.indexOf("/", 1); end > 0; end = path.indexOf("/", end + 1)) yield path.slice(0, end);
  yield path;
}

export class DenyList implements Current {
  /** The globs that deny, as written. */
  readonly globs: readonly string[];
  /** Those of them that no line opens. */
  readonly #hard: readonly string[];
  readonly #lines: readonly Line[];
  readonly #how: How;
  /** What no line opens, and what the lines protect; null when there is none. */
  readonly #always: Globs | null;
  readonly #protects: Globs | null;
  readonly #hasExceptions: boolean;
  /** All that lines open, together, when several lines protect: most paths that these name touch none of it. Made with #alone. */
  #exceptions: Globs | null = null;
  /** Each line alone, made when the first path is protected that an exception may open. */
  #alone: readonly Alone[] | null = null;
  /** What FIXED and the user's own files.deny name, made when somebody asks why. */
  #owners: readonly (readonly ["fixed" | "settings", Globs])[] | null = null;
  /** The list without its exceptions, and the globs that rg is told; made when they are asked for. */
  #closed: DenyList | null = null;
  #told: readonly string[] | null = null;
  /** The ways in which this list takes the case of names, true for ignored. */
  readonly #ways: readonly boolean[];
  readonly #bounded: ReadonlySet<string>;
  #onSpent: (() => void) | undefined;
  /** The answers that were dear, with the steps each took. */
  readonly #kept = new Map<string, { readonly answer: boolean; readonly took: number }>();
  #keptChars = 0;
  /** Each glob by itself, made when an entry of a folder is asked about. */
  readonly #single = new Map<string, DenyList>();
  constructor(extra: readonly string[], options: Options = {}) {
    const { builtIn = true, lines = builtIn ? SHIPPED : [], reading = "denied", ignoreCase = reading === "denied" || READS_IGNORE_CASE, oneWay = false, bounded = [], onSpent } = options;
    this.#onSpent = onSpent;
    this.#bounded = new Set(bounded);
    this.#ways = ignoreCase && !oneWay ? [false, true] : [ignoreCase];
    this.#how = { ignoreCase, oneWay, reading };
    this.#lines = lines;
    this.#hasExceptions = lines.some(l => l.opens);
    this.#hard = [...builtIn ? FIXED : [], ...extra];
    const protect = lines.filter(l => !l.opens), protects = protect.map(l => l.glob);
    this.globs = [...protects, ...this.#hard];
    this.#always = this.#hard.length === 0 ? null : new Globs(this.#hard, this.#how, this.#bounded);
    // Theirs are the user's, also when a project says the same.
    // One alone is what other lists have compiled of it, as there may be such a list for each line.
    this.#protects = protect.length === 0 ? null : protect.length === 1 ? alone(protect[0]!, this.#how).globs : new Globs(protects, this.#how);
  }
  /**
   * These globs alone, without the built-in ones, each matching only what it says as written: for what a tool may read
   * back, where the wider reading of a deny list would show more than the globs name.
   */
  static only(globs: readonly string[]): DenyList { return new DenyList(globs, { builtIn: false, reading: "as-written" }); }
  get now(): DenyList { return this; }
  /** The same globs and lines, asked in another way. */
  #again(o: Options): DenyList {
    return new DenyList(this.#hard, { builtIn: false, lines: this.#lines, reading: this.#how.reading, bounded: [...this.#bounded], onSpent: this.#onSpent, ...o });
  }
  /** This list's globs so. */
  asWritten(): DenyList { return this.#again({ reading: "as-written" }); }

  /** This list with case kept. */
  caseKept(): DenyList { return this.#again({ ignoreCase: false }); }

  /** Whether some of its globs are a project's, which may be slow to match on purpose. */
  get bounded(): boolean { return this.#bounded.size > 0; }
  /** This list as two: the user's lines and globs with what is fixed, which a project's take nothing away from by saying the same, and the project's. */
  apart(): { readonly own: DenyList; readonly projects: DenyList } {
    const one = { builtIn: false, ignoreCase: this.#how.ignoreCase, reading: this.#how.reading }, bounded = [...this.#bounded];
    return { own: new DenyList(this.#hard.filter(g => FIXED.includes(g) || !this.#bounded.has(g)), { ...one, lines: this.#lines }),
      projects: new DenyList(bounded, { ...one, bounded, onSpent: this.#onSpent }) };
  }
  /**
   * The globs that deny, each as a function that makes a list of it alone, or of `as` in its place, with the exceptions after it. By what each says alone an
   * exception opens what it opens of the whole: only a glob behind it, or one that no line opens, denies that still.
   */
  *#singles(): Generator<{ readonly glob: string; readonly key: string; readonly alone: (o: Options, as?: string) => DenyList }> {
    for (const [i, line] of this.#lines.entries()) if (!line.opens) {
      const after = this.#lines.slice(i + 1).filter(l => l.opens);
      yield { glob: line.glob, key: `line ${i}`, alone: (o, as = line.glob) => new DenyList([], { builtIn: false, reading: this.#how.reading, ...o, lines: [as === line.glob ? line : { ...line, glob: as }, ...after] }) };
    }
    for (const g of this.#hard)
      yield { glob: g, key: g, alone: (o, as = g) => new DenyList([as], { builtIn: false, reading: this.#how.reading, bounded: this.#bounded.has(g) ? [as] : [], onSpent: this.#onSpent, ...o }) };
  }

  /**
   * Lists for each glob: as this list reads it, and as written, each with case kept and ignored. For asking whether some glob by itself
   * denies an entry and not a folder above it. Both are asked in one way: `vault` names the link Vault/vault with case kept, and only
   * its folder without.
   */
  each(): DenyList[] { return atOnce(this.eachInTurn()); }
  /** The same with a pause after each glob, as a list may have thousands. */
  *eachInTurn(): Generator<void, DenyList[]> {
    const out: DenyList[] = [];
    for (const ignoreCase of this.#ways) for (const { alone } of this.#singles()) {
      out.push(alone({ oneWay: true, ignoreCase }), alone({ oneWay: true, ignoreCase, reading: "as-written" }));
      yield;
    }
    return out;
  }

  /** Whether one of `lists`, as `each` gives them, denies the entry and no folder above it; yes when that takes too long to say. */
  static byItself(lists: readonly DenyList[], entry: string): boolean {
    return [false, true].some(ignoreCase => {
      const steps = { left: PATH_STEPS };
      return lists.some(one => {
        if (one.#how.ignoreCase !== ignoreCase || !one.#asks("entry", entry, steps)) return false;
        for (let up = P.parent(entry); up !== null; up = P.parent(up)) if (one.#asks("entry", up, steps)) return false;
        return true;
      }) || steps.left < 0;
    });
  }

  /**
   * Whether some glob names `path`, an entry of `folder`, and not only the folder as a whole. It counts by the path in the folder,
   * unless it is anchored at the workspace's top (/release); and, when `inWorkspace`, by the path from the workspace's top. By that
   * path a glob names the folder as a whole when what follows the folder, or one above it, holds no character of a name
   * (.jharness/skills/*). Each alternative in braces is asked by itself; a glob with too many of them counts as one for the entries.
   * All of it is asked with case kept, and then without, as in `each`.
   *
   * @param folder a folder's path from the workspace's top
   */
  *namesEntry(folder: string, path: string, inWorkspace: boolean): Generator<void, boolean> {
    const full = folder + "/" + path, first = this.#steps();
    if (!this.#asks("path", path, first) && !(inWorkspace && this.#asks("path", full, first))) return false;
    for (const ignoreCase of this.#ways) {
      const steps = this.#steps(), room = { choices: MAX_CHOICES, chars: MAX_CHOICE_CHARS };
      for (const { glob, key: name, alone } of this.#singles()) {
        yield;
        const key = `${ignoreCase} ${name}`, as = (written: string): DenyList => alone({ oneWay: true, ignoreCase }, written);
        let one = this.#single.get(key);
        if (one === undefined) this.#single.set(key, one = as(glob));
        // An exception may name the entry by its path in the workspace, where file calls open it.
        if (!meaningOf(glob).anchored && one.#asks("path", path, steps) && !(inWorkspace && one.opens(full))) return true;
        if (inWorkspace && one.#asks("path", full, steps) && (yield* this.#namesWithin(folder, full, glob, as, room, steps))) return true;
      }
    }
    return false;
  }
  /**
   * Whether one of the glob's choices that doesn't name the folder as a whole denies the entry. Nothing of them is kept: a list may have thousands, and they
   * are asked about only for an entry that the glob denies.
   */
  *#namesWithin(folder: string, full: string, written: string, alone: (as: string) => DenyList, room: Room, steps: Steps | null): Generator<void, boolean> {
    const m = meaningOf(written), choices = alternatives(m.name, room);
    if (choices === null) return true;
    for (const name of choices) {
      yield;
      const top = withoutAnyNames(name);
      if (top !== "" && alone(withName(m, name)).#asks("path", full, steps) && !alone(withName(m, top)).#asks("path", folder, steps)) return true;
    }
    return false;
  }
  #steps(): Steps | null { return this.#bounded.size === 0 ? null : { left: PATH_STEPS }; }
  /** What `work` says of the path, from last time when that was dear. Only what starts with all steps is kept, so an answer doesn't hang on what was asked before. */
  #once(kind: Kind, path: string, steps: Steps | null, work: () => boolean): boolean {
    if (steps === null || steps.left !== PATH_STEPS) return work();
    const key = `${kind} ${path}`, known = this.#kept.get(key);
    if (known !== undefined) { steps.left -= known.took; return known.answer; }
    const answer = work(), took = PATH_STEPS - steps.left;
    if (took < DEAR) return answer;
    if ((this.#keptChars += key.length) > MAX_KEPT_CHARS) { this.#kept.clear(); this.#keptChars = key.length; }
    this.#kept.set(key, { answer, took });
    return answer;
  }

  /**
   * The lines that protect and of which no line behind them may open anything, as far as last names tell. What lies in a folder that a glob names no exception
   * opens, so the last name of both is what counts; where that is hard to say, the exception may.
   */
  #untouched(): string[] {
    const out: string[] = [], names: Asked[] = [];
    let any = false;
    for (const { glob, opens } of this.#lines.toReversed()) {
      if (opens) {
        const name = glob.slice(glob.lastIndexOf("/") + 1);
        if (/[\\*?[{]/.test(name)) any = true; else names.push(new Asked(name, true));
        continue;
      }
      if (any) continue;
      const { name } = meaningOf(glob), last = name.slice(name.lastIndexOf("/") + 1);
      if (names.length > 0 && (/[{}\\]/.test(name) || last.includes("**"))) continue;
      const globs = names.length === 0 || last === "" ? null : new Globs([last], { ignoreCase: true, oneWay: false, reading: "denied" });
      if (globs === null || !names.some(n => globs.match("entry", n, null))) out.push(glob);
    }
    return out.reverse();
  }

  /**
   * The globs for rg's --iglob, meaning what this list makes of them: rg would take ./vault literally and vault/ for a folder
   * only. One that names nothing is left out. rg still takes an x/** without other marks from the top only, where this list
   * matches it at every level; in a `mount`, which rg searches from the workspace, it is written so that rg finds it, and one that
   * counts from the top of the mount has the mount's path in front, with a '/' more, as rg takes one for "from the top". rg folds the
   * case of ASCII letters and compares the rest byte by byte, so each glob comes in NFC and NFD too, but for one that this changes a
   * class of: a class takes one character, so a letter in it would fall into a letter and a mark, or a range be turned around, which
   * rg refuses. What rg then finds too much the caller drops. It leaves out more than this list denies where it reads a glob in its
   * own way: a class that leaves something out also takes a '/', and a '?' takes one byte.
   *
   * rg knows an exception only as something it has to show, whatever .gitignore says and to the exclusion of all else. So a glob of which a later exception may
   * open something is left to the caller too.
   */
  ripgrepGlobs(mount: string | null = null): string[] {
    this.#told ??= [...this.#untouched(), ...this.#hard];
    return this.#told.flatMap(written => {
      const m = meaningOf(written);
      if (m.name === "") return [];
      const glob = m.name === "**" ? m.name : mount !== null && !m.everyLevel ? "/" + mount.replace(/[\\*?[\]{}!]/g, "\\$&") + "/" + m.name
        : !m.marked && !(mount !== null && written.includes("/")) ? written : withName(m, m.name);
      const classes = glob.match(/\\[^]|\[[^\]]*\]/g)?.filter(c => c.startsWith("[")).join("") ?? "";
      return [...new Set([glob, ...["NFC", "NFD"].filter(form => classes.normalize(form) === classes).map(form => glob.normalize(form))])];
    });
  }

  // ---- What decides

  /**
   * First what no line opens, asked once: it denies, and that is the end, also when the project's globs have used up their steps. Then the lines, and the
   * exceptions among them only for what the others protect. A name with a '\\' in it is denied where any reading of it is.
   */
  #asks(kind: Kind, relative: string, steps: Steps | null): boolean {
    if (kind !== "entry") {
      if (relative === "" || relative === ".") return false;
      // Not a path any file system holds: denied rather than matched.
      if (relative.includes("\0") || !relative.isWellFormed()) return true;
    }
    if (this.#decides(kind, new Asked(relative, this.#how.ignoreCase), steps)) return true;
    const read = this.#onWindows(relative);
    return read !== null && this.#decides(kind === "entry" ? "path" : kind, new Asked(read, this.#how.ignoreCase), steps);
  }
  #decides(kind: Kind, q: Asked, steps: Steps | null): boolean {
    if (kind === "entry" && q.path === "/") return false;
    const always = this.#isAlways(kind, q, steps);
    if (steps !== null && steps.left < 0) {
      this.#onSpent?.();
      this.#onSpent = undefined;
      // The answer that shows less.
      return this.#how.reading === "denied";
    }
    return always || this.#protects !== null && this.#protects.match(kind, q, null) && !(this.#hasExceptions && this.#opened(kind, q));
  }
  #isAlways(kind: Kind, q: Asked, steps: Steps | null): boolean {
    return this.#always !== null && this.#once(kind, q.given, steps, () => this.#always!.match(kind, q, steps));
  }
  /**
   * The name with its '\\' read as '/', or null. An archive made on Windows and unpacked here can leave a file named secrets\\prod.key, which a rule for
   * secrets/** has to cover. Only a deny list reads more into a name than it says. One that starts so is still a path in the folder, not one from the disk's top.
   */
  #onWindows(relative: string): string | null {
    if (this.#how.reading !== "denied" || !relative.includes("\\")) return null;
    const read = relative.replaceAll("\\", "/").replace(/^\/+/, "");
    return read === "" || read === "." ? null : read;
  }
  #eachLine(): readonly Alone[] {
    if (this.#alone !== null) return this.#alone;
    const opens = this.#lines.filter(l => l.opens);
    if (opens.length > 0 && this.#lines.length - opens.length > 1) this.#exceptions = new Globs(opens.map(l => l.glob), EXCEPTION);
    return this.#alone = this.#lines.map(l => alone(l, this.#how));
  }
  /** Whether lines open what others protect: the last that names an entry decides, and nothing is open in a folder that isn't. */
  #opened(kind: Kind, q: Asked): boolean {
    const { given } = q;
    const lines = this.#eachLine();
    // Of a path one of its folders may be what is opened.
    if (this.#exceptions?.match(kind === "entry" ? kind : "folders", EXCEPTION.ignoreCase === q.ignoreCase ? q : new Asked(given, EXCEPTION.ignoreCase), null) === false) return false;
    if (kind === "entry") return last(lines, q.path)?.opens ?? false;
    if (isOdd(given)) return false;
    // One match for each line: a path may have thousands of folders, of which few lines name any.
    const on = naming(lines, "folders", given);
    let opened = false;
    for (const p of downTo(given)) {
      const line = last(on, p);
      if (line?.opens === false) return false;
      opened ||= line !== null;
    }
    return opened;
  }

  /**
   * Spec 177: for a walk that stops at denied folders, whether this entry is denied, given that its parent folders aren't:
   * its whole path against the path globs, and only its own name against the name globs.
   */
  deniedEntry(relative: string): boolean { return this.#asks("entry", relative, this.#steps()); }
  /** @param relative path relative to the workspace or mount root, '/'-separated */
  denied(relative: string): boolean { return this.#asks("path", relative, this.#steps()); }
  /** Whether it is only for an exception that a path isn't denied. */
  opens(path: string): boolean {
    return this.#hasExceptions && !this.denied(path)
      && (this.#closed ??= this.#again({ lines: this.#lines.filter(l => !l.opens), ignoreCase: this.#how.ignoreCase, oneWay: this.#how.oneWay })).denied(path);
  }
  /**
   * `denied` of a file by its path in its definition's folder or by `full`, that in the workspace. An exception may name it by the second, where file calls open
   * it; then a line before that counts by neither.
   */
  deniedByEither(path: string, full: string): boolean {
    if (this.denied(full)) return true;
    if (!this.denied(path)) return false;
    for (const { alone } of this.#singles()) {
      const one = alone({ ignoreCase: this.#how.ignoreCase });
      if (one.denied(path) && !one.opens(full)) return true;
    }
    return false;
  }
  /** The line x/** that keeps all in a folder protected though an exception opens the folder; null when there is none. */
  keepsAllIn(folder: string): Line | null {
    const line = last(this.#eachLine(), `${folder}/${ANY}`);
    if (line === null || line.opens || !line.glob.endsWith("/**")) return null;
    // It names the files in the folder as well, so what stands before the stars says which folder it means.
    const m = meaningOf(line.glob);
    return last([alone({ ...line, glob: withName(m, m.name) }, this.#how)], folder) !== null ? line : null;
  }
  /** What denies a path, asked as `denied` is; null when nothing does. */
  why(path: string): Why | null {
    if (path.includes("\0") || !path.isWellFormed()) return null;
    const steps = this.#steps(), read = this.#onWindows(path);
    this.#owners ??= ([["fixed", this.#hard.filter(g => FIXED.includes(g))], ["settings", this.#hard.filter(g => !FIXED.includes(g) && !this.#bounded.has(g))]] as const)
      .map(([by, globs]) => [by, new Globs(globs, this.#how)] as const);
    for (const p of read === null ? [path] : [path, read]) {
      const q = new Asked(p, this.#how.ignoreCase), owner = this.#owners.find(([, globs]) => globs.match("path", q, null));
      if (owner) return { by: owner[0] };
      // So it does when its steps are used up.
      if (this.#bounded.size > 0 && this.#isAlways("path", q, steps)) return { by: "project" };
      // Such a path gets no exceptions.
      const clean = P.of(p), on = naming(this.#eachLine(), "folders", clean).filter(l => !l.line.opens || !isOdd(p));
      for (const at of downTo(clean)) {
        const line = last(on, at);
        if (line?.opens === false) return { by: "line", line, folder: at !== clean, each: last([alone(line, this.#how)], `${at}/${ANY}`) !== null };
      }
    }
    return null;
  }

  /**
   * Spec 213 (D-249): as `denied` for a workspace path, except below a build folder. When a folder named exactly
   * node_modules or target lies above the entry, and `buildFolder` says that path is a real folder of that name, the entry
   * is denied only when that folder, or a folder above it, is. The first folder that is one counts. A path with '.', '..' or
   * an empty part in it gets no exemption. `buildFolder` is asked only when the answer can change.
   */
  deniedInWorkspace(relative: string, buildFolder: BuildFolder): boolean {
    if (relative === "" || relative === ".") return false;
    const parts = relative.split("/"), steps = this.#steps(), plain = this.#asks("path", relative, steps);
    if (parts.some(odd)) return plain;
    // A deny list denies whatever a denied folder holds, so there the folders need no second look.
    if (!plain && (this.#how.reading === "denied" || !this.#asks("folders", parts.slice(0, -1).join("/"), steps))) return false;
    const at = buildFolderAt(parts, parts.length - 1, buildFolder);
    return at < 0 ? plain : this.#asks("folders", parts.slice(0, at + 1).join("/"), steps);
  }

  /**
   * Whether a workspace path is a build folder or lies in one that the deny list leaves alone: as `deniedInWorkspace`, the
   * first component named so, the path itself included, that `buildFolder` confirms, with no folder from the top down to it
   * denied. A path with '.', '..' or an empty part is in none.
   */
  inBuildFolder(relative: string, buildFolder: BuildFolder): boolean {
    if (relative === "" || relative === ".") return false;
    const parts = relative.split("/");
    if (parts.some(odd)) return false;
    const at = buildFolderAt(parts, parts.length, buildFolder);
    return at >= 0 && !this.#asks("folders", parts.slice(0, at + 1).join("/"), this.#steps());
  }

}

const odd = (part: string): boolean => part === "" || part === "." || part === "..";
const isOdd = (path: string): boolean => (path.startsWith("/") ? path.slice(1) : path).split("/").some(odd);
/** The index of the first of the first `end` parts named as a build folder that `buildFolder` confirms, or -1. */
const buildFolderAt = (parts: readonly string[], end: number, buildFolder: BuildFolder): number =>
  parts.findIndex((n, i) => i < end && BUILD_FOLDERS.includes(n) && buildFolder(parts.slice(0, i + 1).join("/")));

/**
 * Spec 213 (D-249): whether the workspace-relative `prefix` is a build folder as the OS sandbox's walk sees one: a real
 * folder, through no link from the workspace's root (a real path), whose name in its parent folder is exactly the last name
 * of `prefix`. A folder spelled in another case, on a file system that ignores case, is not one.
 */
export function isBuildFolder(root: string, prefix: string): boolean {
  let d: string;
  try { d = P.normalize(P.resolve(root, prefix)); }
  catch { return false; }
  if (d === root || !P.startsWith(d, root)) return false;
  // No link on the way from the workspace's root: the walk follows none.
  let cur = root;
  for (const part of P.names(P.relativize(root, d))) {
    cur = P.resolve(cur, part);
    if (F.isLink(cur) || !F.isThere(cur)) return false;
  }
  if (!F.isRealDirectory(d)) return false;
  // On a file system that ignores case, another spelling is found too; the folder's own listing tells them apart.
  try { return readdirSync(P.parent(d)!).includes(P.fileName(d)!); }
  catch { return false; }
}
