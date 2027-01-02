// Spec 271: where git makes a clone: a folder of this clone's own, in which no other process that JHarness starts can write. The finished clone goes from there
// to its place in the workspace, where every process writes.
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as F from "../events/files.ts";
import { hostId, lock } from "../events/libc.ts";
import * as P from "../events/paths.ts";
import { alone } from "../events/privatefile.ts";
import { code, FileError, Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import { Cancel } from "./cancel.ts";
import { OperationException } from "./operationexception.ts";
import { clonesIn, type Grants, type Policy } from "./policy.ts";

export interface CloneFolder {
  readonly path: string;
  /** What the clone's git gets of it. */
  readonly grants: Partial<Grants>;
  /** Removes it and what is still in it; best effort. */
  close(): Promise<void>;
}
const deviceOf = (p: string): number => statSync(F.existing(P.absolute(p))).dev;

/**
 * A new folder for a clone that goes to `place`: in ~/.jharness, or beside the session's temp folder when only that is on the same file system.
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
const FULL = ["ENOSPC", "EDQUOT"];
async function makes(p: Policy, place: string): Promise<CloneFolder> {
  const session = P.parent(p.tmp)!, to = deviceOf(place);
  if (p.state === null || deviceOf(p.state) !== to && deviceOf(session) === to) {
    const path = F.toRealPath(mkdtempSync(P.resolve(session, "clone-")));
    return { path, grants: { writable: [path] }, close: async () => { await inSlices(Folder.deletingTree(path)); } };
  }
  const clones = clonesIn(p.state), path = P.resolve(clones, randomUUID());
  mkdirSync(clones, { recursive: true, mode: 0o700 });
  chmodSync(clones, 0o700);
  // While nobody sweeps, as the lock isn't held from the file's first moment.
  const held = await alone(clones, () => {
    const fd = openSync(path + LOCK, "wx", 0o600);
    try {
      writeFileSync(fd, hostId());
      lock(fd);
      mkdirSync(path, { mode: 0o700 });
      return fd;
    } catch (e) {
      closeSync(fd);
      rmSync(path + LOCK, { force: true });
      throw e;
    }
  });
  return { path, grants: { own: path }, close: async () => {
    try {
      await inSlices(Folder.deletingTree(path));
      // While the folder is there, the file says whose it is.
      if (!F.isThere(path)) rmSync(path + LOCK, { force: true });
    } finally { closeSync(held); }
  } };
}

/** Beside each folder a file, which its JHarness has locked as long as it runs. It names the machine, as a lock may hold on that one alone in a shared home. */
const LOCK = ".lock";
/** Removes what a JHarness that is gone has left, and nothing else: not what another machine made, or what nobody can say of whether it is in use. */
export async function sweep(state: string): Promise<void> {
  const clones = clonesIn(state);
  if (!F.isRealDirectory(clones)) return;
  const left = await alone(clones, () => readdirSync(clones).filter(n => n.endsWith(LOCK)).flatMap(n => {
    let fd: number;
    try { fd = openSync(P.resolve(clones, n), "r"); } catch { return []; }
    if (readFileSync(fd, "utf8") === hostId() && lock(fd) === "ours") return [{ n, fd }];
    closeSync(fd);
    return [];
  })).catch(() => []); // another JHarness is at it
  for (const { n, fd } of left) try {
    const path = P.resolve(clones, n.slice(0, -LOCK.length));
    await inSlices(Folder.deletingTree(path));
    if (!F.isThere(path)) rmSync(P.resolve(clones, n), { force: true });
  } finally { closeSync(fd); }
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
    try { from.moveInto(P.fileName(made)!, into, last); }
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
    throw e;
  }
}
