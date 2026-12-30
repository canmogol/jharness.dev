// Globs for files the agent may never read or write (D-041). A glob without '/' matches the file or folder name at any
// depth; a glob with '/' matches the path relative to the workspace or mount; a folder glob x/** also matches the folder x
// itself, at any depth. What names a folder counts for everything in it, and vault/, /vault, ./vault and **/vault are read
// as in .gitignore (D-255), except in a list made by `only`. A name is denied when the glob as written or in Unicode NFC
// matches the name as given or in NFC, so it matches whatever its normalization (spec 216). What a list denies it denies in
// any case, on every system (D-317), and what a glob denies with case kept it denies too, or [!a-z]* would no longer hide TOKENS;
// what gives something back keeps case where the file system does.
import { readdirSync } from "node:fs";
import * as F from "../events/files.ts";
import { anything, canonical, nfc, type Part, parts, Pattern, slash, type Steps, valid } from "../events/glob.ts";
import * as P from "../events/paths.ts";
import * as Spelling from "./spelling.ts";

/** Whether a workspace-relative path is a real build folder. */
export type BuildFolder = (prefix: string) => boolean;

/** Spec 206: *.bodies.jsonl, the model body log, for a workspace that holds ~/.jharness (the home folder). */
export const BUILT_IN: readonly string[] =
  [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ecdsa*", "id_ed25519*", ".git/**", "*.bodies.jsonl"];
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
 */
type Reading = "denied" | "as-written";
interface Options {
  builtIn?: boolean;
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

export class DenyList {
  /** The globs as written. */
  readonly globs: readonly string[];
  readonly #ignoreCase: boolean;
  /** The ways in which this list takes the case of names, true for ignored. */
  readonly #ways: readonly boolean[];
  readonly #reading: Reading;
  readonly #byName: Pattern[] = [];
  /** The globs with '/' as written, but for those that #named says too. */
  readonly #byPath: Pattern[] = [];
  /** What the globs' meanings name, matched against the whole path. */
  readonly #named: Pattern[] = [];
  /** The same, matching also everything in it: one match for a path and all its folders, none by itself. */
  readonly #namedWithContents: Pattern[] = [];
  readonly #bounded: ReadonlySet<string>;
  #onSpent: (() => void) | undefined;
  /** The answers that were dear, with the steps each took. */
  readonly #kept = new Map<string, { readonly answer: boolean; readonly took: number }>();
  #keptChars = 0;
  /** Each glob by itself, made when an entry of a folder is asked about. */
  readonly #single = new Map<string, DenyList>();
  /** When case is ignored, the globs with a class that leaves letters out, with case kept: without, such a class leaves out both cases of them. */
  readonly #caseKept: DenyList | null = null;
  /** The globs with '/' as written, matching also everything in what they match: for all folders above a path in one match. */
  #byPathWithContents: readonly Pattern[] | null = null;
  readonly #asWritten: { readonly parts: readonly Part[]; readonly bounded: boolean }[] = [];

  constructor(extra: readonly string[], options: Options = {}) {
    const { builtIn = true, reading = "denied", ignoreCase = reading === "denied" || READS_IGNORE_CASE, oneWay = false, bounded = [], onSpent } = options;
    this.#onSpent = onSpent;
    this.#bounded = new Set(bounded);
    this.#ignoreCase = ignoreCase;
    this.#ways = ignoreCase && !oneWay ? [false, true] : [ignoreCase];
    this.#reading = reading;
    this.globs = [...(builtIn ? BUILT_IN : []), ...extra];
    for (const written of this.globs) {
      const theirs = this.#bounded.has(written);
      // The glob as written and in NFC, when that differs; a name matching either form is denied.
      const asGiven = [written, nfc(written)];
      // When case is ignored also folded, as the names are, since APFS folds case fully (ß is ss). Most globs say the same then, and are matched once.
      const all = ignoreCase ? [...asGiven.map(plainIs), ...asGiven.map(foldGlob)] : asGiven;
      for (const g of new Map(all.map(g => [ignoreCase ? sameInAnyCase(g) : g, g])).values()) this.#compile(g, theirs);
    }
    const negated = ignoreCase && !oneWay && reading === "denied" ? this.globs.filter(g => g.includes("[!")) : [];
    if (negated.length > 0) this.#caseKept = new DenyList(negated, { builtIn: false, ignoreCase: false, bounded: negated.filter(g => this.#bounded.has(g)) });
  }
  /**
   * These globs alone, without the built-in ones, each matching only what it says as written: for what a tool may read
   * back, where the wider reading of a deny list would show more than the globs name.
   */
  static only(globs: readonly string[]): DenyList { return new DenyList(globs, { builtIn: false, reading: "as-written" }); }
  /** This list's globs so. */
  asWritten(): DenyList { return new DenyList(this.globs, { builtIn: false, reading: "as-written", bounded: [...this.#bounded], onSpent: this.#onSpent }); }

  /** This list with case kept. */
  caseKept(): DenyList { return new DenyList(this.globs, { builtIn: false, ignoreCase: false, reading: this.#reading, bounded: [...this.#bounded], onSpent: this.#onSpent }); }

  /** Whether some of its globs are a project's, which may be slow to match on purpose. */
  get bounded(): boolean { return this.#bounded.size > 0; }
  /** This list as two: the built-in globs with the user's, which a project's take nothing away from by saying the same, and the project's. */
  apart(): { readonly own: DenyList; readonly projects: DenyList } {
    const one = { builtIn: false, ignoreCase: this.#ignoreCase, reading: this.#reading }, bounded = [...this.#bounded];
    return { own: new DenyList(this.globs.filter(g => BUILT_IN.includes(g) || !this.#bounded.has(g)), one), projects: new DenyList(bounded, { ...one, bounded, onSpent: this.#onSpent }) };
  }

  /**
   * Lists for each glob: as this list reads it, and as written, each with case kept and ignored. For asking whether some glob by itself
   * denies an entry and not a folder above it. Both are asked in one way: `vault` names the link Vault/vault with case kept, and only
   * its folder without.
   */
  each(): DenyList[] {
    const one = { builtIn: false, oneWay: true, bounded: [...this.#bounded], onSpent: this.#onSpent };
    return this.#ways.flatMap(ignoreCase => this.globs.flatMap(g => [new DenyList([g], { ...one, ignoreCase, reading: this.#reading }),
      new DenyList([g], { ...one, ignoreCase, reading: "as-written" })]));
  }

  /** Whether one of `lists`, as `each` gives them, denies the entry and no folder above it; yes when that takes too long to say. */
  static byItself(lists: readonly DenyList[], entry: string): boolean {
    return [false, true].some(ignoreCase => {
      const steps = { left: PATH_STEPS };
      return lists.some(one => {
        if (one.#ignoreCase !== ignoreCase || !one.#entry(entry, steps)) return false;
        for (let up = P.parent(entry); up !== null; up = P.parent(up)) if (one.#entry(up, steps)) return false;
        return true;
      }) || steps.left < 0;
    });
  }

  #compile(g: string, bounded: boolean): void {
    const pattern = (ps: readonly Part[]): Pattern => new Pattern(ps, this.#ignoreCase, bounded), re = (x: string): Pattern => pattern(parts(x));
    const m = re(g), meaning = meaningOf(g), read = this.#reading === "denied" && meaning.name !== "";
    // A folder glob also applies below nested folders, e.g. sub/.git/config.
    const plain = plainSlashes(g), also = plain.endsWith("/**") ? [plain.slice(0, -3), "**/" + plain, "**/" + plain.slice(0, -3)] : [], more = also.map(re);
    if (!g.includes("/")) this.#byName.push(m);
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
    if (!this.#denies(path, first) && !(inWorkspace && this.#denies(full, first))) return false;
    for (const ignoreCase of this.#ways) {
      const steps = this.#steps(), room = { choices: MAX_CHOICES, chars: MAX_CHOICE_CHARS };
      for (const written of this.globs) {
        yield;
        const key = `${ignoreCase} ${written}`;
        let one = this.#single.get(key);
        if (one === undefined) this.#single.set(key, one = this.#alone(written, ignoreCase));
        if (!meaningOf(written).anchored && one.#denies(path, steps)) return true;
        if (inWorkspace && one.#denies(full, steps) && (yield* this.#namesWithin(folder, full, written, ignoreCase, room, steps))) return true;
      }
    }
    return false;
  }
  #alone(glob: string, ignoreCase: boolean, as = glob): DenyList {
    return new DenyList([as], { builtIn: false, ignoreCase, oneWay: true, reading: this.#reading, bounded: this.#bounded.has(glob) ? [as] : [], onSpent: this.#onSpent });
  }
  /**
   * Whether one of the glob's choices that doesn't name the folder as a whole denies the entry. Nothing of them is kept: a list may have thousands, and they
   * are asked about only for an entry that the glob denies.
   */
  *#namesWithin(folder: string, full: string, written: string, ignoreCase: boolean, room: Room, steps: Steps | null): Generator<void, boolean> {
    const m = meaningOf(written), choices = alternatives(m.name, room);
    if (choices === null) return true;
    for (const name of choices) {
      yield;
      const top = withoutAnyNames(name);
      if (top !== "" && this.#alone(written, ignoreCase, withName(m, name)).#denies(full, steps)
        && !this.#alone(written, ignoreCase, withName(m, top)).#denies(folder, steps)) return true;
    }
    return false;
  }
  #steps(): Steps | null { return this.#bounded.size === 0 ? null : { left: PATH_STEPS }; }
  /** What `work` says of the path, from last time when that was dear. Only what starts with all steps is kept, so an answer doesn't hang on what was asked before. */
  #once(kind: string, path: string, steps: Steps | null, work: () => boolean): boolean {
    if (steps === null || steps.left !== PATH_STEPS) return work();
    const key = kind + path, known = this.#kept.get(key);
    if (known !== undefined) { steps.left -= known.took; return known.answer; }
    const answer = work(), took = PATH_STEPS - steps.left;
    if (took < DEAR) return answer;
    if ((this.#keptChars += key.length) > MAX_KEPT_CHARS) { this.#kept.clear(); this.#keptChars = key.length; }
    this.#kept.set(key, { answer, took });
    return answer;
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
   */
  ripgrepGlobs(mount: string | null = null): string[] {
    return this.globs.flatMap(written => {
      const m = meaningOf(written);
      if (m.name === "") return [];
      const glob = m.name === "**" ? m.name : mount !== null && !m.everyLevel ? "/" + mount.replace(/[\\*?[\]{}!]/g, "\\$&") + "/" + m.name
        : !m.marked && !(mount !== null && written.includes("/")) ? written : withName(m, m.name);
      const classes = glob.match(/\\[^]|\[[^\]]*\]/g)?.filter(c => c.startsWith("[")).join("") ?? "";
      return [...new Set([glob, ...["NFC", "NFD"].filter(form => classes.normalize(form) === classes).map(form => glob.normalize(form))])];
    });
  }

  /**
   * The forms of a name or path that every pattern is matched against: as given and in NFC, as each glob is compiled as
   * written and in NFC. Both count, as NFC lengthens some characters (U+0958 becomes two), so a '?' or a class written with
   * one still matches the name as written. When case is ignored, the folded forms of both count too. No form joins anything
   * across a '/', so a path's forms hold those of each name in it.
   */
  #forms(name: string): string[] {
    // Most names have one form, and a walk asks about each file of the workspace.
    if (this.#ignoreCase && /^[\0-\x7f]*$/.test(name)) return [name.toLowerCase()];
    const n = nfc(name), given = n === name ? [name] : [name, n];
    return this.#ignoreCase ? [...new Set([...given, ...given.map(fold)].map(f => canonical(plainI(f))))] : given;
  }

  /**
   * Spec 177: for a walk that stops at denied folders, whether this entry is denied, given that its parent folders aren't:
   * its whole path against the path globs, and only its own name against the name globs.
   */
  deniedEntry(relative: string): boolean { return this.#entry(relative, this.#steps()); }
  #entry(relative: string, steps: Steps | null): boolean { return this.#once("entry ", relative, steps, () => this.#asEntry(relative, steps)); }
  #asEntry(relative: string, steps: Steps | null): boolean {
    const path = P.of(relative), name = P.fileName(path);
    if (name === null) return false;
    const forms = this.#forms(path);
    return this.#unless(steps, this.#deniedOnWindows(relative, steps) || any(this.#byName, this.#forms(name), steps) || any(this.#byPath, forms, steps)
      || any(this.#named, forms, steps) || this.#caseKept !== null && this.#caseKept.#entry(relative, steps));
  }
  /** The answer, or when the steps ran out the one that shows less. */
  #unless(steps: Steps | null, answer: boolean): boolean {
    if (steps === null || steps.left >= 0) return answer;
    this.#onSpent?.();
    this.#onSpent = undefined;
    return this.#reading === "denied";
  }

  /**
   * Whether the name is denied with its '\\' read as '/'. An archive made on Windows and unpacked here can leave a file named
   * secrets\\prod.key, which a rule for secrets/** has to cover. Only a deny list reads more into a name than it says. One that starts
   * so is still a path in the folder, not one from the disk's top.
   */
  #deniedOnWindows(relative: string, steps: Steps | null): boolean {
    return this.#reading === "denied" && relative.includes("\\") && this.#denies(asPath(relative), steps);
  }

  /** @param relative path relative to the workspace or mount root, '/'-separated */
  denied(relative: string): boolean { return this.#denies(relative, this.#steps()); }
  #denies(relative: string, steps: Steps | null): boolean { return this.#once("path ", relative, steps, () => this.#asPath(relative, steps)); }
  #asPath(relative: string, steps: Steps | null): boolean {
    if (relative === "" || relative === ".") return false;
    // Not a path any file system holds: denied rather than matched.
    if (relative.includes("\0") || !relative.isWellFormed()) return true;
    if (this.#deniedOnWindows(relative, steps)) return true;
    const p = P.of(relative), forms = this.#forms(p);
    // An absolute path has no folders from the workspace's top, so only its whole form counts.
    return this.#unless(steps, any(this.#byPath, forms, steps) || any(P.isAbsolute(p) ? this.#named : this.#namedWithContents, forms, steps)
      || forms.some(f => any(this.#byName, P.names(f), steps)) || this.#caseKept !== null && this.#caseKept.#denies(relative, steps));
  }

  /**
   * Spec 213 (D-249): as `denied` for a workspace path, except below a build folder. When a folder named exactly
   * node_modules or target lies above the entry, and `buildFolder` says that path is a real folder of that name, the entry
   * is denied only when that folder, or a folder above it, is. The first folder that is one counts. A path with '.', '..' or
   * an empty part in it gets no exemption. `buildFolder` is asked only when the answer can change.
   */
  deniedInWorkspace(relative: string, buildFolder: BuildFolder): boolean {
    if (relative === "" || relative === ".") return false;
    const parts = relative.split("/"), steps = this.#steps(), plain = this.#denies(relative, steps);
    if (parts.some(odd)) return plain;
    // A deny list denies whatever a denied folder holds, so there the folders need no second look.
    if (!plain && (this.#reading === "denied" || !this.#folderAboveDenied(parts, parts.length - 1, steps))) return false;
    const at = buildFolderAt(parts, parts.length - 1, buildFolder);
    return at < 0 ? plain : this.#folderAboveDenied(parts, at + 1, steps);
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
    return at >= 0 && !this.#folderAboveDenied(parts, at + 1, this.#steps());
  }

  /**
   * Whether one of the first `end` folders, each with the ones above it, is denied. Not asked one after the other, as a path may have
   * thousands: the last one is matched once, by the globs that also match everything in what they match.
   */
  #folderAboveDenied(parts: readonly string[], end: number, steps: Steps | null): boolean {
    const last = parts.slice(0, end).join("/");
    if (last === "") return false;
    if (last.includes("\0") || !last.isWellFormed()) return true;
    this.#byPathWithContents ??= this.#asWritten.map(({ parts, bounded }) => new Pattern([...parts, CONTENTS], this.#ignoreCase, bounded));
    return [last, ...this.#reading === "denied" && last.includes("\\") && asPath(last) !== "" ? [P.of(asPath(last))] : []].some(p => {
      const forms = this.#forms(p);
      return any(this.#byPathWithContents!, forms, steps) || any(this.#namedWithContents, forms, steps) || forms.some(f => any(this.#byName, P.names(f), steps));
    }) || this.#caseKept !== null && this.#caseKept.#folderAboveDenied(parts, end, steps);
  }
}

/** A name with '\\' in it as the path that it was on Windows. */
const asPath = (relative: string): string => relative.replaceAll("\\", "/").replace(/^\/+/, "");
const odd = (part: string): boolean => part === "" || part === "." || part === "..";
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
