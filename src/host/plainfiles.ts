// Reads, writes and deletes workspace files without following a link in any part of their path. Another process may change the
// workspace between the file policy's check and the call, so the path is checked again as it is used: every folder from the root
// down is opened in the one above it (src/events/safefs.ts), and the file in the last one, so a folder swapped for a link, a FIFO
// or anything else at any moment is refused at once.
//
// An existing file is never written. Its new text goes to a new file in the same folder, which then replaces it by a rename there.
// A file with more than one name is refused where another name may lie outside. A write or delete either completes or leaves the
// file as it was. Permission bits are kept; times aren't, as the file is a new one.
import { randomBytes } from "node:crypto";
import { accessSync, constants } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { type Attributes, code, FileError, Folder, lookAt, NotAFile, NotTheFileChecked, type OpenFile } from "../events/safefs.ts";
import { PathError } from "../security/workspace.ts";

/** A path that isn't plain any more: a folder became a link, a file or a FIFO, or a new file appeared. */
export class NotPlain extends Error {
  /** @param wrote whether the file's old text is gone from its place by this very write, so that only a copy still has it */
  constructor(message: string, readonly wrote = false, options?: ErrorOptions) { super(message, options); }
}

/**
 * For tests, called at each stage: `mkdir` right before a missing folder is made and `made` right after, `folder` right before each folder on the way is
 * opened, `open` and `read` right before a file or a replaced file's old text is read, `created` after a new file is written,
 * `filled` after a replacing file is written, `chmod` right before its permission bits are looked at again, `rename` right before
 * it is renamed over the old one, `renamed` right after, `kept` when `keep` has
 * read the file and not yet its permission bits.
 */
export type Stage = "mkdir" | "made" | "folder" | "open" | "read" | "created" | "filled" | "chmod" | "rename" | "renamed" | "kept";
type Hook = (at: Stage) => void;
const noHook: Hook = () => {};

export interface Writing {
  /** The permission bits the file gets from its creation, so that its text is never readable by more people than they say; null or left out for the old file's, or the default for a new one. */
  permissions?: number | null;
  /**
   * For /undo: a file with a second name (a hard link) is replaced too. That is safe: the rename gives only this name the new text
   * and never writes the file's other names. The old text isn't read, as what is put back after a swap is the restored text itself.
   */
  restoring?: boolean;
  at?: Hook;
}

/** Whether the file exists as anything, a link included, without following one. */
export const exists = F.isThere;
/** Whether `path`, its last part not followed, is the file with this key. */
function leadsTo(path: string, key: string): boolean {
  try { return lookAt(path).key === key; }
  catch { return false; }
}

/** The file's path below the root, part by part; the root itself and paths outside it are refused. */
function parts(root: string, file: string): string[] {
  if (P.normalize(file) !== file || !P.startsWith(file, root) || file === root) throw new PathError(file + " is outside the workspace");
  return P.names(P.relativize(root, file));
}
/**
 * Runs `use` with the folder that holds the file, opened part by part from the root without following links, and the file's name.
 * With `create` missing folders are made.
 */
function inFolder<T>(root: string, file: string, create: boolean, at: Hook, use: (dir: Folder, name: string) => T): T {
  const names = parts(root, file), last = names.pop()!;
  let dir = Folder.open(root), path = root;
  try {
    for (const name of names) {
      const parent = path;
      path = P.resolve(parent, name);
      at("folder");
      let next: Folder;
      try { next = dir.folder(name); }
      catch (e) {
        if (code(e) !== "ENOENT") throw notAFolder(path, e);
        if (!create) throw e;
        next = made(dir, parent, name, path, at);
      }
      dir.close();
      dir = next;
    }
    return use(dir, last);
  } finally { dir.close(); }
}
const notAFolder = (path: string, e: unknown): unknown => e instanceof FileError ? new NotPlain(`${path} isn't a plain folder: ${e.message}`, false, { cause: e }) : e;
/**
 * Makes the missing folder `name` in `dir` and opens it. It is made in the open folder, so never elsewhere; when the path to `dir`
 * leads to another folder by then, the file asked for isn't there any more, so nothing is made.
 */
