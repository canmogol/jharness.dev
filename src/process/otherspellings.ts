// Spec 230: what a commit would take the place of only because the disk takes two spellings for one name: it adds a file SUB and
// keeps sub/. git's lists come one after the other, of any length: the names the commit adds, the index's entries, those with
// uncommitted changes, and the added names again. Of the first only a hash of each is kept, so a meeting there is a guess, which
// the last list settles by name and the disk by its files.
import { lstatSync, type BigIntStats } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as Spelling from "../security/spelling.ts";

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Text, or null when it isn't valid UTF-8. */
export const utf8 = (b: Uint8Array): string | null => { try { return strict.decode(b); } catch { return null; } };

/** A path of git's: as text, and the key of each of its names (Spelling.key), null for one that isn't UTF-8. */
export class Name {
  readonly shown: string;
  readonly keys: readonly (string | null)[];
  constructor(path: Uint8Array) {
    const parts: Uint8Array[] = [];
    for (let at = 0, end; at <= path.length; at = end + 1) {
      end = path.indexOf(0x2f, at);
      if (end < 0) end = path.length;
      parts.push(path.subarray(at, end));
    }
    this.shown = Buffer.from(path).toString();
    this.keys = parts.map(p => { const s = utf8(p); return s === null ? null : Spelling.key(s); });
  }
  /** Whether one of the two is the other, or a folder above it. */
  meets(other: Name): boolean {
    return this.keys.every((a, i) => {
      const b = other.keys[i];
      return a === null || b === null || b === undefined || a === b;
    });
  }
}

/** The most entries at risk that are compared. */
export const MAX_AT_RISK = 10_000;

export interface Lost {
  /** The file that would be lost. */
  readonly entry: string;
  /** It, or the folder above it, whose place is taken. */
  readonly place: string;
  /** The added name, or the folder of it, that takes the place. */
  readonly by: string;
  /** Whether the entry is in a .jharness; else it has uncommitted changes. */
  readonly project: boolean;
}
/** An index entry that would lose something. */
interface AtRisk { readonly name: Name; readonly project: boolean }
/** The spellings of one place that added names have, each with the number it came as. */
type Taken = Map<string, number>;

export class OtherSpellings {
  readonly #names = new Hashes();
  readonly #folders = new Hashes();
  #before: readonly (string | null)[] = [];
  readonly #atRisk = new Map<string, AtRisk>();
  /**
   * The keys of the entries at risk and of their folders, true for an entry's own; and what added files take the place of, and folders of added files. By key,
   * as many entries can lie in one folder that many added names spell.
   */
  readonly #places = new Map<string, boolean>();
  readonly #byFile = new Map<string, Taken>();
  readonly #byFolder = new Map<string, Taken>();
  #arrived = 0;
  /** Whether an entry may meet an added name; the changed ones aren't asked for without one. */
  meets = false;
  tooMany = false;

