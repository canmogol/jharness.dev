// Search without `rg` (D-027): a walk of the folder and a pattern on every line. Like rg it skips hidden files and folders, binary files and links; unlike rg
// it doesn't read .gitignore. The pattern and the glob come from the model and the files from anyone, and the host has one thread: patterns take linear time
// (events/javapattern.ts), one Meter counts the work of the whole search, whatever it is made of, and ends it with its time. Folders and files are opened one
// name at a time (events/safefs.ts), so that one swapped for a link while the search runs leads nowhere.
import * as F from "../events/files.ts";
import { glob as globOf } from "../events/glob.ts";
import { JavaPattern, PatternError, Unsupported } from "../events/javapattern.ts";
import * as P from "../events/paths.ts";
import { Folder, type Attributes, type OpenFile } from "../events/safefs.ts";
import { inSlices, Meter } from "../events/slices.ts";
import type { Current } from "../security/denylist.ts";
import type { Workspace } from "../security/workspace.ts";
import { Cancel, Interrupted } from "./cancel.ts";
import { OperationException } from "./operationexception.ts";
import {
  clip, DEFAULT_MAX, display, inBuildFolder, type GrepOptions, type Listing, type ListOptions, type Match, type Matches, type Hides, type Search,
} from "./search.ts";

export const MAX_FILE_BYTES = 10 << 20;
/** The most of a file's start that is looked at to tell whether it is binary. */
const HEAD = 8192;
/** The search's patterns are the model's, one at a time, so they may be longer than a tool file's. */
const MOST_STEPS = 10_000;
export const MAX_PATTERN = 10_000, MAX_GLOB = 500;
/** About how much work it is to open a file, and to look at a name. */
const OPENING = 2000, NAMED = 200;

/** A glob as rg takes it: without a '/', it is the file's name, in any folder; a leading '!' excludes. */
export function matcher(glob: string | null): (rel: string) => boolean {
  if (glob === null) return () => true;
  if (glob.length > MAX_GLOB) throw new OperationException(`the glob is longer than ${MAX_GLOB} characters, the most the search takes where rg isn't installed`);
  const not = glob.startsWith("!"), g = not ? glob.slice(1) : glob, m = globOf(g), byName = !g.includes("/");
  return rel => m(byName ? rel.slice(rel.lastIndexOf("/") + 1) : rel) !== not;
}

interface Walked { readonly files: string[]; readonly unread: string[] }
interface Walk { readonly dir: string; readonly glob?: string | null; readonly givenInBuildFolder?: boolean; readonly without?: ReadonlySet<string> }

