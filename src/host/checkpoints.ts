// Per-turn file checkpoints (D-044): the content of each file before the agent first changes it in a turn, and the hash of what the
// agent left, under ~/.jharness/checkpoints/<project-hash>/<session-id>/<turn>/.
//
// Calls run one after another, as the original's did under a lock, and pause between pieces of work, so an undo of many or large
// files leaves the prompt live.
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import type { EventBus, Origin } from "../events/bus.ts";
import * as Files from "../events/files.ts";
import { type Fields, write } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { type Attributes, code, Folder, lookAt, OpenFile } from "../events/safefs.ts";
import { projectFolder } from "../events/sessionlog.ts";
import { inSlices } from "../events/slices.ts";
import { decoded } from "../lsp/workspaceedits.ts";
import * as Spelling from "../security/spelling.ts";
import { PathError } from "../security/workspace.ts";
import { oneLine, unifying } from "./diffs.ts";
import { DiskNames } from "./disknames.ts";
import { type Kept, keep } from "./kepttexts.ts";
import { ABSENT, type Change, type Moves, OthersText, type Source, Steps, TOO_LARGE } from "./otherstext.ts";
import * as Plain from "./plainfiles.ts";

/** The largest file that is saved. */
export const MAX_BYTES = 10 << 20;

/** One file in one turn's checkpoint. */
interface Entry {
  /** The name the user and the model see; for a file on the deny list (spec 213) its folder and a number, never its own name. */
  readonly display: string;
  readonly path: string;
  readonly existed: boolean;
  /** The file's state when it was saved: its hash, ABSENT, or TOO_LARGE when it wasn't saved, which no file's state equals. */
  readonly before: string;
  /** The name of the copy, or null when there is none. */
  readonly blob: string | null;
  /** The hash of what the agent left (or its `stamp`), ABSENT or NOT_PLAIN; null while its change hasn't ended. */
  readonly after: string | null;
  readonly tooLarge: boolean;
  /** On the deny list: named as `display` only, its text never shown in a diff. */
  readonly hidden: boolean;
  /** Spec 227: the file's permission bits when it was saved; null when it didn't exist or was too large. */
  readonly permissions: number | null;
  /** The bits the agent left; null when it left no file. */
  readonly afterPermissions: number | null;
  /**
   * Someone else changed the file, its text or its permission bits, between two of the agent's changes in this turn, so what the agent
   * left holds text or bits that no copy has.
   */
  readonly mixed: boolean;
  /** It was the text; this then goes along when the agent moves the file (`moved`). */
  readonly mixedText: boolean;
}
const NOT_PLAIN = "not a plain file";
/** What the agent left: what it found when its change failed and recorded nothing. */
const leftBy = (e: Entry): string => e.after ?? e.before;

/**
 * A file /undo can't restore until the user acts, since running it again gives the same result. `at` is the thing in the way, as the
 * user sees it: the file itself, or a folder on its way that is a link or a file now.
 */
export interface Blocked { readonly file: string; readonly kind: "setid" | "folder" | "link" | "file" | "other"; readonly at: string }
/** What the user must do first, `name` formatting each path. */
export function todo({ kind, at }: Blocked, name: (path: string) => string): string {
  if (kind === "setid") return `clear its setuid or setgid bit (chmod u-s,g-s ${name(at)})`;
  return kind === "other" ? `move away what is now at ${name(at)} (it isn't a plain file)` : `move away the ${kind} now at ${name(at)}`;
}

/** The outcome of `restore`. */
export interface Restore {
  readonly done: boolean;
  readonly restored: readonly string[];
  readonly conflicts: readonly string[];
  readonly notRestorable: readonly string[];
  readonly gitOps: readonly string[];
  readonly turns: readonly number[];
  /** Say, one sentence each, why a file wasn't restored or what to know about one that was. */
  readonly notes: readonly string[];
  /** Files not restored this time; the undone turns are then kept exactly as they were (`done` false). */
  readonly again: readonly string[];
  /** The files, of `again` or `conflicts`, that even a forced rerun can't restore until the user acts. */
  readonly blocked: readonly Blocked[];
  /** The files, of `conflicts`, that nobody changed, but that have the only copy of the text that the file `from` had. */
  readonly only: readonly Only[];
  /** The files, of `conflicts`, that a git which was told to stop may still change: whether someone else changed them isn't known. */
  readonly inGit: readonly string[];
  /** The files, of `conflicts`, that a git which was stopped may have changed, or somebody after it: which of them isn't known. */
  readonly byGit: readonly string[];
}
export interface Only {
  readonly file: string;
  readonly from: string;
  /** Whether the undo writes the file rather than removes it. A file that was moved away would then be missing. */
  readonly replaces: boolean;
}
const onlyCopy = (o: Only): string => `the only copy of the text that ${o.from} had before someone else changed or removed it during a move`;
/** An outcome with nothing in it but what is given. */
export const outcome = (r: Partial<Restore> = {}): Restore =>
  ({ done: true, restored: [], conflicts: [], notRestorable: [], gitOps: [], turns: [], notes: [], again: [], blocked: [], only: [], inGit: [], byGit: [], ...r });
/** The message for the terminal, where --force can be added. */
export const message = (r: Restore): string => messageFor(r, false);
/** The message for the browser, whose undo never forces. */
export const browserMessage = (r: Restore): string => messageFor(r, true);

function messageFor(r: Restore, browser: boolean): string {
  if (r.turns.length === 0) return "Nothing to undo.";
  const blocked = r.blocked.map(b => `${b.file}: ${todo(b, n => n)}`).join("; "), stuck = r.blocked.length > 0,
    notes = r.notes.map(n => " " + n).join("");
  if (!r.done && r.again.length === 0) {
    const others = new Set([...r.only.map(o => o.file), ...r.inGit, ...r.byGit]), theirs = r.conflicts.filter(f => !others.has(f));
    const said = [...theirs.length === 0 ? [] : [`these files changed since the agent wrote them: ${theirs.join(", ")}.`], ...r.only.map(o => `${o.file} has ${onlyCopy(o)}.`)];
    for (const [files, does, end] of [[r.byGit, "that was stopped, or somebody after it, changed", "."],
      [r.inGit, "that was told to stop may still change", ": wait until it has ended."]] as const)
      if (files.length > 0) said.push(`${said.length === 0 ? "a" : "A"} git ${does} ${files.join(", ")}${end}`);
    const changed = "Not undone: " + said.join(" ");
    if (stuck && r.blocked.length === r.conflicts.length) return `${changed} Even --force can't restore them until you act: ${blocked}.`;
    const it = r.only.length === 1 ? "it" : "them";
    const how = r.only.length > 0 && theirs.length + r.byGit.length + r.inGit.length === 0 ? (r.only.some(o => o.replaces) ? `To keep ${it}, copy ${it} elsewhere; then ` : `Move ${it} elsewhere to keep ${it}, or `)
      + (browser ? "run the same command with --force in the terminal to undo anyway" : "use --force to undo anyway")
      : browser ? "Resolve them, or run the same command with --force in the terminal to restore them anyway" : "Use --force to restore them anyway";
    return `${changed} ${how}${stuck ? "; even --force can't restore " + blocked : ""}.${notes}`;
  }
  const waiting = new Set(r.blocked.map(b => b.file)), rerun = r.again.filter(f => !waiting.has(f)).join(", ");
  const finish = (stuck ? "once you have done that, " : "") + "run the same command again to finish.";
  const untilYouAct = stuck ? ` Not restored until you act: ${blocked}.` : "";
  if (!r.done && r.restored.length === 0)
    return `Not undone: nothing was restored${rerun === "" ? "" : ` (${rerun})`}, and the turns are kept as they were.${notes}${untilYouAct} ${finish[0]!.toUpperCase()}${finish.slice(1)}`;
  return (r.done ? `Undid turn${r.turns.length === 1 ? "" : "s"} ${r.turns.join(", ")}. ` : "")
    + (r.restored.length === 0 ? "No files to restore." : `Restored ${r.restored.join(", ")}.`)
    + (rerun === "" ? "" : ` Not restored this time: ${rerun}.`)
    + untilYouAct
    + (r.again.length === 0 ? "" : ` The undone turns are kept as they were; ${finish}`)
    + (r.notRestorable.length === 0 ? "" : ` Not restorable: ${r.notRestorable.join(", ")}.`)
    + notes
    + (r.gitOps.length === 0 ? "" : ` Git state was not undone (the undone turns ran git ${r.gitOps.join(", ")}).`);
}

