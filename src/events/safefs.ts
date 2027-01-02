// Opening files folder by folder, without following a link and without ever waiting on a pipe: the original's NonBlockingFolder
// (spec 203, D-229) and what it needs of Posix. Whatever touches a workspace file goes through a Folder.
//
// A Folder is an open descriptor, and everything is done to one name inside it, so swapping the path that led there changes
// nothing. How a name inside an open folder is named depends on the system:
//   Linux: /proc/self/fd/N/NAME, with node:fs. It leads into the open folder itself, for every call. The last name is never
//     followed: opens have O_NOFOLLOW, and lstat, mkdir, rename, unlink and rmdir don't follow it.
//   macOS: openat and its relatives, through src/events/libc.ts, as there is no /proc.
import * as fs from "node:fs";
import { onDisk, reason } from "./files.ts";
import { linuxMoveNew, linuxParts, macAt } from "./libc.ts";

const MAC = process.platform === "darwin";

/** The open flags of each system we build for (fcntl.h); those of Linux differ between its two processors. */
export const FLAGS = {
  "linux-x64": { WRONLY: 1, CREAT: 0o100, EXCL: 0o200, NOCTTY: 0o400, NONBLOCK: 0o4000, DIRECTORY: 0o200000, NOFOLLOW: 0o400000, CLOEXEC: 0o2000000 },
  "linux-arm64": { WRONLY: 1, CREAT: 0o100, EXCL: 0o200, NOCTTY: 0o400, NONBLOCK: 0o4000, DIRECTORY: 0o40000, NOFOLLOW: 0o100000, CLOEXEC: 0o2000000 },
  "darwin-arm64": { WRONLY: 1, CREAT: 0x200, EXCL: 0x800, NOCTTY: 0x20000, NONBLOCK: 4, DIRECTORY: 0x100000, NOFOLLOW: 0x100, CLOEXEC: 0x1000000 },
} as const;
const O = (() => {
  const flags = FLAGS[`${process.platform}-${process.arch}` as keyof typeof FLAGS];
  if (flags === undefined) throw new Error(`files can't be opened without blocking on ${process.platform} ${process.arch}`);
  return flags;
})();
const ALWAYS = O.NONBLOCK | O.CLOEXEC | O.NOCTTY;
const S_IFMT = 0o170000;
const KINDS: Record<number, string> = {
  0o100000: "a plain file", 0o040000: "a folder", 0o010000: "a FIFO", 0o020000: "a character device", 0o060000: "a block device", 0o140000: "a socket", 0o120000: "a link",
};

export const code = (e: unknown): string => (e as { code?: string } | null)?.code ?? "";

/** A failure with the system's code, and the message the original gives for it. */
export class FileError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
/** Refused without being read: what has the name isn't a plain file (a FIFO, a device, a socket, a folder or a link). */
export class NotAFile extends FileError {
  /** @param kind what it is instead, such as "a FIFO" */
  constructor(name: string, readonly kind: string) { super("EFTYPE", `${name}: not a plain file (${kind}), refused without reading it`); }
}
/** What has the name isn't the file checked (another file swapped in meanwhile); refused without being read or changed. */
export class NotTheFileChecked extends FileError {
  constructor(name: string) { super("ESTALE", name + ": not the file checked (swapped meanwhile, or a name that isn't valid text here); refused"); }
}

/** What the disk says of a name or a descriptor. */
export class Attributes {
  /** @param key which file it is: its device and number there */
  constructor(readonly key: string, readonly mode: number, readonly links: number, readonly size: number) {}
  get kind(): string { return KINDS[this.mode & S_IFMT] ?? "not a plain file"; }
  get isFile(): boolean { return (this.mode & S_IFMT) === 0o100000; }
  get isFolder(): boolean { return (this.mode & S_IFMT) === 0o040000; }
  get isLink(): boolean { return (this.mode & S_IFMT) === 0o120000; }
  /** The permission bits, without setuid, setgid and the sticky bit. */
  get permissions(): number { return this.mode & 0o777; }
}
type Raw = { dev: bigint; ino: bigint; mode: number | bigint; nlink: number | bigint; size: number | bigint };
const attributesOf = (s: Raw): Attributes => new Attributes(`${BigInt.asUintN(MAC ? 32 : 64, s.dev)}:${BigInt.asUintN(64, s.ino)}`, Number(s.mode), Number(s.nlink), Number(s.size));
/** What has an absolute path, its last name not followed. Only for what is said or compared: by the next call it may be another. */
export const lookAt = (path: string): Attributes => attributesOf(fs.lstatSync(onDisk(path), { bigint: true }));
const ofDescriptor = (fd: number): Attributes => attributesOf(fs.fstatSync(fd, { bigint: true }));

