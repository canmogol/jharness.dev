// Spec 271: where git makes a clone: a folder of this clone's own, in which no other process that JHarness starts can write. The finished clone goes from there
// to its place in the workspace, where every process writes.
import { randomUUID } from "node:crypto";
import { chmodSync, chownSync, closeSync, fstatSync, mkdirSync, openSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import * as F from "../events/files.ts";
import { hostId, hostOf, lock } from "../events/libc.ts";
import * as P from "../events/paths.ts";
import { alone } from "../events/privatefile.ts";
import { code, FileError, Folder, type OpenFile, type Takes } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import { Cancel } from "./cancel.ts";
import { OperationException } from "./operationexception.ts";
import { clonesIn, type Policy } from "./policy.ts";

export interface CloneFolder {
  /** Where git works: for it this is the workspace. */
  readonly path: string;
  /** For what else this git alone may read. */
  readonly settings: string;
  /** All of it, which is the clone's git's own. */
  readonly all: string;
  /** What this file system and that of the clone's place do, when there are two. */
  readonly disks: { readonly here: Takes; readonly there: Takes } | null;
  /** Removes it and what is still in it; best effort. */
  close(): Promise<void>;
}
/** For tests without a second disk: every place is on another one than ~/.jharness, and this is how the two differ from the usual. */
let other: { readonly here?: Partial<Takes>; readonly there?: Partial<Takes> } | null = null;
const USUAL: Takes = { modes: true, links: true, oneCase: false, oneSpelling: false };
export const otherDiskForTests = (o: typeof other): void => { other = o; };
const FULL = ["ENOSPC", "EDQUOT"];

/**
 * A new folder for a clone that goes to `place`, always in ~/.jharness: nowhere else is closed to every other process on both systems.
 *
 * @throws OperationException when it can't be made
 */
export async function make(p: Policy, place: string): Promise<CloneFolder> {
  try { return await makes(p, place); }
  catch (e) {
    const c = code(e);
    if (c === "") throw e;
    throw new OperationException(`can't make a folder for the clone: ${FULL.includes(c) ? "the disk is full" : c}`, { cause: e });
  }
}
async function makes(p: Policy, place: string): Promise<CloneFolder> {
  if (p.state === null) throw new OperationException("can't make a folder for the clone: there is no ~/.jharness");
  const clones = clonesIn(p.state), name = randomUUID(), all = P.resolve(clones, name), path = P.resolve(all, "clone"), settings = P.resolve(all, "settings");
  mkdirSync(clones, { recursive: true, mode: 0o700 });
  chmodSync(clones, 0o700);
  // While nobody sweeps, as the lock isn't held from the file's first moment.
  const held = await alone(clones, () => {
    const fd = openSync(all + LOCK, "wx", 0o600);
    try {
      writeFileSync(fd, hostId());
      lock(fd);
      for (const d of [all, path, settings]) mkdirSync(d, { mode: 0o700 });
      return fd;
    } catch (e) {
      closeSync(fd);
      rmSync(all + LOCK, { force: true });
      throw e;
    }
  });
  const close = async (): Promise<void> => {
    try {
      await inSlices(Folder.deletingTree(all));
      // While the folder is there, the file says whose it is.
      if (!F.isThere(all)) rmSync(all + LOCK, { force: true });
    } finally { closeSync(held); }
  };
  try {
    const above = F.existing(place), to = statSync(above);
    belongs(path, to);
    const disks = other ? { here: { ...USUAL, ...other.here }, there: { ...USUAL, ...other.there } }
      : statSync(path).dev === to.dev ? null : { here: looks(path), there: looks(above) };
    for (const k of ["modes", "links"] as const) if (disks !== null && disks.there[k] && !disks.here[k])
      throw new OperationException("can't clone here: ~/.jharness, where a clone is made, is on a disk without "
        + `${k === "links" ? "links" : "permissions"}, and this folder isn't`);
    return { path, settings, all, disks, close };
  } catch (e) { await close(); throw e; }
}
function looks(path: string): Takes { using d = Folder.open(path); return d.takes(); }
/** What is made in a folder of a team gets its group: on Linux below one with the setgid bit, on macOS everywhere. */
function belongs(path: string, { gid, mode }: Stats): void {
  const mac = process.platform === "darwin", passes = (mode & 0o2000) !== 0;
  if (!mac && !passes) return;
  try {
    chownSync(path, process.getuid!(), gid);
    if (!mac) chmodSync(path, 0o2700);
  } catch (e) { if (!["EPERM", "EINVAL"].includes(code(e))) throw e; } // the user isn't in that group, or this container doesn't know it
}

/** Beside each folder a file, which its JHarness has locked as long as it runs. It names the machine, as a lock may hold on that one alone in a shared home. */
const LOCK = ".lock", OURS = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.lock$/;
/** Longer than any clone takes: a copy of this machine may share its home, and its locks may not reach here. */
const A_DAY = 86_400_000;
/** Removes what a JHarness that is gone has left, and nothing else: not what another machine made, or what nobody can say of whether it is in use. */
export async function sweep(state: string): Promise<void> {
  const clones = clonesIn(state);
  if (!F.isRealDirectory(clones)) return;
  using dir = Folder.open(clones);
  const left = await alone(clones, () => dir.names().filter(n => OURS.test(n)).flatMap(n => {
    let file: OpenFile | null = null;
    try {
      file = dir.forReading(n, dir.attributes(n).key);
      const whose = hostOf(file.read(0, 200).toString()), old = Date.now() - fstatSync(file.fd).mtimeMs > A_DAY;
      if ((whose === "this start" || whose !== null && old) && lock(file.fd) === "ours") return [{ n, file }];
    } catch (e) { if (code(e) === "") throw e; } // no file, or not ours to read
    file?.close();
    return [];
  })).catch(() => []); // another JHarness is at it
  for (const { n, file } of left) try {
    if (await inSlices(dir.deletingIn(n.slice(0, -LOCK.length)))) dir.deleteFile(n);
  } catch (e) { if (code(e) === "") throw e; } finally { file.close(); }
}

/** A clone that couldn't be put in its place, and why. */
export class NotPlaced extends OperationException {}
function what(e: FileError): string {
  if (FULL.includes(e.code)) return "the disk of the workspace is full";
  const says = new Map([["EEXIST", " is there by now"], ["ENOENT", " is gone"], ["EACCES", " can't be written"]]).get(e.code);
  return e.message + (says ?? "");
}

/**
 * Puts the folder `made` at `as`, a path in the workspace's `root`. Every folder above is opened in the one above it, and made when it isn't there; no link is
 * followed, and nothing that is there is replaced. On another file system the clone is copied, in `ms` at most; what was copied goes again when that fails.
 *
 * @throws NotPlaced and then nothing of it is there
 */
export async function put(made: string, root: string, as: string, ms: number): Promise<void> {
  const names = as.split("/"), last = names.pop()!, open = [Folder.open(root)], ours: { readonly above: Folder; readonly name: string }[] = [];
  try {
    for (const name of names) {
      const above = open.at(-1)!;
      try {
        above.createFolder(name);
        ours.push({ above, name });
      } catch (e) { if (code(e) !== "EEXIST") throw e; }
      open.push(above.folder(name));
    }
    const into = open.at(-1)!;
    using from = Folder.open(P.parent(made)!);
    try {
      if (other) throw new FileError("EXDEV", last);
      from.moveInto(P.fileName(made)!, into, last);
    }
    catch (e) {
      if (code(e) !== "EXDEV") throw e;
      await copy(from, P.fileName(made)!, into, last, ms);
    }
    ours.length = 0;
  } catch (e) { throw e instanceof FileError ? new NotPlaced(what(e), { cause: e }) : e; }
  finally {
    for (const { above, name } of ours.reverse()) try { above.deleteFolder(name); } catch { /* somebody put something in it */ }
    for (const f of open) f.close();
  }
}
/** Why a file of the clone couldn't be copied; its name is left out, as the agent may not know it. */
function below(e: FileError): string {
  if (FULL.includes(e.code)) return what(e);
  return e.code === "EEXIST" ? "two of its names are one on the disk of the workspace, or something came into it"
    : `a file of it can't be copied (${e.code})`;
}
async function copy(from: Folder, name: string, into: Folder, as: string, ms: number): Promise<void> {
  const work = from.copyingInto(name, into, as), end = performance.now() + ms;
  // Up to here nothing was made, or what has the name isn't ours.
  work.next();
  const ours = into.attributes(as).key;
  try {
    await inSlices((function* () {
      for (; !work.next().done;) {
        if (performance.now() > end) throw new NotPlaced(`copying it to the file system of the workspace took longer than ${ms} ms`);
        yield;
      }
    })(), Cancel.current());
  } catch (e) {
    work.return();
    // Somebody may have put something else there meanwhile.
    await Cancel.aside(async () => { if (into.attributes(as).key === ours) await inSlices(into.deletingIn(as)); }).catch(() => {});
    throw e instanceof FileError ? new NotPlaced(below(e), { cause: e }) : e;
  }
}
