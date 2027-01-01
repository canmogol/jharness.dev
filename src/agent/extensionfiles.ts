// The files of agents, skills, functions, commands and plugins, in the user's ~/.jharness and in a project's .jharness: how they are listed, read, changed and
// watched.
//
// A project's come from strangers, and other processes may swap them meanwhile. So its folders are opened one in the other and never through a link, and a file
// is read from the open folder that was checked, up to a limit; what isn't a plain file isn't opened. The user's own ~/.jharness may be a link (dotfiles).
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import * as F from "../events/files.ts";
import { isObject, parseInSlices, utf8, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { decode } from "../events/readtext.ts";
import { code, Folder, lookAt, type Attributes } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import { grouped } from "./javatext.ts";

export type Scope = "user" | "project";
export type Kind = "agents" | "skills" | "functions" | "commands" | "plugins" | "hooks";
/** The folder of a kind as the model and the user see it: ~/.jharness/skills/ or .jharness/skills/. */
export const shown = (scope: Scope, kind: Kind): string => `${scope === "user" ? "~/" : ""}.jharness/${kind}/`;
/** Where it is: `base` is the home or the workspace. */
export const folder = (base: string, kind: Kind): string => P.resolve(P.resolve(base, ".jharness"), kind);

const isGone = (e: unknown): boolean => code(e) === "ENOENT" || code(e) === "ENOTDIR";
/** What has the name in an open folder, or null when nothing has. */
export function look(dir: Folder, name: string): Attributes | null {
  try { return dir.attributes(name); }
  catch (e) { if (isGone(e)) return null; throw e; }
}
/**
 * Opens the folder of a kind for reading, or null when there is none. For a project neither it nor .jharness may be a link; for the user .jharness may, and
 * with `linked` the kind's own folder too.
 */
export function open(scope: Scope, base: string, kind: Kind, linked = false): Folder | null {
  const path = folder(base, kind);
  try {
    if (scope === "project") return under(base, [".jharness", kind]);
    return !linked && F.isLink(path) ? null : Folder.open(path);
  } catch (e) { if (isGone(e)) return null; throw e; }
}
/** The folder at `names` below `base`, opened one in the other; none may be a link. */
export function under(base: string, names: readonly string[]): Folder {
  let dir = Folder.open(base);
  for (const n of names) {
    try { using above = dir; dir = above.folder(n); }
    catch (e) { dir.close(); throw e; }
  }
  return dir;
}

/** The most entries of one folder that count, and the most names gone through for them: a folder may hold any number of others. */
export const MAX_ENTRIES = 10_000, MAX_NAMES = 100_000;
export interface Names {
  /** In the order of their bytes, as the original sorts paths. */
  readonly names: string[];
  /** Whether the folder wasn't read to its end. */
  readonly more: boolean;
  /** How many names were gone through. */
  readonly passed: number;
}
/** The names in a folder that `wanted` takes, until there are more than `most`, or more than `through` were gone through. */
export function* gather(dir: Folder, wanted: (name: string) => boolean, most: number, through = MAX_NAMES): Generator<void, Names> {
  const found: string[] = [];
  let passed = 0, more = false;
  for (const part of dir.parts()) {
    for (const n of part) if (wanted(n)) found.push(n);
    more = found.length > most || (passed += part.length) > through;
    if (more) break;
    yield;
  }
  // Two texts compare as their bytes do unless one has a character that UTF-16 writes in two halves.
  if (found.some(n => /[\ud800-\udfff]/.test(n))) found.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  else found.sort();
  return { names: found.slice(0, most), more, passed };
}
/** What can be an entry of each kind; the others don't count. */
export const ENTRY: Readonly<Record<Kind, RegExp>> = {
  hooks: /\.js$/, agents: /^[a-z0-9][a-z0-9-]{0,39}$/, skills: /^[^.]/, functions: /\.js$/, commands: /^[^\n\r\u0085\u2028\u2029]+\.(md|js)$/, plugins: /^[^.]/,
};
/**
 * The projects' folders that couldn't be listed once: nothing in them loads while this program runs, even when they can be later. The question whether to trust
 * the project couldn't say what they hold.
 */
const shut = new Set<string>();
export class Unlisted extends Error {}
/** The entries of a kind's open folder; an Unlisted when there are too many. */
export function* entries(scope: Scope, base: string, kind: Kind, dir: Folder | null): Generator<void, string[]> {
  if (dir === null) return [];
  const key = `${base}\0${kind}`;
  if (scope === "user" || !shut.has(key)) {
    const { names, more } = yield* gather(dir, n => ENTRY[kind].test(n), MAX_ENTRIES);
    if (!more) return names;
    if (scope === "project") shut.add(key);
  }
  const why = `it holds more than ${grouped(MAX_ENTRIES)} entries, or ${grouped(MAX_NAMES)} files`;
  throw new Unlisted(scope === "user" ? why : why + "; remove some and restart jharness");
}
/** What the question whether to trust a project shows in place of a folder's entries. */
export const notListed = (e: unknown): string => `(can't be listed, so nothing in it loads: ${(e as Error).message})`;
/**
 * The kinds of a project whose folders can't be listed, for the question whether to trust it, which must say so. A yes isn't to be saved then: at the next
 * start
 * the folder may be one that loads, and nobody was told what is in it.
 */
export const unlisted = (home: string, workspace: string): Promise<Kind[]> => inSlices((function* () {
  const out: Kind[] = [];
  for (const kind of Object.keys(ENTRY) as (Kind)[]) {
    if (!ProjectFolder.loads(home, workspace, kind)) continue;
    try {
      using dir = open("project", workspace, kind);
      yield* entries("project", workspace, kind, dir);
    } catch { out.push(kind); }
  }
  return out;
})());

export interface Words {
  readonly missing?: string;
  /** For a link, a folder, a FIFO and the like, which are never opened. */
  readonly irregular: string;
  readonly large: string | ((size: number) => string);
  /** For bytes that aren't UTF-8. */
  readonly bytes?: string;
}
/** The text of a plain file of at most `max` bytes in an open folder; an Error says in `words` why not. */
export function text(dir: Folder, name: string, max: number, words: Words): string {
  const a = look(dir, name), large = (size: number): Error => new Error(typeof words.large === "string" ? words.large : words.large(size));
  if (a === null) throw new Error(words.missing ?? words.irregular);
  if (!a.isFile) throw new Error(words.irregular);
  if (a.size > max) throw large(a.size);
  using f = dir.forReading(name, a.key);
  // One byte more than its size, as it may have grown.
  const b = f.read(0, Math.min(a.size, max) + 1);
  if (b.length > max) throw large(b.length);
  try { return decode(b); }
  catch (e) { throw words.bytes === undefined ? e : new Error(words.bytes); }
}

/** The most of a file that a question about it shows. */
const MAX_SHOWN = 256 * 1024;
/** What a file has before a change: its text, or why that can't be shown; neither for one that isn't there. */
export interface Was { readonly text: string | null; readonly why: string | null }
/** The same of a file in an open folder; something else than a plain file is refused, as no change is made to it. */
export function was(dir: Folder | null, name: string): Was {
  const a = dir && notOther(dir, name);
  if (!dir || !a) return { text: null, why: null };
  const large = `it has ${grouped(a.size)} bytes`;
  if (a.size > MAX_SHOWN) return { text: null, why: large };
  try { return { text: text(dir, name, MAX_SHOWN, { irregular: "it isn't a regular file", large, bytes: "it isn't UTF-8 text" }), why: null }; }
  catch (e) { return { text: null, why: (e as Error).message }; }
}

/** What a path is and when it last changed, so that a change of any kind shows; a link itself. */
function stampOf(path: string): string {
  try {
    const s = lstatSync(path, { bigint: true });
    return `${s.dev}:${s.ino}:${s.mode}:${s.uid}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch { return "-"; }
}
/** The same of a kind's folder, its entries, and `files` in each of them. */
export function* stamping(scope: Scope, base: string, kind: Kind, linked: boolean, files: readonly string[] = []): Generator<void, string> {
  const at = folder(base, kind);
  let list: string[], out = stampOf(P.resolve(base, ".jharness")) + "|" + stampOf(at);
  try {
    using dir = open(scope, base, kind, linked);
    if (dir === null) return out + "|none";
    list = yield* entries(scope, base, kind, dir);
  } catch (e) { return `${out}|${e instanceof Unlisted ? "unlisted" : code(e)}`; }
  for (const [i, n] of list.entries()) {
    if (i % 64 === 63) yield;
    const p = P.resolve(at, n);
    out += `\n${n}|${stampOf(p)}`;
    for (const f of files) out += "|" + stampOf(P.resolve(p, f));
  }
  return out;
}

/** What was read from a kind's folders, and why some of it wasn't, by shown path. */
export interface Loaded<T> {
  readonly found: ReadonlyMap<string, T>;
  /** Not those that the deny list names, as the agent reads these. */
  readonly errors: ReadonlyMap<string, string>;
  /** Those that the deny list names (spec 220), for the user; plugins on it load. */
  readonly denied?: ReadonlyMap<string, string>;
}
/** What `load` read last, read again when `stamp` says that something changed. Calls at the same time share one reading. */
export class Watched<T> {
  #now: Loaded<T> = { found: new Map(), errors: new Map() };
  #stamp: string | null = null;
  #reading: Promise<Loaded<T>> | null = null;
  constructor(private readonly stamp: () => Generator<void, string>, private readonly load: () => Generator<void, Loaded<T>>) {}
  /** As it was read last, without a look at the disk. */
  get last(): Loaded<T> { return this.#now; }
  async read(): Promise<Loaded<T>> {
    // One that is under way may have passed what its caller just changed.
    if (this.#reading) await this.#reading.catch(() => {});
    return this.#reading ??= inSlices(this.#read()).finally(() => { this.#reading = null; });
  }
  *#read(): Generator<void, Loaded<T>> {
    const now = yield* this.stamp();
    if (now !== this.#stamp) {
      this.#now = yield* this.load();
      this.#stamp = now;
    }
    return this.#now;
  }
}

// ---- Changes that the user said yes to

export const CHANGED = "the files changed while the user read the question, so nothing was done; ask again";

/**
 * The folder at `names` below `base`, for a change: none of them may be a link, so a write can't land elsewhere. Missing ones are made with `create`; else the
 * answer is null.
 */
export function forChange(base: string, names: readonly string[], create: boolean): Folder | null {
  if (!F.exists(base)) {
    if (!create) return null;
    mkdirSync(base, { recursive: true });
  }
  let dir = Folder.open(base), path = base;
  try {
    for (const n of names) {
      path = P.resolve(path, n);
      const a = look(dir, n);
      if (a?.isLink) throw new Error(path + " is a link; JHarness doesn't write through it");
      if (a && !a.isFolder) throw new Error(path + " isn't a folder");
      if (a === null) {
        if (!create) { dir.close(); return null; }
        dir.createFolder(n);
      }
      const next = dir.folder(n);
      dir.close();
      dir = next;
    }
    return dir;
  } catch (e) { dir.close(); throw e; }
}
/** Whether the last name of the path is a plain file's. */
export function isFile(path: string): boolean {
  try { return lookAt(path).isFile; }
  catch { return false; }
}
/** Refuses a name that something else than a plain file has. */
export function notOther(dir: Folder, name: string): Attributes | null {
  const a = look(dir, name);
  if (a && !a.isFile) throw new Error(a.isLink ? name + " is a link; JHarness doesn't change it" : name + " isn't a regular file");
  return a;
}
/** A new file beside `name` with this text. */
function beside(dir: Folder, name: string, content: string, permissions: number): string {
  const tmp = `.${name}-${randomBytes(8).toString("hex")}.tmp`;
  using f = dir.createNew(tmp, 0o600);
  try {
    f.write(utf8(content));
    dir.setPermissions(tmp, permissions, f.attributes().key);
    return tmp;
  } catch (e) { gone(dir, tmp); throw e; }
}
/** Removes what is only in the way; the reason for that says more than one why it can't be. */
function gone(dir: Folder, name: string): void { try { dir.deleteFile(name); } catch { /* as said above */ } }
/** Writes the file in one step: a new one beside it is renamed over it. */
export function put(dir: Folder, name: string, content: string, permissions = 0o644): void {
  notOther(dir, name);
  const tmp = beside(dir, name, content, permissions);
  try { dir.rename(tmp, name); }
  catch (e) { gone(dir, tmp); throw e; }
}
/** The permissions that a file had, but that others may write it: then it wouldn't load. */
const kept = (a: Attributes | null): number => (a?.permissions ?? 0o644) & ~0o002;
/**
 * Writes all of the files or none, each with the permissions that it had; null removes one. The new texts are written first. Then the old files are renamed aside,
 * and back when a new one can't take its place, which needs no room on the disk. Whoever looks in between finds the first file missing, and never one old and one
 * new.
 */
export function putAll(dir: Folder, files: ReadonlyMap<string, string | null>): void {
  if (files.size === 1) for (const [name, content] of files) {
    if (content !== null) return put(dir, name, content, kept(notOther(dir, name)));
    if (notOther(dir, name)) dir.deleteFile(name);
    return;
  }
  const fresh = new Map<string, string>(), aside = new Map<string, string>(), placed: string[] = [];
  try {
    for (const [name, content] of files) {
      const a = notOther(dir, name);
      if (content !== null) fresh.set(name, beside(dir, name, content, kept(a)));
    }
    for (const name of files.keys()) if (look(dir, name) !== null) {
      const old = `.${name}-${randomBytes(8).toString("hex")}.old`;
      dir.rename(name, old);
      aside.set(name, old);
    }
    for (const [name, tmp] of [...fresh].reverse()) {
      dir.rename(tmp, name);
      fresh.delete(name);
      placed.push(name);
    }
  } catch (e) {
    for (const tmp of fresh.values()) gone(dir, tmp);
    try {
      for (const name of placed) if (!aside.has(name)) dir.deleteFile(name);
      for (const [name, old] of [...aside].reverse()) dir.rename(old, name);
    } catch (back) {
      throw new Error(`${(e as Error).message}; and the old files can't be put back: ${(back as Error).message}. They are beside it as ${[...aside.values()].join(" and ")}`, { cause: e });
    }
    throw e;
  }
  for (const old of aside.values()) gone(dir, old);
}