/** A name as a folder's listing has it: text, or its bytes where they aren't valid text (Linux only). */
type Name = string | Buffer;
interface Calls {
  open(dir: number, name: Name, flags: number, mode?: number): number;
  stat(dir: number, name: Name): Raw;
  mkdir(dir: number, name: Name, mode: number): void;
  rename(dir: number, from: string, to: string): void;
  /** From one folder into another. */
  move(dir: number, from: string, other: number, to: string): void;
  /** The same when nothing has the new name. ENOSYS, EINVAL and ENOTSUP say that the system or the file system can't tell. */
  moveNew(dir: number, from: string, other: number, to: string): void;
  readlink(dir: number, name: Name): Name;
  symlink(dir: number, name: Name, leads: Name): void;
  remove(dir: number, name: Name, folder: boolean): void;
  /** The names in the folder that `own` is open on, a part at a time; closes `own`. */
  parts(own: number): Generator<Name[]>;
}
const inside = (dir: number, name: Name): Name => typeof name === "string" ? onDisk(`/proc/self/fd/${dir}/${name}`) : Buffer.concat([Buffer.from(`/proc/self/fd/${dir}/`), name]);
const LINUX: Calls = {
  open: (dir, name, flags, mode) => fs.openSync(inside(dir, name), flags, mode),
  stat: (dir, name) => fs.lstatSync(inside(dir, name), { bigint: true }),
  mkdir: (dir, name, mode) => fs.mkdirSync(inside(dir, name), mode),
  // Where both are one entry, that gets the other spelling.
  rename: (dir, from, to) => { const a = inside(dir, from), b = inside(dir, to); fs.renameSync(a, a === b ? `/proc/self/fd/${dir}/${to}` : b); },
  move: (dir, from, other, to) => { fs.renameSync(inside(dir, from), inside(other, to)); },
  moveNew: linuxMoveNew,
  readlink: (dir, name) => fs.readlinkSync(inside(dir, name), { encoding: "buffer" }),
  symlink: (dir, name, leads) => { fs.symlinkSync(leads, inside(dir, name)); },
  remove: (dir, name, folder) => (folder ? fs.rmdirSync : fs.unlinkSync)(inside(dir, name)),
  parts: own => linuxParts(own, b => named(Buffer.from(b))),
};
/** A name as text, or its bytes where they are none. */
function named(b: Buffer): Name { const s = b.toString(); return Buffer.from(s).equals(b) ? s : b; }
const at: Calls = MAC ? macAt : LINUX;
/** Its names a part at a time, by an own descriptor, as reading them moves its place in it. */
const partsOf = (dir: number): Generator<Name[]> => at.parts(at.open(dir, ".", O.DIRECTORY | ALWAYS));
/** All of them at once. */
const listed = (dir: number): Name[] => MAC ? [...partsOf(dir)].flat() : fs.readdirSync(`/proc/self/fd/${dir}`, { encoding: "buffer" }).map(named);
/** All of them, with a pause after each part, before anything in the folder changes, which some file systems' listings don't bear. */
function* listing(dir: number): Generator<void, Name[]> {
  const all: Name[][] = [];
  for (const part of partsOf(dir)) { all.push(part); yield; }
  return all.flat();
}
/** Sets permissions, where the file system keeps any. */
function keeps(fd: number, permissions: number): void {
  try { fs.fchmodSync(fd, permissions); }
  catch (e) { if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EINVAL"].includes(code(e))) throw e; }
}
/** What a file system does with names and files, as git finds it out (setup.c). */
export interface Takes {
  /** Whether it keeps who may run a file. */
  readonly modes: boolean;
  readonly links: boolean;
  /** Whether names that differ by case alone are one. */
  readonly oneCase: boolean;
  /** macOS: whether two spellings of one letter are one; else false. */
  readonly oneSpelling: boolean;
}

let shown = MAC;
/**
 * Refuses to go on where /proc/self/fd/N isn't what descriptor N is open on: without /proc, or with another one mounted there, every
 * name would seem to be missing. Looked at once, for the first folder opened.
 */
function needProc(fd: number): void {
  if (shown) return;
  try { shown = attributesOf(fs.statSync(`/proc/self/fd/${fd}`, { bigint: true })).key === ofDescriptor(fd).key; }
  catch { /* it isn't there */ }
  if (!shown) throw new FileError("ENOSYS", "/proc doesn't show this program's open files, so no file can be opened safely; mount /proc");
}

let watch: (() => void) | null = null;
/** For tests: runs right before each open of a name that was looked at, so that a test can swap something in there; null to stop. */
export const watchOpens = (w: (() => void) | null): void => { watch = w; };

/** The error for a failed call on `name`; `opening` one that is there, which says more about what is in the way. */
function failed(name: string, e: unknown, opening = false): FileError {
  const c = code(e);
  if (c === "") throw e;
  if (c === "ENOENT" || c === "EACCES" || c === "EEXIST") return new FileError(c, name);
  if (opening && c === "EPERM") return new FileError("EACCES", name);
  if (opening && c === "ELOOP") return new NotAFile(name, "a link");
  if (opening && (c === "ENXIO" || c === "EOPNOTSUPP")) return new NotAFile(name, "a socket or a device");
  return new FileError(c, `${name}: ${reason(e)}`);
}
const folderFailed = (name: string, e: unknown): FileError =>
  code(e) === "ENOTDIR" || code(e) === "ELOOP" ? new FileError("ENOTDIR", name + " (not a folder any more)") : failed(name, e, true);
function tried<T>(name: string, call: () => T): T {
  try { return call(); }
  catch (e) { throw failed(name, e); }
}
/** Gives `fd` to `check`, and closes it when that throws. */
function checked<T>(fd: number, check: () => T): T {
  try { return check(); }
  catch (e) { fs.closeSync(fd); throw e; }
}

/** A plain file held open. */
export class OpenFile implements Disposable {
  #open = true;
  constructor(readonly fd: number) {}
  get size(): number { return this.attributes().size; }
  attributes(): Attributes { return ofDescriptor(this.#still()); }
  /** Up to `max` bytes from `at`; fewer only where the file ends. */
  read(at: number, max: number): Buffer { return bytes(this.#still(), at, max); }
  /** Writes all of it where the last write ended. */
  write(data: Uint8Array): void { for (let at = 0; at < data.length;) at += fs.writeSync(this.#still(), data, at); }
  #still(): number {
    if (!this.#open) throw new FileError("ECLOSED", "closed");
    return this.fd;
  }
  close(): void {
    if (this.#open) fs.closeSync(this.fd);
    this.#open = false;
  }
  [Symbol.dispose](): void { this.close(); }
}

/** A folder held open. Close it. */
export class Folder implements Disposable {
  #open = true;
  private constructor(private readonly fd: number) {}

  /** The folder at a path, which is followed if it is a link. */
  static open(root: string): Folder {
    if (!root.isWellFormed() || root.includes("\0")) throw new FileError("EINVAL", root + ": a path that isn't valid text here; refused");
    let fd: number;
    try { fd = fs.openSync(root, O.DIRECTORY | ALWAYS); }
    catch (e) { throw folderFailed(root, e); }
    return checked(fd, () => { needProc(fd); return new Folder(fd); });
  }

  /** The folder `name` in this one. Its type is read first, so that anything else there (a link, a file, a FIFO) is refused without an open. */
  folder(name: string): Folder {
    const a = this.attributes(name);
    if (!a.isFolder) throw new FileError("ENOTDIR", `${name} (${a.isLink ? "a link" : "not a folder"})`);
    watch?.();
    let fd: number;
    try { fd = at.open(this.fd, name, O.DIRECTORY | O.NOFOLLOW | ALWAYS); }
    catch (e) { throw folderFailed(name, e); }
    return checked(fd, () => {
      if (ofDescriptor(fd).key !== a.key) throw new NotTheFileChecked(name);
      return new Folder(fd);
    });
  }

  /** The plain file `name`, for reading; refused before a byte is read when it isn't one, or isn't the file whose `key` the caller looked at. */
  forReading(name: string, key: string | null): OpenFile { return new OpenFile(this.#file(name, 0, key)); }

  /** Sets the permission bits of the plain file `name`, only when it is the file whose `key` the caller looked at. */
  setPermissions(name: string, permissions: number, key: string | null): void {
    let fd: number;
    try { fd = this.#file(name, 0, key); }
    catch (e) {
      if (code(e) !== "EACCES") throw e;
      // One that may be written but not read. It isn't cut: no O_TRUNC.
      fd = this.#file(name, O.WRONLY, key);
    }
    try { tried(name, () => fs.fchmodSync(fd, permissions)); }
    finally { fs.closeSync(fd); }
  }

  /** What has the name, a link not followed, or this folder itself; opens nothing. */
  attributes(name?: string): Attributes {
    if (name === undefined) return ofDescriptor(this.#still());
    this.#one(name);
    return tried(name, () => attributesOf(at.stat(this.fd, name)));
  }

  /** Every name in it, read at once; one that isn't valid text is given with U+FFFD in it, and opens nothing. */
  names(): string[] { return this.listed().map(([name]) => name); }
  /** The same, each with whether the name is valid text. */
  listed(): [name: string, isText: boolean][] { return tried(".", () => listed(this.#still())).map(n => [String(n), typeof n === "string"]); }
  /** The same a part at a time, about a thousand, for a folder that may hold any number: its reader may stop or pause after each. */
  *parts(): Generator<string[]> {
    const parts = tried(".", () => partsOf(this.#still()));
    try { for (const part of parts) yield part.map(String); }
    catch (e) { throw failed(".", e); }
  }

  /** A new file, for writing; refused when anything has the name. The umask may narrow its `permissions`. */
  createNew(name: string, permissions = 0o666): OpenFile {
    this.#one(name);
    return new OpenFile(tried(name, () => at.open(this.fd, name, O.WRONLY | O.CREAT | O.EXCL | O.NOFOLLOW | O.CLOEXEC, permissions)));
  }
  /** A new folder; refused when anything has the name. */
  createFolder(name: string): void {
    this.#one(name);
    tried(name, () => at.mkdir(this.fd, name, 0o777));
  }
  /** Renames `from` to `to`, over what has that name; follows neither. */
  rename(from: string, to: string): void {
    this.#one(from);
    this.#one(to);
    tried(from, () => at.rename(this.fd, from, to));
  }
  /**
   * Moves `from` into another open folder of the same file system, under a name that nothing has there; follows neither. EEXIST when something has it.
   *
   * @param renames the rename that replaces nothing; a test gives that of a system without one
   */
  moveInto(from: string, other: Folder, to: string, renames: Calls["moveNew"] = (...a) => { at.moveNew(...a); }): void {
    this.#one(from);
    other.#one(to);
    try { renames(this.fd, from, other.fd, to); }
    catch (e) {
      if (!["ENOSYS", "EINVAL", "ENOTSUP"].includes(code(e))) throw failed(to, e);
      // Without such a rename one right after a look. It still replaces nothing but an empty folder by a folder.
      if (tried(to, () => other.#has(to))) throw new FileError("EEXIST", to);
      tried(to, () => at.move(this.fd, from, other.fd, to));
    }
  }
  #has(name: Name): boolean {
    try { at.stat(this.fd, name); return true; }
    catch (e) { if (code(e) === "ENOENT") return false; throw e; }
  }
  /**
   * Copies the folder `from` into another open folder, under a name that nothing has there: folders, plain files and links, each made anew with its
   * permissions, and no link followed. Anything else in it, or a folder that isn't empty right after it was made, ends the copy with an error; what was copied
   * stays. Pauses between names and pieces: run it with `inSlices`.
   */
  *copyingInto(from: string, other: Folder, to: string): Generator<void, void> {
    this.#one(from);
    other.#one(to);
    const open: { source: Folder; copy: Folder; names: Name[] }[] = [], piece = Buffer.allocUnsafe(1 << 20);
    function* enter(source: Folder, name: Name, into: Folder, as: Name): Generator<void, void> {
      watch?.();
      const own = new Folder(at.open(source.fd, name, O.DIRECTORY | O.NOFOLLOW | ALWAYS));
      try {
        at.mkdir(into.fd, as, 0o700);
        watch?.();
        const copy = new Folder(at.open(into.fd, as, O.DIRECTORY | O.NOFOLLOW | ALWAYS));
        open.push({ source: own, copy, names: [] });
        for (const part of partsOf(copy.fd)) if (part.length > 0) throw new NotTheFileChecked(String(as));
        open.at(-1)!.names = yield* listing(own.fd);
      } catch (e) { own.close(); throw e; }
    }
    let now: Name = to;
    try {
      yield* enter(this, from, other, to);
      for (let here = open.at(-1); here !== undefined; here = open.at(-1)) {
        yield;
        const name = here.names.pop(), { source, copy } = here;
        if (name === undefined) {
          // It keeps the setgid bit that it may have from the folder above.
          keeps(copy.fd, source.attributes().permissions | copy.attributes().mode & 0o2000);
          open.pop();
          source.close();
          copy.close();
          continue;
        }
        now = name;
        const a = attributesOf(at.stat(source.fd, name));
        if (a.isFolder) yield* enter(source, name, copy, name);
        else if (a.isLink) at.symlink(copy.fd, name, at.readlink(source.fd, name));
        else if (a.isFile) {
          watch?.();
          using read = new OpenFile(at.open(source.fd, name, O.NOFOLLOW | ALWAYS));
          using write = new OpenFile(at.open(copy.fd, name, O.WRONLY | O.CREAT | O.EXCL | O.NOFOLLOW | O.CLOEXEC, 0o600));
          const next = (): number => fs.readSync(read.fd, piece, 0, piece.length, null);
          for (let n = next(); n > 0; n = next()) { write.write(piece.subarray(0, n)); yield; }
          keeps(write.fd, a.permissions);
        } else throw new NotAFile(String(name), a.kind);
      }
    } catch (e) { throw e instanceof FileError ? e : failed(String(now), e); }
    finally { for (const { source, copy } of open) { source.close(); copy.close(); } }
  }

  /** What its file system does, tried in a folder of a name that nobody has, which goes again. */
  takes(): Takes {
    const name = ".jharness-" + crypto.randomUUID();
    this.createFolder(name);
    try {
      using look = this.folder(name);
      using file = look.createNew("name");
      const { mode } = file.attributes();
      keeps(file.fd, (mode ^ 0o100) & 0o777);
      const modes = file.attributes().mode !== mode && (mode & 0o100) === 0;
      let links = true;
      try { at.symlink(look.fd, "link", "name"); } catch { links = false; }
      if (MAC) look.createNew("\u00e9").close();
      return { modes, links, oneCase: look.#has("NAME"), oneSpelling: MAC && look.#has("e\u0301") };
    } finally { for (const _ of this.deletingIn(name)); }
  }

  /** Removes a name (not a folder's), a link itself. */
  deleteFile(name: string): void {
    this.#one(name);
    tried(name, () => at.remove(this.fd, name, false));
  }
  /** Removes an empty folder, not following a link. */
  deleteFolder(name: string): void {
    this.#one(name);
    tried(name, () => at.remove(this.fd, name, true));
  }

  close(): void {
    if (this.#open) fs.closeSync(this.fd);
    this.#open = false;
  }
  [Symbol.dispose](): void { this.close(); }

  #still(): number {
    if (!this.#open) throw new FileError("ECLOSED", "closed");
    return this.fd;
  }
  /** Refuses all but one name in an open folder: a separator, "." and "..", and text that would name another file on the disk. */
  #one(name: string): void {
    this.#still();
    if (name === "" || name === "." || name === ".." || /[/\0]/.test(name)) throw new FileError("EINVAL", name + ": not one name in the folder");
    if (!name.isWellFormed()) throw new FileError("EINVAL", name + ": a name that isn't valid text here; refused");
  }
  /** Opens `name` without waiting and gives its descriptor only when it is the plain file with `key`. */
  #file(name: string, how: number, key: string | null): number {
    this.#one(name);
    watch?.();
    let fd: number;
    try { fd = at.open(this.fd, name, how | O.NOFOLLOW | ALWAYS); }
    catch (e) { throw failed(name, e, true); }
    return checked(fd, () => {
      const a = ofDescriptor(fd);
      if (!a.isFile) throw new NotAFile(name, a.kind);
      if (a.key !== key) throw new NotTheFileChecked(name);
      return fd;
    });
  }

  /** Removes `name` when it isn't a folder: whether it is gone. A folder is opened and returned, to be emptied first. */
  #deleteOrEnter(name: Name): boolean | Folder {
    try {
      if (attributesOf(at.stat(this.fd, name)).isFolder) {
        // A folder whose name isn't text can't be opened by it safely, so it stays.
        if (typeof name !== "string") return false;
        try { return this.folder(name); }
        // Swapped since it was looked at: what has the name now is a link or a file, or stays.
        catch (e) { if (code(e) !== "ENOTDIR" && !(e instanceof NotTheFileChecked)) throw e; }
      }
      at.remove(this.fd, name, false);
      return true;
    } catch (e) { return goneFor(e); }
  }
  /** Every name in it; null when it can't be read. */
  *#namesToDelete(): Generator<void, Name[] | null> {
    try {
      // What a read-only folder of the user's holds (a Go module cache's) can't be deleted before.
      if (!(this.attributes().mode & 0o200)) fs.fchmodSync(this.fd, 0o700);
      return yield* listing(this.fd);
    } catch (e) {
      if (code(e) === "") throw e;
      return null;
    }
  }
  /**
   * Removes the folder at an absolute path and all it holds, as far as it can; whether it is gone. Every folder is opened from the
   * one above it, and every name is removed in the open folder that held it. So a process that swaps a folder for a link meanwhile
   * sends nothing elsewhere: the link itself is removed. Pauses between names: run it with `inSlices`, or `atOnce` at the end.
   */
  static *deletingTree(root: string): Generator<void, boolean> {
    const cut = root.lastIndexOf("/"), top = root.slice(cut + 1);
    if (cut < 0 || top === "" || top === "." || top === "..") return false;
    try { return yield* Folder.open(root.slice(0, cut) || "/").#deleting(top); }
    catch (e) {
      if (code(e) === "") throw e;
      return fs.lstatSync(root, { throwIfNoEntry: false }) === undefined;
    }
  }
  /** The same for one name in this open folder, which stays open. */
  *deletingIn(name: string): Generator<void, boolean> {
    this.#one(name);
    return yield* new Folder(tried(name, () => at.open(this.fd, ".", O.DIRECTORY | ALWAYS))).#deleting(name);
  }
  /** Closes this folder at its end. */
  *#deleting(top: string): Generator<void, boolean> {
    /** The folders being emptied, each in the one before it: a tree may be deeper than calls can nest. */
    const open: { folder: Folder; name: string; names: Name[]; all: boolean }[] = [];
    try {
      open.push({ folder: this, name: "", names: [top], all: true });
      for (;;) {
        yield;
        const here = open.at(-1)!, name = here.names.pop();
        if (name !== undefined) {
          const got = here.folder.#deleteOrEnter(name);
          if (got instanceof Folder) {
            const inside: typeof open[number] = { folder: got, name: name as string, names: [], all: false };
            open.push(inside);
            const names = yield* got.#namesToDelete();
            if (names !== null) [inside.names, inside.all] = [names, true];
          } else if (!got) here.all = false;
          continue;
        }
        if (open.length === 1) return here.all;
        open.pop();
        here.folder.close();
        const above = open.at(-1)!;
        try {
          if (here.all) at.remove(above.folder.fd, here.name, true);
          else above.all = false;
        } catch (e) { if (!goneFor(e)) above.all = false; }
      }
    } finally { for (const { folder } of open) folder.close(); }
  }
}
/** Whether a failed delete says that the name is gone already. */
function goneFor(e: unknown): boolean {
  if (code(e) === "") throw e;
  return code(e) === "ENOENT";
}

/** Up to `max` bytes from `at`. */
export function bytes(fd: number, at: number, max: number): Buffer {
  const b = Buffer.allocUnsafe(max);
  let n = 0;
  while (n < max) {
    const got = fs.readSync(fd, b, n, max - n, at + n);
    if (!got) break;
    n += got;
  }
  return b.subarray(0, n);
}

/**
 * A descriptor of the folder or file at an absolute path, for handing on, not for reading (O_PATH). Linux only. Opened from /
 * one name at a time; a link on the way fails with ENOTDIR, and one at the end is opened itself. A folder, the last name too, is
 * opened as one, so an automount point is mounted first.
 */
export function place(path: string): number {
  const O_PATH = 0o10000000 | O.NOFOLLOW | O.CLOEXEC;
  let fd = fs.openSync("/", O_PATH | O.DIRECTORY);
  const names = path.split("/").slice(1);
  try {
    needProc(fd);
    names.forEach((name, i) => {
      let next: number;
      try { next = LINUX.open(fd, name, O_PATH | O.DIRECTORY); }
      catch (e) {
        if (i < names.length - 1 || code(e) !== "ENOTDIR") throw e;
        next = LINUX.open(fd, name, O_PATH);
      }
      fs.closeSync(fd);
      fd = next;
    });
    return fd;
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}