/** What a change of the agent's left: the file's bytes, null for none, and its permission bits. */
export interface Wrote { readonly data: Uint8Array | null; readonly permissions: number | null }
/** Asked right after the write or removal, with no wait in between: someone else's program may change the file at once. */
export const wrote = (path: string, data: Uint8Array | null): Wrote => ({ data, permissions: data === null ? null : permissionsOf(path) });

export const rootFor = (home: string, workspace: string, session: string): string => join(home, ".jharness", "checkpoints", projectFolder(workspace), session);

/** What `prune` removed. */
export interface Pruned { sessions: number; bytes: number }
/**
 * Removes this project's checkpoints of other sessions untouched for `days` days (spec 057): their newest file is older than that.
 * 0 keeps them for ever. A folder that can't be read or removed is left as it is.
 */
export const prune = (home: string, workspace: string, current: string, days: number, now = Date.now(), signal?: AbortSignal): Promise<Pruned> =>
  inSlices(pruning(home, workspace, current, days, now), signal);
function* pruning(home: string, workspace: string, current: string, days: number, now: number): Generator<void, Pruned> {
  const project = dirname(rootFor(home, workspace, current)), removed = { sessions: 0, bytes: 0 };
  if (days <= 0) return removed;
  const cutoff = BigInt(now - days * 86_400_000) * 1_000_000n, old: { path: string; size: number }[] = [];
  try {
    if (!fs.lstatSync(project).isDirectory()) return removed;
    for (const name of fs.readdirSync(project)) {
      const path = join(project, name);
      if (name === current || !look(path)?.isFolder) continue;
      const tree = yield* measure(path);
      if (tree !== null && tree.newest < cutoff) old.push({ path, size: tree.size });
    }
  } catch { return removed; }
  for (const { path, size } of old) {
    if (!(yield* Folder.deletingTree(path))) continue; // left for the next start
    removed.sessions++;
    removed.bytes += size;
  }
  return removed;
}
/** The newest modification time (in nanoseconds) in a folder tree, the folder itself included, and the size of its files; null when it can't be read. */
function* measure(path: string): Generator<void, { newest: bigint; size: number } | null> {
  let newest = 0n, size = 0;
  try {
    for (const all = [path]; all.length > 0;) {
      const at = all.pop()!, s = fs.lstatSync(at, { bigint: true });
      if (s.mtimeNs > newest) newest = s.mtimeNs;
      if (s.isFile()) size += Number(s.size);
      if (s.isDirectory()) for (const n of fs.readdirSync(at)) all.push(join(at, n));
      yield;
    }
  } catch { return null; }
  return { newest, size };
}

/** How much of a file is hashed between two pauses. */
const HASH_BYTES = 256 * 1024;
/** The hash of a file's or a text's first `size` bytes, or of all when it has become shorter; what is added meanwhile isn't read. */
function* hash(f: Pick<OpenFile, "read">, size: number): Generator<void, string> {
  const h = new Bun.CryptoHasher("sha256");
  for (let at = 0; at < size; at += HASH_BYTES) {
    h.update(f.read(at, Math.min(HASH_BYTES, size - at)));
    yield;
  }
  return h.digest("hex");
}
const hashOf = (data: Uint8Array): Generator<void, string> => hash({ read: (at, size) => Buffer.from(data.buffer, data.byteOffset + at, size) }, data.length);
/** The largest file that is hashed, a fraction of a second's work, as every other call waits meanwhile. */
const MAX_HASHED = 64 << 20;
/**
 * What stands for the hash of a larger file: which file it is, its size, and when it was last changed in any way, which no program can
 * set back. So a file that anyone touched counts as changed, whatever it holds now, and is never replaced without being named.
 */
function stamp(f: OpenFile): string {
  const s = fs.fstatSync(f.fd, { bigint: true });
  return `too large to hash: ${s.dev}:${s.ino} ${s.size} ${s.ctimeNs}`;
}
/** What has the path, a link not followed; null when nothing has it or it can't be read. */
function look(path: string): Attributes | null {
  try { return lookAt(path); }
  catch { return null; }
}
/** A plain file's permission bits; null when there is none. */
function permissionsOf(path: string): number | null {
  const a = look(path);
  return a?.isFile ? a.permissions : null;
}
/**
 * What the disk says of a file without reading it: another one, or the same with another text or other permission bits, has another stamp.
 * Null when it can't be looked at, which counts as changed.
 */
export function stampOf(path: string): string | null {
  try {
    const s = fs.lstatSync(Files.onDisk(path), { bigint: true });
    return `${s.dev}:${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs} ${s.mode}`;
  } catch (e) { return code(e) === "ENOENT" ? ABSENT : null; }
}
/** The state of a file that changed before its hash was taken: no file's state equals it. */
const CHANGED_SINCE = "changed since";
/** A file git changed whose hash is still to be taken. */
interface Unread {
  readonly turn: number;
  readonly file: string;
  /** Its `stampOf` when git had ended. */
  readonly stamp: string | null;
  /** Whether the change's own copy is the first of the turn. */
  readonly first: boolean;
  /** Whether git was stopped. */
  readonly stopped: boolean;
}
/** Whether anything has the path; an error where that can't be seen, as in a folder that may not be searched. */
function isThere(path: string): boolean {
  try { lookAt(path); return true; }
  catch (e) {
    if (code(e) === "ENOENT" || code(e) === "ENOTDIR") return false;
    throw e;
  }
}
/** The same, where what can't be seen may be there. */
const mayBeThere = (path: string): boolean => { try { return isThere(path); } catch { return true; } };
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1).normalize("NFC");
const refused = (e: unknown): e is Error => e instanceof Plain.NotPlain || e instanceof PathError;