function made(dir: Folder, parent: string, name: string, path: string, at: Hook): Folder {
  const { key } = dir.attributes();
  at("mkdir");
  if (!leadsTo(parent, key)) throw new NotPlain(parent + " changed while the edit was written");
  try { dir.createFolder(name); }
  catch (e) {
    // Someone made it meanwhile; opening it below checks what it is.
    if (code(e) !== "EEXIST") throw code(e) === "EACCES" ? new FileError("EACCES", path) : e;
  }
  at("made");
  if (!leadsTo(parent, key)) throw new NotPlain(`${parent} changed while its folder ${name} was made`);
  try { return dir.folder(name); }
  catch (e) { throw notAFolder(path, e); }
}

/** Writes `data` to `file`, creating its missing folders. With `create` the file must not exist yet; else it must be a plain file. */
export function write(root: string, file: string, data: Uint8Array, create: boolean, { permissions = null, restoring = false, at = noHook }: Writing = {}): boolean {
  return inFolder(root, file, true, at, (dir, name) => {
    if (!create) return replace(dir, name, file, data, restoring, permissions, at);
    createFile(dir, name, file, data, permissions, at);
    return false;
  });
}
/** For /undo: `write` with `restoring`. Returns whether the file replaced had other names. */
export const restore = (root: string, file: string, data: Uint8Array, create: boolean, permissions: number | null): boolean =>
  write(root, file, data, create, { permissions, restoring: true });
/** Writes `data` to `file`, new or not; a file with other names gets only this one replaced. */
export function save(root: string, file: string, data: Uint8Array, permissions: number | null = null): void {
  const create = !exists(file);
  if (!create) {
    try { accessSync(F.onDisk(file), constants.W_OK); }
    // The rename would replace a file whose mode keeps it from being written.
    catch { throw new FileError("EACCES", file + ": the file isn't writable"); }
  }
  restore(root, file, data, create, permissions);
}

/**
 * A new file: refused, changing nothing, when anything has the name; removed again when it can't be filled. Once written, the name
 * must still be the very file created; a link put there meanwhile is removed, never followed.
 */
function createFile(dir: Folder, name: string, file: string, data: Uint8Array, permissions: number | null, at: Hook): void {
  let made: OpenFile;
  try { made = dir.createNew(name, permissions ?? undefined); }
  catch (e) { throw code(e) === "EEXIST" ? new NotPlain(file + " appeared while the edit waited") : e; }
  using open = made;
  const key = fill(dir, name, open, data);
  at("created");
  if (!ours(dir, name, key)) {
    unlinkIfNotAFile(dir, name);
    throw new NotPlain(file + " was swapped while the edit was written; nothing was written there");
  }
  // The umask may have narrowed them at creation, never widened.
  if (permissions === null || dir.attributes(name).permissions === permissions) return;
  try { dir.setPermissions(name, permissions, key); }
  catch (e) { throw swapped(e) ? new NotPlain(file + " was swapped while its permission bits were set") : e; }
}
const swapped = (e: unknown): boolean => e instanceof NotAFile || e instanceof NotTheFileChecked;

/**
 * An existing plain file's text replaced by a new file renamed over it, in the same folder. The new file gets its permission bits
 * from its creation; a file with setuid or setgid is refused, as the rename would drop them. Returns whether it had other names.
 */
function replace(dir: Folder, name: string, file: string, data: Uint8Array, restoring: boolean, wanted: number | null, at: Hook): boolean {
  const before = plainFile(dir, name, file, restoring);
  if (before.mode & 0o6000) throw new NotPlain(file + " has the setuid or setgid bit, which replacing it would drop");
  const permissions = wanted ?? before.permissions;
  // The old file is held open, so that its text can be put back if the name is swapped while it is replaced; it is read only then.
  if (!restoring) at("read");
  using old = restoring ? null : openPlain(dir, name, file, before.key, MAX_WHOLE);
  // Short and fixed in length, so a long file name can't make it too long for the system.
  const tmp = `.jh-${randomBytes(8).toString("hex")}.tmp`;
  using written = dir.createNew(tmp, permissions);
  const refused = (): NotPlain => new NotPlain(file + "'s new text was swapped before it replaced the file; nothing was replaced");
  let moved = false;
  try {
    const key = fill(dir, tmp, written, data);
    at("filled");
    // The temporary name must still be the file written, and the target the file checked.
    if (!ours(dir, tmp, key)) throw refused();
    // The umask may have narrowed the bits at creation (never widened). Set again only then, on the very file written.
    at("chmod");
    let made: Attributes;
    try { made = dir.attributes(tmp); }
    catch (e) { throw e instanceof FileError ? refused() : e; }
    if (!made.isFile || made.key !== key) throw refused();
    if (made.permissions !== permissions) {
      try { dir.setPermissions(tmp, permissions, key); }
      catch (e) { throw swapped(e) ? refused() : e; }
    }
    if (plainFile(dir, name, file, restoring).key !== before.key) throw new NotPlain(file + " was replaced while the edit was written");
    at("rename");
    dir.rename(tmp, name);
    moved = true;
    at("renamed");
    // And after the rename, the name must be that file: anything else was swapped in, so it is taken back.
    if (!ours(dir, name, key)) {
      const why = putOldBack(dir, name, old ?? data, permissions);
      const text = old ? "its old text" : "the text written", back = old ? "put back" : "put there again";
      throw new NotPlain(`${file} was swapped while the edit was written; ${text} ${why === null ? "was " + back : `couldn't be ${back} (${why})`}`, !old
        || why !== null);
    }
    return before.links > 1;
  } finally {
    if (!moved) {
      // Its own new file, or what was swapped in for it, removed without being followed. It is gone already, or left only if the
      // folder itself went away.
      try { dir.deleteFile(tmp); } catch { /* the reason thrown above says more */ }
    }
  }
}