/** The folder last opened below a root, as the next file is mostly in it too. */
class Opened implements Disposable {
  #at: string;
  #folder: Folder;
  constructor(readonly root: string) { [this.#at, this.#folder] = [root, Folder.open(root)]; }
  /** The folder at a path in the root, each on the way opened in the one above it. */
  folder(path: string): Folder {
    if (path === this.#at) return this.#folder;
    const below = P.startsWith(path, this.#at);
    let f = below ? this.#folder : Folder.open(this.root);
    try {
      for (const name of P.names(P.relativize(below ? this.#at : this.root, path))) {
        const next = f.folder(name);
        if (f !== this.#folder) f.close();
        f = next;
      }
    } catch (e) {
      if (f !== this.#folder) f.close();
      throw e;
    }
    this.#folder.close();
    [this.#at, this.#folder] = [path, f];
    return f;
  }
  [Symbol.dispose](): void { this.#folder.close(); }
}

export class WalkSearch implements Search {
  readonly engine = "java";
  readonly #ws: Workspace;
  readonly #timeoutMs: number;
  readonly #deny: Current;
  readonly #mounts: () => readonly string[];
  readonly #hides: Pick<Hides, "hidden">;
  constructor(ws: Workspace, timeoutMs: number, deny: Current, mounts: () => readonly string[] = () => [],
    hides: Pick<Hides, "hidden"> = { hidden: () => false }) {
    [this.#ws, this.#timeoutMs, this.#deny, this.#mounts, this.#hides] = [ws, timeoutMs, deny, mounts, hides];
  }

  /** Runs one search in slices, within its time and until the call is cancelled. */
  async #within<T>(work: (meter: Meter) => Generator<void, T>): Promise<T> {
    const end = performance.now() + this.#timeoutMs, signal = Cancel.current();
    const meter = new Meter(() => {
      if (performance.now() > end) throw new OperationException(`the search timed out after ${Math.floor(this.#timeoutMs / 1000)} s`);
    });
    try { return await inSlices(work(meter), signal); }
    catch (e) {
      if (e instanceof Unsupported) throw notTaken(e);
      throw signal?.aborted ? new Interrupted("interrupted while searching") : e;
    }
  }

  /** The folder the deny list's paths count from in a search of `dir`: the workspace, or the mount that holds it, whichever folder in it is searched. */
  #denyRoot(dir: string): string { return P.startsWith(dir, this.#ws.root) ? this.#ws.root : this.#mounts().find(m => P.startsWith(dir, m)) ?? dir; }

  *#walk({ dir, glob = null, givenInBuildFolder = false, without = new Set() }: Walk, meter: Meter): Generator<void, Walked> {
    const matches = matcher(glob), base = P.startsWith(dir, this.#ws.root) ? this.#ws.root : dir, denyRoot = this.#denyRoot(dir), files: string[] = [],
      unread: string[] = [], globSize = glob?.length ?? 0;
    // The deny list leaves nothing out below a real build folder, as no child is kept from it.
    const deny = this.#deny.now, open = givenInBuildFolder && inBuildFolder(this.#ws, deny, dir), denied = (p: string): boolean => !open
      && deny.denied(P.relativize(denyRoot, p));
    const file = (p: string, name: string): void => { if (!name.startsWith(".") && !denied(p) && matches(P.relativize(base, p))) files.push(p); };
    if (!F.isRealDirectory(dir)) {
      if (F.isFile(dir) && !F.isLink(dir)) file(dir, P.fileName(dir) ?? "");
      return { files, unread };
    }
    using opened = new Opened(denyRoot);
    const folders = [dir];
    for (let at = folders.pop(); at !== undefined; at = folders.pop()) {
      let folder: Folder, names: string[];
      if (meter.add(OPENING)) yield;
      try { folder = opened.folder(at); names = folder.names(); }
      catch { unread.push(at); continue; }
      for (const name of names) {
        if (meter.add(NAMED + (globSize * (at.length + name.length) >> 3))) yield;
        const p = P.resolve(at, name);
        let a: Attributes;
        // One that is gone, or whose name isn't valid text, which the reading then says.
        try { a = folder.attributes(name); }
        catch { if (name.includes("\ufffd")) file(p, name); continue; }
        if (a.isFile) file(p, name);
        else if (a.isFolder && !name.startsWith(".") && !without.has(name) && !denied(p)) folders.push(p);
      }
    }
    return { files: yield* sorted(files, meter), unread: yield* sorted(unread, meter) };
  }

  async listFiles(dir: string, { max = DEFAULT_MAX, ...o }: ListOptions = {}): Promise<Listing> {
    const ws = this.#ws, { hidden } = this.#hides, search = this.#walk.bind(this);
    return this.#within(function* (meter): Generator<void, Listing> {
      const { files } = yield* search({ dir, ...o }, meter), shown: string[] = [];
      // What the file policy hides besides the deny list counts for nothing, so `truncated` doesn't tell of it.
      for (const f of files) {
        if (meter.add(OPENING)) yield;
        const path = display(ws, f);
        if (hidden(path)) continue;
        if (shown.length >= max) return { files: shown, truncated: true };
        shown.push(path);
      }
      return { files: shown, truncated: false };
    });
  }
  async grep(pattern: string, at: string, { ignoreCase = false, max = DEFAULT_MAX, ...o }: GrepOptions = {}): Promise<Matches> {
    const file = F.isFile(at);
    if (!file) matcher(o.glob ?? null); // a wrong glob is told before a wrong pattern
    return this.#grep(compiled(pattern, ignoreCase), at, max, file ? null : { dir: at, ...o });
  }
  async grepOutside(pattern: string, folders: Iterable<string>, max = DEFAULT_MAX): Promise<Matches> {
    return this.#grep(compiled(pattern, false), this.#ws.root, max, { dir: this.#ws.root, without: new Set(folders) });
  }

  /** @param walk what to search below `at`, or null for the file `at` itself */
  #grep(p: JavaPattern, at: string, max: number, walk: Walk | null): Promise<Matches> {
    const ws = this.#ws, { hidden } = this.#hides, root = this.#denyRoot(walk ? at : P.parent(at) ?? at), search = this.#walk.bind(this);
    return this.#within(function* (meter): Generator<void, Matches> {
      const { files, unread } = walk ? yield* search(walk, meter) : { files: [at], unread: [] }, matches: Match[] = [],
        unsearched = unread.map(d => display(ws, d)).filter(d => !hidden(d));
      const result = (truncated: boolean): Matches => ({ matches, truncated, ...unsearched.length > 0 ? { unsearched } : {} });
      if (files.length === 0) return result(false);
      using opened = new Opened(root);
      for (const f of files) {
        const path = display(ws, f);
        let text: string | null;
        if (meter.add(OPENING)) yield;
        if (hidden(path)) continue;
        // Unreadable files are left out, as rg does with --no-messages.
        try { text = textOf(opened.folder(P.parent(f)!), P.fileName(f)!); }
        catch { unsearched.push(path); continue; }
        if (text === null) continue;
        if (meter.add(text.length >> 3)) yield;
        if (yield* inFile(p, text, path, matches, max, meter)) return result(true);
      }
      return result(false);
    });
  }
}

const notTaken = (e: Unsupported): OperationException =>
  new OperationException(`bad pattern: it uses ${e.message}, which the search doesn't take where rg isn't installed; write it another way`);
function compiled(pattern: string, ignoreCase: boolean): JavaPattern {
  if (pattern.length > MAX_PATTERN) throw new OperationException(`bad pattern: it is longer than ${MAX_PATTERN} characters, the most the search takes where rg isn't installed`);
  try { return new JavaPattern(pattern, { ignoreCase, most: MOST_STEPS }); }
  catch (e) {
    if (e instanceof PatternError) throw new OperationException("bad pattern: " + e.message);
    throw e instanceof Unsupported ? notTaken(e) : e;
  }
}
/** How many paths are put in order in one go. */
const TOGETHER = 256;
/** By the bytes of the paths, as Java compares them, which is the order of their code points. */
function* sorted(paths: readonly string[], meter: Meter): Generator<void, string[]> {
  let runs: { p: string; key: Buffer }[][] = [];
  for (let i = 0; i < paths.length; i += TOGETHER) {
    runs.push(paths.slice(i, i + TOGETHER).map(p => ({ p, key: Buffer.from(p) })).sort((a, b) => Buffer.compare(a.key, b.key)));
    if (meter.add(TOGETHER * 100)) yield;
  }
  while (runs.length > 1) {
    const next: typeof runs = [];
    for (let i = 0; i < runs.length; i += 2) {
      const a = runs[i]!, b = runs[i + 1] ?? [], both: typeof a = [];
      for (let x = 0, y = 0; x < a.length || y < b.length; ) {
        both.push(y >= b.length || x < a.length && Buffer.compare(a[x]!.key, b[y]!.key) <= 0 ? a[x++]! : b[y++]!);
        if (meter.add(10)) yield;
      }
      next.push(both);
    }
    runs = next;
  }
  return (runs[0] ?? []).map(x => x.p);
}

/** Adds the lines that match; whether there were more than `max`. */
function* inFile(p: JavaPattern, text: string, path: string, matches: Match[], max: number, meter: Meter): Generator<void, boolean> {
  // Most files hold no match of a plain text.
  if (p.literal !== null && !text.includes(p.literal)) return false;
  for (let at = 0, line = 1, nl = -1, cr = -1; at < text.length; line++) {
    if (nl < at) nl = indexOr(text, "\n", at);
    if (cr < at) cr = indexOr(text, "\r", at);
    const end = Math.min(nl, cr), s = text.slice(at, end);
    if (yield* p.finding(s, meter)) {
      if (matches.length >= max) return true;
      matches.push({ path, line, text: clip(s) });
    }
    at = end + (end === cr && nl === cr + 1 ? 2 : 1);
  }
  return false;
}
const indexOr = (text: string, c: string, from: number): number => { const i = text.indexOf(c, from); return i < 0 ? text.length : i; };

/** A file's text, null when it is binary. Throws when it can't be read, isn't a plain file (it may be another than when it was listed) or is too large. */
function textOf(folder: Folder, name: string): string | null {
  const a = folder.attributes(name);
  if (!a.isFile) throw new Error("not a file");
  using f: OpenFile = folder.forReading(name, a.key);
  const head = f.read(0, HEAD), wide = utf16(head);
  if (wide === null && head.includes(0)) return null;
  if (f.size > MAX_FILE_BYTES) throw new Error("too large");
  const bytes = head.length < HEAD ? head : f.read(0, Math.min(f.size, MAX_FILE_BYTES));
  if (wide !== null) return new TextDecoder(wide).decode(bytes);
  // rg searches a file that isn't UTF-8 too.
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return bytes.toString("latin1"); }
}
/** Told by its byte order mark. */
const utf16 = (b: Buffer): "utf-16le" | "utf-16be" | null =>
  b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : null;
