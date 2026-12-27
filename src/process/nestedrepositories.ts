// Spec 229: the repositories that git's index records in folders of this one (submodules, say), and whether a name that a commit adds
// would take the place of something in one. git asks before it loses untracked files, except those in such a folder. Names are
// compared by Spelling.key, folder by folder, so the answer is the same on every system. Both lists come from git as a stream of any
// length; what is kept of them is bounded.
import { opendirSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { STEP } from "../events/slices.ts";
import { Name } from "./otherspellings.ts";

/** The most recorded repositories that are compared. */
export const MAX = 10_000;
/** The longest name read; no file system takes one near it. */
const MAX_NAME = 65_536;
const REPOSITORY = Buffer.from("160000 ");

/** A folder of the recorded ones: the first that is it, and the first that is it or in it, by their number. */
interface Folder { here: number; within: number; readonly in: Map<string | null, Folder> }
const folder = (): Folder => ({ here: Infinity, within: Infinity, in: new Map() });

export class NestedRepositories {
  #recorded: Name[] = [];
  #tree: Folder | null = null;
  tooMany = false;
  /** The first recorded repository that an added name would take the place of, or of something in it; null for none. */
  replaced: string | null = null;

  /** Takes one entry of `ls-files -s -z`: "MODE HASH STAGE", a tab and the path. */
  entry(line: Uint8Array): void {
    if (Buffer.compare(line.subarray(0, REPOSITORY.length), REPOSITORY) !== 0) return;
    if (this.#recorded.length === MAX) { this.tooMany = true; return; }
    const tab = line.indexOf(9);
    this.#recorded.push(new Name(tab < 0 ? new Uint8Array() : line.subarray(tab + 1)));
  }
  get isEmpty(): boolean { return this.#recorded.length === 0; }

  /** Forgets those whose folder below `top` has nothing to lose. */
  *keepThoseWithFiles(top: string): Generator<void, void> {
    const kept: Name[] = [];
    for (const n of this.#recorded) {
      yield;
      if (mayHoldFiles(top, n)) kept.push(n);
    }
    this.#recorded = kept;
  }

  /** Takes a path that the commit adds, or makes something else of. */
  *added(path: Uint8Array): Generator<void, void> {
    if (this.replaced !== null) return;
    this.#tree ??= this.#folders();
    // As Name.meets for each recorded one, but only those that may meet are looked at.
    const { keys } = new Name(path), open: [Folder, number][] = [[this.#tree, 0]];
    let first = Infinity, steps = 0;
    for (let at = open.pop(); at; at = open.pop()) {
      if (++steps % STEP === 0) yield;
      const [f, i] = at;
      first = Math.min(first, f.here, i === keys.length ? f.within : Infinity);
      if (i === keys.length) continue;
      const k = keys[i]!;
      if (k === null) for (const x of f.in.values()) open.push([x, i + 1]);
      else for (const x of [f.in.get(k), f.in.get(null)]) if (x) open.push([x, i + 1]);
    }
    if (first < Infinity) this.replaced = this.#recorded[first]!.shown;
  }
  #folders(): Folder {
    const top = folder();
    this.#recorded.forEach((n, i) => {
      let at = top;
      for (const k of n.keys) {
        at.within = Math.min(at.within, i);
        let next = at.in.get(k);
        if (!next) at.in.set(k, next = folder());
        at = next;
      }
      at.within = Math.min(at.within, i);
      at.here = Math.min(at.here, i);
    });
    return top;
  }
}

function mayHoldFiles(top: string, n: Name): boolean {
  if (n.keys.includes(null)) return true; // no path can be made of it
  let p: string;
  try { p = P.resolve(top, n.shown); }
  catch { return true; }
  if (!F.isRealDirectory(p)) return false;
  try {
    const d = opendirSync(p);
    try { return d.readSync() !== null; }
    finally { d.closeSync(); }
  } catch { return true; }
}

/** Splits a `-z` listing that arrives in pieces. */
export class Tokens {
  readonly #each: (name: Buffer) => Generator<void, void> | void;
  #open: Buffer = Buffer.alloc(0);
  #tooLong = false;
  constructor(each: (name: Buffer) => Generator<void, void> | void) { this.#each = each; }

  *accept(piece: Buffer): Generator<void, void> {
    if (this.#tooLong) return;
    let start = 0;
    for (let end = piece.indexOf(0); end >= 0; end = piece.indexOf(0, start)) {
      const more = this.#each(this.#open.length === 0 ? piece.subarray(start, end) : Buffer.concat([this.#open, piece.subarray(start, end)]));
      if (more) yield* more;
      yield;
      this.#open = Buffer.alloc(0);
      start = end + 1;
    }
    this.#open = Buffer.concat([this.#open, piece.subarray(start)]);
    this.#tooLong = this.#open.length > MAX_NAME;
  }
  /** Whether every name was read to its end. */
  get whole(): boolean { return !this.#tooLong && this.#open.length === 0; }
}