/** Whether `name` is still the plain file with this key, not following a link. */
function ours(dir: Folder, name: string, key: string): boolean {
  try {
    const a = dir.attributes(name);
    return a.isFile && a.key === key;
  } catch { return false; }
}
/** Removes `name` when it is a link or another non-file, never following it; leaves plain files and folders. */
function unlinkIfNotAFile(dir: Folder, name: string): void {
  try {
    const a = dir.attributes(name);
    if (!a.isFile && !a.isFolder) dir.deleteFile(name);
  } catch { /* gone already, or not removable: nothing is written there either way */ }
}
/**
 * After a swap at `name`: removes a link put there and writes the old text back as a new plain file. Returns null when it is
 * back; otherwise why not, such as another file holding the name.
 */
function putOldBack(dir: Folder, name: string, old: Uint8Array | OpenFile, permissions: number): string | null {
  unlinkIfNotAFile(dir, name);
  try {
    using made = dir.createNew(name, permissions);
    fill(dir, name, made, old);
    return null;
  } catch (e) { return code(e) === "EEXIST" ? "something else has the name now, left as it is" : (e as Error).message; }
}
/** How much of a file is copied at a time. */
const COPY_BYTES = 1 << 20;
/**
 * Writes a file this call just created; removes it again if that fails. Returns its key, which names it only while it is open: once
 * a deleted file is closed, a disk may give its number to the next new one.
 */
function fill(dir: Folder, name: string, f: OpenFile, data: Uint8Array | OpenFile): string {
  try {
    if (data instanceof Uint8Array) f.write(data);
    else for (let at = 0, { size } = data; at < size; at += COPY_BYTES) f.write(data.read(at, Math.min(COPY_BYTES, size - at)));
    return f.attributes().key;
  } catch (e) {
    try { dir.deleteFile(name); } catch { /* it was ours and new; the error thrown says the write failed */ }
    throw code(e) === "" || e instanceof FileError ? e : new FileError(code(e), F.reason(e));
  }
}

/** The attributes of `name`, when it is a plain file with one name (or any number, with `otherNames`); refused otherwise. */
function plainFile(dir: Folder, name: string, file: string, otherNames: boolean): Attributes {
  let a: Attributes;
  try { a = dir.attributes(name); }
  catch (e) { throw code(e) === "ENOENT" ? new NotPlain(file + " is gone") : e; }
  if (!a.isFile) throw new NotPlain(file + " isn't a plain file any more");
  if (!otherNames && a.links > 1) throw new NotPlain(file + " has more than one name (a hard link), so it may be a file outside the workspace too");
  return a;
}

/** The largest file that is read or replaced whole: as much as a Java array holds, the original's limit. */
const MAX_WHOLE = 2 ** 31 - 17;
/** Opens the plain file `name` of at most `max` bytes; a FIFO or another non-file is refused at once. */
function openPlain(dir: Folder, name: string, file: string, key: string, max: number): OpenFile {
  let opened: OpenFile;
  try { opened = dir.forReading(name, key); }
  catch (e) {
    if (e instanceof NotAFile) throw new NotPlain(`${file} isn't a plain file any more (${e.kind})`);
    if (e instanceof NotTheFileChecked) throw new NotPlain(file + " changed while it was read");
    throw code(e) === "ENOENT" ? new NotPlain(`${file} is gone: ${(e as Error).message}`) : e;
  }
  const why = !ours(dir, name, key) ? " changed while it was read" : opened.size > max ? " is too large" : null;
  if (why === null) return opened;
  opened.close();
  throw new NotPlain(file + why);
}
function readOpen(dir: Folder, name: string, file: string, key: string, max: number): Buffer {
  using f = openPlain(dir, name, file, key, max);
  return f.read(0, Math.min(f.size, max));
}