/** Whether the file, in this state now, has the text and permission bits it was saved with. */
const asSaved = (e: Entry, state: string): boolean => e.before === state && e.permissions === permissionsOf(e.path);
/**
 * Whether the file is as the agent's last change in the turn left it, or as it was saved when that change failed and recorded nothing.
 * A file too large to save has no text to compare with then.
 */
const asLeft = (e: Entry, state: string): boolean =>
  e.after === null ? e.tooLarge || asSaved(e, state) : e.after === state && e.afterPermissions === permissionsOf(e.path);

/**
 * Spec 227: the permission bits a restored file gets, from its entries in the undone turns, newest first. Each turn's own change of
 * the bits is taken back; bits set since by someone else stay, as the guide says of an edited file. A file the agent deleted gets back
 * the bits it had, whatever has its name now, so a private file comes back private.
 */
const wantedPermissions = (newestFirst: readonly Entry[], now: number | null): number | null =>
  newestFirst.reduce((p, e) => e.afterPermissions === null || e.afterPermissions === p ? e.permissions : p, now);

/** One file of the undone turns, whatever spellings of its name the disk found it under. */
interface Undone {
  /** Its first entry: what to restore. */
  readonly first: Entry;
  /** The entry of the agent's last change. */
  readonly last: Entry;
  readonly newestFirst: readonly Entry[];
  /** Its paths' names as the user sees them, each as when the turns first changed it: a file on the deny list then stays unnamed. */
  readonly displays: readonly string[];
  /** That of `last`. */
  readonly shown: string;
  /** The name it gets back: the first entry's, unless someone else gave it another spelling since. */
  readonly name: string;
}

export class Checkpoints {
  readonly #lock = new Mutex();
  /** turn -> path -> entry, in the order files were first changed. */
  readonly #turns = new Map<number, Map<string, Entry>>();
  /** turn -> every change the agent made of a file, in order: the entries keep only a turn's first and last state. */
  readonly #steps = new Map<number, Steps>();
  readonly #git = new Map<number, Set<string>>();
  /** turn -> the git operations that may have changed files no copy was made of. */
  readonly #gitFiles = new Map<number, Set<string>>();
  /** In the order they were saved. */
  readonly #unread: Unread[] = [];
  /** The entries of files for which it isn't known what a stopped git left. */
  readonly #stopped = new WeakSet<Entry>();
  /** The files that a git may change now, or later as it couldn't be ended: for each its `settle`'s stamps. */
  readonly #gits = new Set<ReadonlyMap<string, string | null>>();
  #blobs = 0;
  /** Numbers the deny-listed files saved, so each masked name is its own. */
  #masked = 0;

  /** The changed files' paths by `Spelling.key`, and the first path of those that turned out to be one entry of the disk's. */
  readonly #spellings = new Map<string, Set<string>>();
  readonly #oneFile = new Map<string, string>();
  readonly #disk = new DiskNames();

  /** Whether a file is hidden by now, though it wasn't when its copy was saved (spec 254). */
  hides: (file: string) => boolean = () => false;

  /** @param workspace the workspace the files are in: every read and write of them goes from here, without following a link */
  constructor(readonly root: string, private readonly workspace: string, private readonly bus: EventBus, private readonly origin: () => Origin) {}