  /** Takes a name that the commit adds, or makes something else of. */
  added(path: Uint8Array): void {
    const { keys } = new Name(path), h = new Hash();
    if (keys.includes(null)) return; // not UTF-8: a disk that ignores spelling has no such names
    let asBefore = true;
    keys.forEach((k, i) => {
      h.next(k!);
      asBefore &&= i < this.#before.length - 1 && this.#before[i] === k;
      if (i === keys.length - 1) this.#names.add(h.value);
      else if (!asBefore) this.#folders.add(h.value);
    });
    this.#before = keys;
  }
  get isEmpty(): boolean { return this.#names.isEmpty; }
  get nothingAtRisk(): boolean { return this.#atRisk.size === 0; }

  /**
   * Takes one entry of `ls-files -v -z`: a letter, a space and the path. Any letter but H is an entry whose changes git doesn't look
   * for, so it counts as changed.
   */
  entry(line: Uint8Array): void {
    const n = new Name(line.subarray(2));
    if (!this.#mayMeet(n)) return;
    this.meets = true;
    const project = Spelling.inAnyProjectFolder(n.shown);
    if (project || line[0] !== 0x48) this.#risk(n, project);
  }
  /** Takes the name of an entry with uncommitted changes. */
  changed(path: Uint8Array): void {
    const n = new Name(path);
    if (this.#mayMeet(n)) this.#risk(n, Spelling.inAnyProjectFolder(n.shown));
  }

  #mayMeet(n: Name): boolean {
    if (n.keys.includes(null)) return false;
    const h = new Hash();
    for (const k of n.keys) {
      h.next(k!);
      if (this.#names.has(h.value)) return true;
    }
    return this.#folders.has(h.value);
  }
  #risk(name: Name, project: boolean): void {
    if (this.#atRisk.has(name.shown)) return;
    if (this.#atRisk.size === MAX_AT_RISK) {
      this.tooMany = true;
      return;
    }
    this.#atRisk.set(name.shown, { name, project });
    let key = "";
    for (const [i, k] of name.keys.entries()) {
      key += "/" + k;
      if (i === name.keys.length - 1) this.#places.set(key, true); else if (!this.#places.has(key)) this.#places.set(key, false);
    }
  }

  /** Takes the added names again, to keep those that spell the place of an entry at risk another way. */
  replacing(path: Uint8Array): void {
    const n = new Name(path), size = n.keys.length;
    if (n.keys.includes(null)) return;
    let key = "";
    for (let i = 1; i <= size; i++) {
      key += "/" + n.keys[i - 1];
      const entry = this.#places.get(key);
      if (entry === undefined) return; // nothing at risk in there
      // The added file at the entry or a folder above it, or the entry where the added file needs a folder.
      if (i < size && !entry) continue;
      const all = i === size ? this.#byFile : this.#byFolder, by = first(n.shown, i), taken = all.get(key) ?? new Map<string, number>();
      if (!taken.has(by)) all.set(key, taken.set(by, this.#arrived++));
    }
  }
  /** What takes the place of an entry or of a folder above it, in the order it came. */
  *#takes({ name }: AtRisk): Generator<void, { place: string; by: string }[]> {
    const found: { place: string; by: string; at: number }[] = [];
    let key = "";
    for (const [i, k] of name.keys.entries()) {
      key += "/" + k;
      const place = first(name.shown, i + 1);
      for (const all of [this.#byFile, ...i === name.keys.length - 1 ? [this.#byFolder] : []]) for (const [by, at] of all.get(key) ?? []) {
        yield;
        // In the same spelling git itself refuses.
        if (by !== place) found.push({ place, by, at });
      }
    }
    return found.sort((a, b) => a.at - b.at);
  }

  /**
   * The first entry below `top` that is on the disk and whose place is one with an added name's; a .jharness before the others.
   * Null for none.
   */
  *lost(top: string, same: (a: string, b: string) => boolean = samePlace): Generator<void, Lost | null> {
    const known = new Map<string, boolean>();
    for (const project of [true, false]) for (const r of this.#atRisk.values()) {
      yield;
      if (r.project !== project) continue;
      const taken = yield* this.#takes(r);
      if (taken.length === 0 || !stands(top, r.name.shown)) continue;
      for (const { place, by } of taken) {
        yield;
        // One pair of places is looked at once.
        const pair = place + "\0" + by, one = known.get(pair) ?? isSame(same, top, place, by);
        known.set(pair, one);
        if (one) return { entry: r.name.shown, place, by, project };
      }
    }
    return null;
  }
}
const first = (path: string, parts: number): string => path.split("/").slice(0, parts).join("/");
function isSame(same: (a: string, b: string) => boolean, top: string, place: string, by: string): boolean {
  try { return same(P.resolve(top, place), P.resolve(top, by)); }
  catch (e) { if (e instanceof P.InvalidPath) return true; throw e; }
}
const look = (p: string): BigIntStats => lstatSync(p, { bigint: true });

/** Whether something is at the path, through real folders only: a file in a folder's place holds nothing of it. */
function stands(top: string, path: string): boolean {
  const parts = path.split("/");
  let at = top;
  try {
    for (const [i, part] of parts.entries()) {
      at = P.resolve(at, part);
      if (!look(at).isDirectory() && i < parts.length - 1) return false;
    }
    return true;
  } catch (e) { return !F.isNotFound(e); }
}
/** Whether two paths are one file, folder or link; yes when that can't be told. */
export function samePlace(a: string, b: string): boolean {
  const above = P.parent(b);
  if (above !== null && !F.isDirectory(above) && F.isThere(above)) return false;
  try {
    const x = look(a), y = look(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch (e) { return !F.isNotFound(e); }
}

/** A hash of a path that grows by a name: two of 32 bits, as one number of 53. */
class Hash {
  #a = 0x811c9dc5;
  #b = 0x9e3779b9;
  next(key: string): void {
    for (const s of ["/", key]) for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.#a = Math.imul(this.#a ^ c, 0x01000193);
      this.#b = Math.imul(this.#b ^ c, 0x5bd1e995) ^ this.#b >>> 15;
    }
  }
  get value(): number { return (this.#a >>> 0) * 2 ** 21 + (this.#b >>> 11); }
}
/** Hashes, eight bytes each whatever the names' length. */
class Hashes {
  #all = new Float64Array(1024);
  #size = 0;
  #sorted = true;
  add(h: number): void {
    if (this.#size === this.#all.length) {
      const more = new Float64Array(2 * this.#size);
      more.set(this.#all);
      this.#all = more;
    }
    this.#all[this.#size++] = h;
    this.#sorted = false;
  }
  get isEmpty(): boolean { return this.#size === 0; }
  has(h: number): boolean {
    if (!this.#sorted) this.#all.subarray(0, this.#size).sort();
    this.#sorted = true;
    let low = 0, high = this.#size;
    while (low < high) {
      const mid = low + high >>> 1;
      if (this.#all[mid]! < h) low = mid + 1; else high = mid;
    }
    return low < this.#size && this.#all[low] === h;
  }
}