// ---- Requests of the model

/** More than any request that can be granted has, its text escaped. */
const MAX_REQUEST = 1 << 20;
/** A request that has to be an object with only these fields; an Error with `example` or the field's name says that it isn't. `takes` lists the fields then. */
export async function request(json: string | null, example: string, fields: readonly string[], takes: boolean): Promise<Fields> {
  let q: unknown;
  if (json !== null && json.length > MAX_REQUEST) throw new Error("the request is larger than 1 MB");
  try { q = json === null ? null : await parseInSlices(json); }
  catch { q = null; }
  if (!isObject(q)) throw new Error("expected an object such as " + example);
  for (const k of Object.keys(q)) if (!fields.includes(k)) throw new Error(`unknown field "${k}"${takes ? ` (takes: ${fields.toSorted().join(", ")})` : ""}`);
  return q;
}
/** Text that goes into a file: half a surrogate pair can't. */
export function writable(field: string, s: string): string {
  if (!s.isWellFormed()) throw new Error(`"${field}" isn't valid Unicode text`);
  return s;
}
export interface Places { readonly home: string; readonly workspace: string; readonly trusted: boolean }
/**
 * Where a change goes. A project's is refused in an untrusted project, as nothing there loads. With the home folder as the workspace the file counts in every
 * project, so the question names it as the user's.
 */
export function scopeOf({ home, workspace, trusted }: Places, kind: Kind, given: string): Scope {
  if (given !== "project" && given !== "user") throw new Error('"scope" is project or user');
  const scope = given === "project" && ProjectFolder.savesToUsers(home, workspace, kind) ? "user" : given;
  if (scope === "project" && !trusted) throw new Error(`this project isn't trusted, so its ${kind} don't load; use scope "user"`);
  return scope;
}
/**
 * The scope of a change that names none: the project, but for a delete where only the user has one. A project's own that the deny list names (`hidden`) is left
 * out, so that the user's of the same name can be saved and deleted.
 */
export const defaultScope = ({ home, workspace, trusted }: Places, remove: boolean, hidden: boolean, there: (base: string) => boolean): Scope =>
  !hidden && (!remove || trusted && there(workspace)) ? "project" : there(home) ? "user" : trusted || !remove ? "project" : "user";