  /** Everything that looks at the entries goes through here, so that what git left is read before. */
  #run<T>(work: () => Generator<void, T>, signal?: AbortSignal): Promise<T> { return this.#lock.run(() => inSlices(this.#read(work), signal)); }
  *#read<T>(work: () => Generator<void, T>): Generator<void, T> {
    yield* this.#readRest();
    return yield* work();
  }
  /** The first path the file was changed under. */
  #id(file: string): string { return this.#oneFile.get(file) ?? file; }
  /**
   * Looks whether the disk finds the file under another spelling that was changed too. Asked whenever a change is recorded, as neither may be there later: a
   * file that is gone by the time of the undo no longer tells whether its two names were one.
   */
  #meet(file: string): void {
    const key = Spelling.key(file), all = this.#spellings.get(key) ?? new Set<string>();
    this.#spellings.set(key, all.add(file));
    for (const other of all) if (this.#id(other) !== this.#id(file) && this.#oneEntry(other, file)) {
      const [id, was] = [this.#id(other), this.#id(file)];
      for (const p of all) if (this.#id(p) === was) this.#oneFile.set(p, id);
    }
  }
  /** Whether two paths are one entry of the disk's, which then ignores their letter case. Neither a link nor a second name (a hard link) is. */
  #oneEntry(a: string, b: string): boolean {
    try { return lookAt(a).key === lookAt(b).key && this.#nameOnDisk(a) === this.#nameOnDisk(b); }
    catch { return false; }
  }
  /** The file's path as the disk has it, in another spelling maybe; the path itself when it isn't there. */
  #nameOnDisk(file: string): string { return this.#disk.of(this.workspace, file); }
  // eslint-disable-next-line require-yield -- one step of work
  #at<T>(work: () => T): Promise<T> { return this.#run(function* () { return work(); }); }

  /**
   * Saves the file's current content the first time it is changed in this turn. Returns whether this call saved it (false when the
   * turn already had it). A `hidden` file (on the deny list, spec 213: one a deleted build folder held) is saved and restored like any
   * other, but its events, /undo's messages and /diff name only its folder and a number, and no diff shows its text.
   */
  beforeChange(turn: number, file: string, display: string, hidden = false): Promise<boolean> { return this.#run(() => this.#before(turn, file, display, hidden)); }
  *#before(turn: number, file: string, display: string, hidden: boolean): Generator<void, boolean> {
    let t = this.#turns.get(turn);
    if (t === undefined) this.#turns.set(turn, t = new Map<string, Entry>());
    this.#meet(file);
    const as = this.#nameOnDisk(file), had = t.get(file);
    if (had !== undefined) {
      const { state, saved } = yield* this.#stateOf(file), changed = !asLeft(had, state), sameText = state === leftBy(had);
      if (changed) t.set(file, { ...had, mixed: true, mixedText: had.mixedText || !sameText && state !== ABSENT });
      this.#stepsOf(turn).add({ path: file, found: saved, bits: changed && sameText, others: saved === TOO_LARGE && had.after !== null && !sameText, as });
      return false;
    }
    if (hidden) display = `${display.slice(0, display.lastIndexOf("/") + 1)}(file on the deny list ${++this.#masked})`;
    let blob: string | null = null;
    try {
      const now = look(file), existed = now?.isFile ?? false, tooLarge = existed && now!.size > MAX_BYTES;
      let before = tooLarge ? TOO_LARGE : ABSENT, permissions: number | null = null, others = false;
      if (existed && !tooLarge) {
        // Read without following a link: a file swapped for one since the check is refused.
        const saved = Plain.keep(this.workspace, file, { max: MAX_BYTES });
        if (saved === null) throw new Error(display + " is gone");
        const { data } = saved;
        permissions = saved.permissions;
        before = yield* hashOf(data);
        const dir = this.#privateDir(join(this.root, String(turn), "blobs"));
        // Another program that has the session, such as 0.0.4, may have a copy by the next number.
        for (blob = null; blob === null;) if (writeNew(join(dir, String(++this.#blobs)), data)) blob = String(this.#blobs);
      } else if (tooLarge) {
        // Its state doesn't tell it from another large file, which git may have left in an earlier turn.
        const earlier = this.turns().filter(n => n < turn).map(n => this.#turns.get(n)?.get(file)?.after).findLast(a => a !== undefined);
        others = earlier != null && earlier !== (yield* this.#hashOf(file));
      }
      t.set(file, { display, path: file, existed, before, blob, after: null, tooLarge, hidden, permissions, afterPermissions: null, mixed: false, mixedText: false });
      this.#stepsOf(turn).add({ path: file, found: before, first: true, others, as });
      this.#writeManifest(turn);
      this.bus.publish(this.origin(), "checkpoint.saved", { path: display, checkpointTurn: turn, existed, tooLarge });
      return true;
    } catch (e) {
      // The caller changes nothing now, so the turn has nothing of this file to undo.
      t.delete(file);
      this.#stepsOf(turn).forget(file);
      if (blob !== null) this.#deleteCopy(turn, blob);
      if (t.size === 0) for (const all of [this.#turns, this.#steps]) all.delete(turn);
      if (e instanceof PathError) throw e;
      throw new Error("cannot save checkpoint for " + display, { cause: e });
    }
  }

  #stepsOf(turn: number): Steps {
    let all = this.#steps.get(turn);
    if (all === undefined) this.#steps.set(turn, all = new Steps());
    return all;
  }

  /** Whether the turn has a record of the file. */
  changed(turn: number, file: string): Promise<boolean> { return this.#at(() => this.#turns.get(turn)?.has(file) ?? false); }
  /** Keeps a file's text in the turn's folder, flushed, until the caller drops it (kepttexts.ts). */
  keepText(turn: number, rel: string, data: Uint8Array): Promise<Kept> { return keep(this.#privateDir(join(this.root, String(turn))), rel, data); }
  /** Whether the turn has a copy of the file's text from before. */
  copyOf(turn: number, file: string): boolean { return (this.#turns.get(turn)?.get(file)?.blob ?? null) !== null; }
  /**
   * Drops what `beforeChange` just saved for a change that then didn't happen, so /undo never "restores" a file the agent didn't
   * touch (such as deleting one someone else created meanwhile).
   */
  forget(turn: number, file: string): Promise<void> { return this.#at(() => this.#forget(turn, file)); }
  #forget(turn: number, file: string): void { if (this.#drop(turn, file)) this.#record(turn); }
  /** Takes the entry out with its copy; `#record` then writes the turn's list, once for many. */
  #drop(turn: number, file: string): boolean {
    const t = this.#turns.get(turn), e = t?.get(file);
    if (e === undefined) return false;
    t!.delete(file);
    this.#stepsOf(turn).forget(file);
    if (e.blob !== null) this.#deleteCopy(turn, e.blob);
    return true;
  }
  /** A copy no entry names any more; one that can't be deleted goes with the session's others. */
  #deleteCopy(turn: number, blob: string): void {
    try { fs.rmSync(join(this.root, String(turn), "blobs", blob), { force: true }); } catch { /* left for prune */ }
  }
  #record(turn: number): void {
    if ((this.#turns.get(turn)?.size ?? 0) > 0) return this.#writeManifest(turn);
    this.#turns.delete(turn);
    this.#steps.delete(turn);
    fs.rmSync(join(this.root, String(turn), "manifest.json"), { force: true });
  }

  // ---- What git left of the files it was let change (spec 234)

  /**
   * Drops what `beforeChange` did for files that then weren't touched, as the change never began.
   *
   * @param saved those of `files` it saved a copy of; the others keep the entry they had, and their step without a `left` counts as leaving what it found
   */
  unchanged(turn: number, files: Iterable<string>, saved: ReadonlySet<string>): Promise<void> {
    const all = [...files];
    return this.#at(() => {
      for (const f of all) if (saved.has(f)) this.#drop(turn, f);
      this.#record(turn);
    });
  }
  /** Called right before git may change these files, which all have a copy: until `settle` says that it has ended, no undo writes them unasked. */
  gitStarts(stamps: ReadonlyMap<string, string | null>): void { this.#gits.add(stamps); }
  /**
   * Records what git left of files that `beforeChange` was called for. One with the stamp it had is as it was, and isn't read; its entry goes when the copy is
   * this change's. The others are read, but only until `signal` is aborted: the rest wait until something needs them, so that Esc ends the turn at once.
   *
   * @param stamps each file's `stampOf` right before it was saved
   * @param saved those whose copy this change made
   * @param end null when git has ended; else its end to come: until then it may change any of them, so every copy stays and what it left counts as unknown
   * @returns the files that changed, each as its entry names it; null when that isn't known, also because the turn was undone meanwhile
   */
  settle(turn: number, stamps: ReadonlyMap<string, string | null>, saved: ReadonlySet<string>, signal?: AbortSignal, end: Promise<void> | null = null): Promise<string[] | null> {
    const over = (): void => { this.#gits.delete(stamps); };
    if (end === null) over(); else void end.then(over);
    return this.#run(() => this.#settling(turn, stamps, saved, end === null, signal));
  }
  *#settling(turn: number, stamps: ReadonlyMap<string, string | null>, saved: ReadonlySet<string>, gone: boolean, signal?: AbortSignal): Generator<void, string[] | null> {
    const changed: string[] = [];
    let known = gone;
    for (const [file, before] of stamps) {
      yield;
      const e = this.#turns.get(turn)?.get(file), stamp = stampOf(file), first = saved.has(file);
      if (e === undefined) { known = false; continue; }
      if (!gone) {
        this.#unread.push({ turn, file, stamp: null, first, stopped: true });
        continue;
      }
      if (before !== null && before === stamp) {
        if (first) this.#drop(turn, file);
        continue;
      }
      changed.push(e.display);
      this.#unread.push({ turn, file, stamp, first, stopped: signal?.aborted ?? false });
    }
    yield* this.#readRest(signal);
    this.#record(turn);
    return known ? changed : null;
  }
  *#readRest(signal?: AbortSignal): Generator<void, void> {
    const turns = new Set<number>();
    // One is taken out only once it was read: the wait for it may be given up.
    for (let u = this.#unread[0]; u !== undefined && !signal?.aborted; u = this.#unread[0]) {
      yield* this.#readLeft(u);
      this.#unread.shift();
      turns.add(u.turn);
    }
    for (const t of turns) this.#record(t);
  }
  *#readLeft({ turn, file, stamp, first, stopped }: Unread): Generator<void, void> {
    const t = this.#turns.get(turn), e = t?.get(file);
    if (e === undefined) return;
    let left = { state: CHANGED_SINCE, saved: (look(file)?.size ?? 0) > MAX_BYTES ? TOO_LARGE : CHANGED_SINCE };
    this.#meet(file);
    const afterPermissions = permissionsOf(file);
    try {
      const read = yield* this.#stateOf(file);
      // Only the file git left may be taken for it: whoever changed it since, /undo must not write over that.
      if (stamp !== null && stamp === stampOf(file)) left = read;
    } catch { /* it can't be read, so what git left isn't known */ }
    const last = this.#stepsOf(turn).last(file), sameName = last === undefined || last.as === this.#nameOnDisk(file);
    if (first && !e.tooLarge && e.before === left.state && e.permissions === afterPermissions && sameName) { this.#drop(turn, file); return; }
    const now = { ...e, after: left.state, afterPermissions };
    t!.set(file, now);
    if (stopped && left.state === CHANGED_SINCE) this.#stopped.add(now);
    if (last) last.left = left.saved;
  }

  /**
   * Files the agent moved in this turn, old name to new, once the moves happened: text someone else added goes with the file, so undo then names the file that
   * holds it. All moves are read before any is recorded, as two files may have swapped names. Permission bits someone else set are no text, so their mark
   * stays.
   */
  moved(turn: number, moves: Moves): Promise<void> { return this.#at(() => this.#moved(turn, moves)); }
  #moved(turn: number, moves: Moves): void {
    const t = this.#turns.get(turn), steps = this.#stepsOf(turn), arrived = new Map<Change, string[]>(), withText: string[] = [], all = [...moves];
    for (const [from, to] of all) {
      const last = steps.last(from);
      if (last) {
        last.moved = true;
        arrived.set(last, [...arrived.get(last) ?? [], to]);
      }
      if (t?.get(from)?.mixedText) withText.push(to);
    }
    for (const [from] of all) {
      const e = t?.get(from);
      if (e?.mixedText) t!.set(from, { ...e, mixed: false, mixedText: false });
    }
    for (const to of withText) this.#mix(turn, to);
    steps.arrived(arrived);
  }
  /**
   * As `moved`, for moves that stopped half way, with the old file still there and the new one too: someone else's text is in both, so undo names either one it
   * would delete.
   */
  copied(turn: number, copies: Moves): Promise<void> { return this.#at(() => this.#twice(turn, copies)); }
  #twice(turn: number, copies: Moves): void {
    for (const [from, to] of copies) if (this.#turns.get(turn)?.get(from)?.mixedText) this.#mix(turn, to);
    this.#stepsOf(turn).copied(copies);
  }
  /**
   * For a move that stopped half way as someone else changed or removed the old file meanwhile: its text, `data`, is in the new file `to` only. From here on it
   * counts as theirs, unless this turn's copy of the old file has it, which an undo puts back.
   */
  stranded(turn: number, from: Source, to: string, data: Uint8Array): Promise<void> {
    return this.#run(() => this.#stranded(turn, from, to, data));
  }
  *#stranded(turn: number, from: Source, to: string, data: Uint8Array): Generator<void, void> {
    const e = this.#turns.get(turn)?.get(from.path);
    if (e !== undefined && e.blob !== null && e.before === (yield* hashOf(data))) return this.#twice(turn, new Map([[from.path, to]]));
    this.#mix(turn, to);
    this.#stepsOf(turn).add({ path: to, found: (yield* this.#stateOf(to)).saved, others: true, only: from });
  }
  /** Marks the file's entry, when it has one, as holding someone else's text. */
  #mix(turn: number, file: string): void {
    const t = this.#turns.get(turn), e = t?.get(file);
    if (e) t!.set(file, { ...e, mixed: true, mixedText: true });
  }

  /**
   * Records what the agent left, for the conflict check at undo time: what it wrote, where that is known, as another program may have changed the file by now,
   * and else, after git, what the file holds.
   */
  afterChange(turn: number, file: string, left: Wrote | null = null): Promise<void> { return this.#run(() => this.#after(turn, file, left)); }
  *#after(turn: number, file: string, left: Wrote | null): Generator<void, void> {
    const t = this.#turns.get(turn), e = t?.get(file);
    if (e === undefined) return;
    this.#meet(file);
    const last = this.#stepsOf(turn).last(file);
    let state: string, saved: string, permissions: number | null;
    if (left === null) {
      ({ state, saved } = yield* this.#stateOf(file));
      permissions = permissionsOf(file);
    } else {
      state = left.data === null ? ABSENT : yield* hashOf(left.data);
      saved = left.data !== null && left.data.length > MAX_BYTES ? TOO_LARGE : state;
      ({ permissions } = left);
    }
    t!.set(file, { ...e, after: state, afterPermissions: permissions });
    if (last) last.left = saved;
    this.#writeManifest(turn);
  }
  /** Spec 227: drops what `beforeChange` saved for a file that the change then left as it was (git refused), so /undo doesn't name it. */
  forgetUnchanged(turn: number, file: string): Promise<void> { return this.#run(() => this.#forgetUnchanged(turn, file)); }
  *#forgetUnchanged(turn: number, file: string): Generator<void, void> {
    const e = this.#turns.get(turn)?.get(file);
    if (e !== undefined && !e.tooLarge && asSaved(e, yield* this.#hashOf(file))) this.#forget(turn, file);
  }
  /**
   * Whether someone else changed the file in this turn after a change of the agent's: it no longer has the text and the permission
   * bits that change left, or a later change of the agent's found it so. This turn's copy is from before that change, so replacing the
   * file now would lose what it holds.
   */
  changedSince(turn: number, file: string): Promise<boolean> { return this.#run(() => this.#changedSince(turn, file)); }
  *#changedSince(turn: number, file: string): Generator<void, boolean> {
    const e = this.#turns.get(turn)?.get(file);
    return e !== undefined && (e.mixed || e.after === null || !asLeft(e, yield* this.#hashOf(file)));
  }
  touchedGit(turn: number, op: string): Promise<void> {
    return this.#lock.run(() => { this.#git.set(turn, (this.#git.get(turn) ?? new Set<string>()).add(op)); });
  }
  /** A git operation of this turn may have changed files that aren't among the turn's. */
  gitChangedFiles(turn: number, op: string): void { this.#gitFiles.set(turn, (this.#gitFiles.get(turn) ?? new Set<string>()).add(op)); }
  /** What `diff` doesn't show of a turn, as a sentence; empty when it shows all. */
  gitNote(turn: number): string {
    const ops = [...this.#gitFiles.get(turn) ?? []];
    return ops.length === 0 ? ""
      : `The agent's git ${ops.join(" and ")} may have changed files in the last turn, which /diff doesn't show: look at git status and git log.`;
  }
  /** Turns that changed files or ran git, oldest first. */
  turns(): number[] { return [...new Set([...this.#turns.keys(), ...this.#git.keys()])].sort((a, b) => a - b); }

  /**
   * The file's state for the undo conflict check: its hash (or `stamp`), ABSENT, or NOT_PLAIN for a link or anything else, read
   * without following a link, so a link never matches a saved hash. `saved` is the same but for a file that no turn would save:
   * TOO_LARGE, as an entry says of it.
   *
   * @param strict whether a folder on the way that can't be read is an error, not something else in the file's place
   */
  *#stateOf(file: string, strict = false): Generator<void, { state: string; saved: string }> {
    let state: string;
    try {
      using f = Plain.openForReading(this.workspace, file);
      const { size } = f;
      state = size > MAX_HASHED ? stamp(f) : yield* hash(f, size);
      if (size > MAX_BYTES) return { state, saved: TOO_LARGE };
    } catch (e) {
      if (refused(e) && !(strict && code(e.cause) === "EACCES")) state = NOT_PLAIN;
      else if (code(e) === "ENOENT" && Plain.exists(this.workspace)) state = ABSENT;
      else throw e;
    }
    return { state, saved: state };
  }
  /** Whether the disk has the file under this very name, with its folders and no link; on one that ignores case it may have another. */
  #named(file: string): boolean {
    const within = (root: string, p: string): string => P.relativize(root, p);
    try { if (!Spelling.same(within(RealPath.of(this.workspace), RealPath.of(file)), within(this.workspace, file))) return false; }
    catch { return false; }
    return this.#nameOnDisk(file).normalize("NFC") === file.normalize("NFC");
  }
  *#hashOf(file: string, strict = false): Generator<void, string> { return (yield* this.#stateOf(file, strict)).state; }

  /**
   * The copy, open. Another program of the user's may have put anything in its place, and a FIFO would be waited on for ever.
   * Close it.
   */
  #copyOf(e: Entry): OpenFile {
    const turn = [...this.#turns].find(([, t]) => t.get(e.path) === e)?.[0];
    if (turn === undefined) throw new Error("entry not found");
    const f = new OpenFile(fs.openSync(join(this.root, String(turn), "blobs", e.blob!), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW));
    const a = f.attributes(), why = !a.isFile ? "isn't a plain file" : a.size > MAX_BYTES ? "is larger than any copy" : null;
    if (why === null) return f;
    f.close();
    throw new Error(`the saved copy of ${e.display} ${why}`);
  }
  #copied(e: Entry): Buffer {
    using f = this.#copyOf(e);
    return f.read(0, f.size);
  }
  /** Reads the copy through, so that one that can't be read is found before anything is written. */
  *#readable(e: Entry): Generator<void, void> {
    using f = this.#copyOf(e);
    yield* hash(f, f.size);
  }

  /** Makes the folder and those above it, up to `checkpoints`, for the user alone. */
  #privateDir(dir: string): string {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const top = dirname(dirname(this.root));
    for (let d = dir; P.startsWith(d, top) && d !== "/"; d = dirname(d)) fs.chmodSync(d, 0o700);
    return dir;
  }
  #writeManifest(turn: number): void {
    const files = [...this.#turns.get(turn)!.values()].map((e): Fields =>
      ({ path: e.display, existed: e.existed, tooLarge: e.tooLarge, ...e.blob === null ? {} : { blob: e.blob }, ...e.after === null ? {} : { after: e.after } }));
    writePrivate(join(this.#privateDir(join(this.root, String(turn))), "manifest.json"), write({ files }));
  }

  /**
   * Restores every file changed in turns after `keepThrough` to its content before the first of those turns. Stops without changing
   * anything if a file changed since the agent last wrote it, unless `force`.
   *
   * Every file is read and checked before anything is written, and undo is idempotent. A file is fine when it holds what the agent left
   * (the newest entry's `after`, or its `before` when its write never happened), so it is restored, or already holds the target text
   * (restored by an earlier, partial run), so it counts as restored without a write. Anything else is a conflict: changed since; holding
   * text someone else wrote between two of the agent's changes, in one turn or in several, under whatever name; or the last to have held
   * such a text that only a copy these turns drop may have now (OthersText). It is named, and nothing is written unless forced. A FIFO or
   * anything else that isn't a plain file is refused at once without being read (spec 203) and counts as changed. A file that then isn't
   * restored, for any reason, keeps the undone turns exactly as they were: running the same command again finishes it. Only a file over
   * 10 MB, which was never saved, doesn't hold a turn back, unless a later turn's copy of it may hold someone else's text. An error of the
   * system before the first write ends the undo, which then changed nothing; a later one is told of its file, and the others go back.
   */
  restore(keepThrough: number, force: boolean): Promise<Restore> {
    const at: { reading: string | null | undefined } = { reading: undefined };
    return this.#run(() => { at.reading = "a file of these turns"; return this.#restoring(keepThrough, force, at); }).catch((e: unknown) => {
      if (e instanceof PathError || at.reading === null) throw e;
      throw new Error("Nothing was undone: " + (at.reading === undefined ? "the list of saved files can't be written. The turns are kept; run the same command again."
        : at.reading + ", or its saved copy, can't be read. The turns are kept; when it can be read again, run the same command again."), { cause: e });
    });
  }
  /** @param at what is read, for the error; null from the first write on */
  *#restoring(keepThrough: number, force: boolean, at: { reading: string | null | undefined }): Generator<void, Restore> {
    const turns = this.turns().filter(t => t > keepThrough), files = yield* this.#undone(turns);
    const gitOps = [...new Set(turns.flatMap(t => [...this.#git.get(t) ?? []]))];
    const others = yield* OthersText.following(turns.map(t => [t, this.#stepsOf(t)] as const), new Map([...files].map(([id, f]) => [id, f.first.before])),
      p => this.#id(p));
    const conflicts = new Set<string>(), already = new Set<Undone>(), wanted = new Map<Undone, number | null>(), inCopies: string[] = [], gone: string[] = [], only: Only[] = [];
    let blocked: Blocked[] = [], allAsLeft = true;
    /** What each file holds before the undo. */
    const states = new Map<Undone, string>();
    /** Those that git may still change. */
    const inGit = new Set([...this.#gits].flatMap(g => [...g.keys()]).map(p => this.#id(p))), changing: string[] = [], byGit: string[] = [];
    for (const [id, f] of files) {
      yield;
      const { first, last, name, shown } = f, p = last.path;
      at.reading = shown;
      // A file whose first text wasn't saved isn't written, but the undo drops the later copies of it.
      if (first.tooLarge && !others.saved(id)) continue;
      const now = yield* this.#hashOf(p, true), left = now === leftBy(last);
      const bits = permissionsOf(p), want = wantedPermissions(f.newestFirst, bits);
      wanted.set(f, want);
      states.set(f, now);
      allAsLeft &&= left;
      /** Whether the agent gave the file its name, or the letter case of it, so that the undo takes that back. */
      const respelled = first.existed && name !== p, isBack = now === first.before && (!respelled || baseName(this.#nameOnDisk(p)) === baseName(name));
      let conflict: boolean;
      if (now === first.before) {
        if (isBack && (!first.existed || want === null || want === bits)) already.add(f);
        // The agent itself left the file so, and someone else's text may be in a later copy. When the agent left another text, a partial
        // undo or the user put this one back: it counts as restored. What a stopped git left may be this very text and isn't known, so the file
        // that seems to hold theirs doesn't.
        conflict = left ? others.onlyInCopy(id) : leftBy(last) === CHANGED_SINCE && (others.onlyInCopy(id) || others.heldBy(id));
      } else conflict = !left || others.heldBy(id) || others.onlyInCopy(id) || others.bitsChanged(id);
      // Under another spelling it may be someone else's file by now, so it isn't removed or respelled unasked.
      if ((!first.existed || respelled && !isBack) && now !== ABSENT) conflict ||= !this.#named(p);
      const from = conflict && left && !others.bitsChanged(id) ? others.onlyFrom(id, now) : null;
      // The user may have put the text back in the meantime: then nothing is lost with this file, unless the undo changes that one too.
      const back = from !== null && (yield* this.#holds(from.path, now));
      if (back && !files.has(this.#id(from.path)) && !others.onlyInCopy(id)) conflict = false;
      // Its copy may be all there is of the file soon, though it has its old text now.
      if (inGit.has(id)) {
        conflict = true;
        changing.push(shown);
      } else if (conflict && this.#stopped.has(last)) byGit.push(shown);
      if (!conflict) {
        if (others.gone(id)) gone.push(shown);
        continue;
      }
      conflicts.add(shown);
      if (from !== null && !back) only.push({ file: shown, from: from.rel, replaces: first.existed });
      if (others.undoMayBring(id)) inCopies.push(shown);
      const b = this.#blocker(first, shown);
      if (b !== null) blocked.push(b);
    }
    // Another file that changed since makes the next /undo stop too.
    if (conflicts.size > 0 && !force) return outcome({ done: false, conflicts: [...conflicts], gitOps, turns, blocked, only, inGit: changing, byGit, notes: inCopies.length === 0 || !allAsLeft ? []
      : [`Someone else's text in ${inCopies.join(", ")} was saved by a later turn: /undo, one turn at a time, may bring that text back.`] });
    // A copy that can't be read stops the undo here, before anything is written.
    for (const f of files.values()) if (f.first.blob !== null && !already.has(f)) {
      at.reading = f.first.display;
      yield* this.#readable(f.first);
    }
    at.reading = null;

    blocked = [];
    const restored: string[] = [], notRestorable: string[] = [], notes: string[] = [], again: string[] = [], overwrote: string[] = [];
    const onlyFiles = new Map(only.map(o => [o.file, o])), done = (f: Undone): void => {
      restored.push(...f.displays);
      texts.add(f.first.before);
      const { shown } = f, o = onlyFiles.get(shown);
      // Named as overwritten changes, without claiming whose (the user's, or text an earlier, partial undo put back).
      if (o === undefined) { if (conflicts.has(shown) && !(already.has(f) && changing.includes(shown))) overwrote.push(shown); } else notes.push(`${f.first.existed ? "Replaced" : "Removed"} ${o.file}, which had ${onlyCopy(o)}.`);
    };
    // The texts that couldn't go back, and whether the disk refused one; then what may hold them stays.
    const missing = new Set<string>(), held: string[] = [], waiting: Undone[] = [], texts = new Set<string>();
    let disk = false;
    // What comes back goes first, so that a moved file is never in neither place.
    for (const f of [...files.values()].toSorted((a, b) => Number(b.first.existed) - Number(a.first.existed))) {
      yield;
      const e = f.first;
      if (e.tooLarge) {
        notRestorable.push(e.display);
        notes.push(e.display + " was over 10 MB, so it wasn't saved.");
        continue;
      }
      if (already.has(f)) {
        done(f);
        continue;
      }
      if (!e.existed && (disk || missing.has(leftBy(f.last)))) {
        held.push(e.display);
        waiting.push(f);
        continue;
      }
      // Written or removed only as a plain file, through folders opened without following a link. A file with a second name is
      // replaced under this name only, which never writes the others.
      try {
        const path = e.existed ? f.name : f.last.path, there = isThere(path);
        // One that wasn't there above leads to nothing of the undo's own: it counts as gone already.
        if (!e.existed) { if (there) Plain.remove(this.workspace, path, true); }
        else {
          if (Plain.restore(this.workspace, path, this.#copied(e), !there, wanted.get(f)!))
            notes.push(`${e.display} had a second name (a hard link); only ${e.display} was restored, and the other name keeps the text it had.`);
          // Where the disk ignores letter case, what is replaced keeps the spelling it had. Without another one in these turns there is nothing to look for.
          const now = f.displays.length > 1 || path !== f.last.path ? this.#nameOnDisk(path) : path;
          if (baseName(now) !== baseName(path)) Plain.respell(this.workspace, path, now.slice(now.lastIndexOf("/") + 1));
        }
        done(f);
      } catch (x) {
        // Left as it is, for whatever reason (forced or a swap after its check): the turns stay too.
        again.push(e.display);
        waiting.push(f);
        if (!refused(x)) {
          // Such as a folder that can't be written. The other files go back, and the turns stay.
          disk = true;
          notes.push(`${e.display} couldn't be put back (${code(x) === "EACCES" ? "permission denied" : "the disk refused it"}); `
            + (mayBeThere(e.path) ? "it was left as it is." : "it isn't there now, and its saved copy is kept."));
          continue;
        }
        missing.add(e.before);
        // What is in the way now: the user's to move, or a race a rerun can get past.
        const b = this.#blocker(e);
        if (b !== null) blocked.push(b);
        else notes.push(this.#why(e, x) + "; it was left as it is.");
      }
    }
    if (held.length > 0) {
      notes.push(`Left as ${held.length === 1 ? "it is" : "they are"} until the other files are back: ${held.join(", ")}.`);
      again.push(...held);
    }
    // Where the agent moved a file or swapped the texts of two, the one that is back took the other's place. When that one couldn't go back, the user
    // should know, unless a file is known to have its text. When none went back, all is as it was.
    for (const f of waiting) texts.add(states.get(f)!);
    const copies = restored.length === 0 ? [] : waiting.map(f => f.first).filter(e => e.blob !== null && !texts.has(e.before));
    if (copies.length > 0) notes.push(`What ${copies.map(e => e.display).join(", ")} had before is only in ${copies.length === 1 ? "its saved copy" : "their saved copies"} until then.`);
    // Named in the order the turns changed them.
    const nth = new Map([...files.values()].flatMap(f => f.displays).map((n, i) => [n, i])), order = (a: string, b: string): number => nth.get(a)! - nth.get(b)!;
    for (const l of [restored, notRestorable, again, overwrote]) l.sort(order);
    blocked.sort((a, b) => order(a.file, b.file));
    if (overwrote.length > 0) notes.unshift(`Overwrote changes made since the agent's edit: ${overwrote.join(", ")}.`);
    if (changing.length > 0) notes.push(`A git that was told to stop may still change ${changing.join(", ")}: look at them once it has ended.`);
    if (gone.length > 0)
      notes.push(`${gone.join(", ")} changed before the agent deleted or replaced ${gone.length === 1 ? "it" : "them"} in the same turn; that change wasn't saved.`);
    if (again.length === 0) for (const t of turns) {
      this.#turns.delete(t);
      this.#steps.delete(t);
      this.#git.delete(t);
      this.#gitFiles.delete(t);
    }
    this.bus.publish(this.origin(), "checkpoint.restored", { files: restored, turns, forced: force && conflicts.size > 0, ...again.length === 0 ? {} : { again } });
    return outcome({ done: again.length === 0, restored, conflicts: [...conflicts], notRestorable, gitOps, turns, notes, again, blocked, only });
  }

  /** The files of these turns by the first path each was changed under, in the order they were first changed. */
  *#undone(turns: readonly number[]): Generator<void, Map<string, Undone>> {
    const entries = new Map<string, [turn: number, Entry][]>(), files = new Map<string, Undone>();
    for (const t of turns) for (const e of this.#turns.get(t)?.values() ?? []) {
      yield;
      this.#meet(e.path);
    }
    for (const t of turns) for (const e of this.#turns.get(t)?.values() ?? []) {
      const id = this.#id(e.path), all = entries.get(id);
      if (all) all.push([t, e]);
      else entries.set(id, [[t, e]]);
    }
    /** For files with several spellings: the change before, and the name to give back. */
    const names = new Map<string, { path: string; left: string; name: string }>();
    for (const t of turns) for (const s of this.#stepsOf(t)) {
      if (!("path" in s) || s.as === s.path && !this.#oneFile.has(s.path) && (this.#spellings.get(Spelling.key(s.path))?.size ?? 0) < 2) continue;
      const id = this.#id(s.path), was = names.get(id), left = s.left ?? s.found;
      // It went on under another spelling, though the agent had left it there: someone else's, which stays.
      const name = was === undefined || s.as !== was.path && was.left !== ABSENT && was.name === was.path ? s.as : was.name;
      names.set(id, { path: s.path, left, name });
    }
    for (const [id, all] of entries) {
      const [turn] = all.at(-1)!, nr = (e: Entry): number => this.#stepsOf(turn).last(e.path)?.nr ?? 0;
      const last = all.filter(([t]) => t === turn).map(([, e]) => e).reduce((a, b) => nr(b) > nr(a) ? b : a), first = all[0]![1];
      const displays = new Map<string, string>();
      for (const [, e] of all) if (!displays.has(e.path)) displays.set(e.path, e.display);
      files.set(id, { first, last, displays: [...displays.values()], shown: displays.get(last.path)!, newestFirst: all.map(([, e]) => e).reverse(), name: names.get(id)?.name ?? first.path });
    }
    return files;
  }
  /** Whether the file is known to be in this state; one that can't be read isn't. */
  *#holds(file: string, state: string): Generator<void, boolean> {
    try { return (yield* this.#hashOf(file)) === state; }
    catch { return false; }
  }
  /**
   * What keeps this file from being restored until the user acts, as it is now: a link, a file or another non-folder at a folder on its
   * way; a folder, a link or another non-file at its name; or a setuid or setgid bit on a file to be replaced. Null when nothing is in
   * the way (a race), so a rerun may finish. Read by path without following a link, only to word the message.
   */
  #blocker(e: Entry, file = e.display): Blocked | null {
    if (!P.startsWith(e.path, this.workspace) || e.path === this.workspace) return null;
    const names = P.names(P.relativize(this.workspace, e.path));
    for (let i = 1; i <= names.length; i++) {
      const rel = names.slice(0, i).join("/"), last = i === names.length, a = look(P.resolve(this.workspace, rel));
      const found = (kind: Blocked["kind"]): Blocked => ({ file, kind, at: last ? file : rel });
      if (a === null) return null;
      if (a.isLink) return found("link");
      if (!last) {
        if (!a.isFolder) return found(a.isFile ? "file" : "other");
      } else if (a.isFolder) return found("folder");
      else if (!a.isFile) return found("other");
      else if (e.existed && a.mode & 0o6000) return found("setid");
    }
    return null;
  }
  /** Why a file wasn't restored, from the refusal, naming it and its folders as the user sees them. */
  #why(e: Entry, x: Error): string {
    if (e.hidden) return e.display + " couldn't be put back";
    const m = x.message.replaceAll(e.path, () => e.display).replaceAll(this.workspace + "/", "");
    return m.startsWith(e.display) ? m : `${e.display}: ${m}`;
  }

  /**
   * The changes made in a turn, as unified diffs of saved versus current content. A file that can't be shown as a diff has a line that says
   * why, and never keeps the others from being shown: the session goes on, and with it /undo.
   */
  diff(turn: number, signal?: AbortSignal): Promise<string> { return this.#run(() => this.#diffing(turn), signal); }
  *#diffing(turn: number): Generator<void, string> {
    let out = "";
    const all = this.#turns.get(turn) ?? new Map<string, Entry>(), seen = new Set<string>();
    for (const e of all.values()) {
      yield;
      seen.add(e.path);
      // On a disk that ignores letter case the file may have another spelling by now, one that the turn changed too.
      const now = this.#nameOnDisk(e.path), other = now === e.path ? undefined : all.get(now);
      // That one shows the whole change when it came first.
      if (other && seen.has(now)) continue;
      // Else this name is gone, though it still leads to the file.
      const d = yield* this.#diffOf(e, other !== undefined && !(e.existed && other.existed));
      out += typeof d === "string" ? d : `${oneLine(e.display)}: ${d.none}, no diff\n`;
    }
    return out;
  }
  *#diffOf(e: Entry, gone: boolean): Generator<void, string | { none: string }> {
    if (e.tooLarge) return { none: "over 10 MB" };
    if (e.hidden) return { none: "on the deny list" };
    if (this.hides(e.path)) return { none: "hidden from the agent by now" };
    let before: Buffer | null, after: Buffer | null;
    try { before = e.blob === null ? null : this.#copied(e); }
    catch { return { none: "its saved copy can't be read" }; }
    if (gone) after = null;
    else try {
      using f = Plain.openForReading(this.workspace, e.path);
      const { size } = f;
      if (size > MAX_BYTES) return { none: "over 10 MB now" };
      after = f.read(0, size);
    } catch (x) {
      if (refused(x)) return { none: "not a plain file any more, or in a folder that can't be read" };
      if (code(x) !== "ENOENT" || !Plain.exists(this.workspace)) return { none: "can't be read now" };
      after = null;
    }
    // The same bytes again, or a file made and gone in this turn.
    if (before === null || after === null ? before === after : before.equals(after)) return "";
    const was = before && (yield* decoded(before)), now = after && (yield* decoded(after));
    if (before !== null && was === null || after !== null && now === null) return { none: `${after === null ? "deleted, " : before === null ? "new, " : ""}not UTF-8 text` };
    return yield* unifying(e.display, was, now);
  }
}
/** Writes a file only the user can read, unless one has the name: false then. */
function writeNew(path: string, data: Uint8Array): boolean {
  let fd: number;
  try { fd = fs.openSync(path, "wx", 0o600); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return false; throw e; }
  try { fs.writeFileSync(fd, data); }
  catch (e) { fs.rmSync(path, { force: true }); throw e; }
  finally { fs.closeSync(fd); }
  return true;
}
/** Writes a file only the user can read: a new one, which then takes the name, whatever has it. */
function writePrivate(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, path);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