/** Looks at the plain file and gives it to `use`; null when it or a folder on the way isn't there. */
function looking<T>(root: string, file: string, at: Hook, use: (dir: Folder, name: string, a: Attributes) => T): T | null {
  try {
    return inFolder(root, file, false, at, (dir, name) => {
      const a = dir.attributes(name);
      if (!a.isFile) throw new NotPlain(file + " isn't a plain file");
      return use(dir, name, a);
    });
  } catch (e) {
    if (code(e) === "ENOENT" && exists(root)) return null;
    throw e;
  }
}
/** The plain file's bytes; null when nothing has the name; refused (NotPlain) for a link, a FIFO or anything else. */
export const read = (root: string, file: string, at: Hook = noHook): Buffer | null => looking(root, file, at, (dir, name, a) => {
  at("open");
  return readOpen(dir, name, file, a.key, MAX_WHOLE);
});
export interface Kept { data: Buffer; permissions: number }
/** As `read`, with the permission bits the same file has once it is read, so bits narrowed meanwhile count. Over `max` bytes it is refused. */
export const keep = (root: string, file: string, { max = MAX_WHOLE, at = noHook }: { max?: number; at?: Hook } = {}): Kept | null => looking(root, file, at, (dir, name, a) => {
  const data = readOpen(dir, name, file, a.key, max);
  at("kept");
  let now: Attributes | null = null;
  try { now = dir.attributes(name); }
  catch (e) { if (code(e) !== "ENOENT") throw e; }
  if (now?.key !== a.key) throw new NotPlain(file + " changed while it was read");
  return { data, permissions: now.permissions };
});
/**
 * The plain file opened for reading, so the file read is at the very path the file policy checked. Throws a FileError with ENOENT
 * when nothing has the name, and NotPlain when a folder on the way or the file isn't plain any more. Close it.
 */
export function openForReading(root: string, file: string): OpenFile {
  return inFolder(root, file, false, noHook, (dir, name) => {
    const a = dir.attributes(name);
    if (!a.isFile) throw new NotPlain(`${file} isn't a plain file${a.isLink ? " (a link)" : ""}`);
    try { return dir.forReading(name, a.key); }
    catch (e) {
      if (e instanceof NotAFile) throw new NotPlain(`${file} isn't a plain file any more (${e.kind})`);
      throw e instanceof NotTheFileChecked ? new NotPlain(file + " changed while it was opened") : e;
    }
  });
}

/** Deletes the plain file; with `otherNames` also one with a second name (a hard link), of which only this name goes. */
export const remove = (root: string, file: string, otherNames: boolean): void => inFolder(root, file, false, noHook, (dir, name) => {
  plainFile(dir, name, file, otherNames);
  dir.deleteFile(name);
});
/** Gives the file this very name, where the disk ignores letter case and finds it under the name `was`. */
export const respell = (root: string, file: string, was: string): void => inFolder(root, file, false, noHook, (dir, name) => dir.rename(was, name));
/** Deletes the empty folder. */
export const removeFolder = (root: string, folder: string): void => inFolder(root, folder, false, noHook, (dir, name) => dir.deleteFolder(name));
/**
 * What lies in the folder: every name with its attributes, until `enough` of an entry says that no more is needed. One whose name isn't valid text has none and
 * is the last. Neither the folder nor one on the way is followed if it is a link.
 */
export function* entries(root: string, folder: string, enough: (a: Attributes) => boolean): Generator<void, [name: string, a: Attributes | null][]> {
  using dir = inFolder(root, folder, false, noHook, (d, name) => d.folder(name));
  const out: [string, Attributes | null][] = [];
  for (const [i, [name, isText]] of dir.listed().entries()) {
    if (i % 64 === 63) yield;
    const a = isText ? dir.attributes(name) : null;
    out.push([name, a]);
    if (a === null || enough(a)) break;
  }
  return out;
}
/** Whether the path is what a listing shows for a name beside it that isn't valid text, with U+FFFD for what isn't. */
export const isOddName = (root: string, path: string): boolean => path.includes("\ufffd")
  && inFolder(root, path, false, noHook, (dir, name) => dir.listed().some(([n, isText]) => !isText && n === name));
