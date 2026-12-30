// The folder that JHarness is installed in, while an update changes it (spec 218): its two programs, those that the last update replaced, and what is on its way.
//
// At every moment both programs are there under their names, and after a failure both are of one version. A program that is killed between the two renames leaves
// two versions, and the next update or rollback begins with `mend`. What it goes by is on the disk alone: right before the renames the programs in place get a
// second name, `.previous`, or a copy that has it, so while `.jharness.previous` is the same as `jharness`, the change wasn't finished. Where there is no version to
// keep, a mark says so.
import { closeSync, constants as c, fchmodSync, fstatSync, fsyncSync, linkSync, openSync, readSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isThere, linkInfo, reason } from "../events/files.ts";
import { lock } from "../events/libc.ts";
import { bytes, code } from "../events/safefs.ts";
import { writeAll } from "../events/sessionlog.ts";

const ENGINE = "jharness-engine", MAIN = "jharness";
/** The order they are put in place in. */
export const PROGRAMS = [ENGINE, MAIN] as const;
type Program = typeof PROGRAMS[number];
const fresh = (p: Program): string => `.${p}.new`, old = (p: Program): string => `.${p}.old`, kept = (p: Program): string => `.${p}.previous`;
/** Lies there while the programs in place are, or may be, of two versions and nothing is kept to undo that by. */
const MARK = ".jharness.unfinished";
const DOWNLOAD = ".jharness.download", LEFTOVERS = [DOWNLOAD, ...PROGRAMS.flatMap(p => [fresh(p), old(p)])];
const CHUNK = 1 << 20;

/** Called before each change of the disk. Tests make one of them fail, or end the program there. */
export type Step = (what: string) => void;

export class InstallFolder implements Disposable {
  readonly #lock: number;
  readonly #open = new Map<string, number>();
  #mixed = false;
  private constructor(readonly path: string, private readonly step: Step, fd: number) { this.#lock = fd; }
  /** Takes the folder for this program alone. The system gives it back when the program ends, however that is. */
  static open(path: string, step: Step = () => {}): InstallFolder {
    const fd = openSync(path, c.O_RDONLY | c.O_DIRECTORY);
    if (lock(fd) !== "taken") return new InstallFolder(path, step, fd);
    closeSync(fd);
    throw new Error(`another jharness is changing the programs in ${path}; try again when it is done`);
  }

  /** Whether the programs in place are of two versions, as far as is known since `mend`: `jharness` of its own, and the engine of another. */
  get mixed(): boolean { return this.#mixed; }

  /**
   * Undoes what an update or a rollback that was cut off left, and removes its files. Whether the engine was put back: then both programs are of the version
   * that `jharness` is of, and there is no earlier one. What another user's change kept isn't put in place; then they stay `mixed` until the next one.
   */
  mend(): boolean {
    const pair = PROGRAMS.every(p => this.#there(kept(p))), cut = pair && this.#same(MAIN, kept(MAIN)), two = cut && !this.#same(ENGINE, kept(ENGINE));
    this.#mixed ||= two || this.#there(MARK);
    const undo = cut && PROGRAMS.every(p => this.#ours(kept(p)));
    if (undo) {
      if (two) this.#rename(kept(ENGINE), ENGINE);
      this.#mixed = false;
    }
    if (undo || !pair) this.#forget();
    for (const f of LEFTOVERS) this.#remove(f);
    return undo && two;
  }

  /** An open file without a name, so that what is downloaded into it goes with this program, however it ends. */
  scratch(): number {
    const fd = this.#create(DOWNLOAD);
    this.#remove(DOWNLOAD);
    return fd;
  }
  /** Takes the bytes of a new program, which `place` puts in place. */
  stage(p: Program): (b: Uint8Array) => void {
    const name = fresh(p), fd = this.#create(name);
    return b => this.#do("write", name, () => writeAll(fd, b));
  }
  /**
   * Puts both staged programs in place and keeps those they replace, or throws, with what was there before in place unless they are `mixed`. Whether there is now
   * an earlier version to go back to.
   */
  place(): boolean {
    for (const p of PROGRAMS) this.#finish(fresh(p));
    return this.#swap();
  }
  /** Puts back what the last change replaced, and keeps what is in place now, so that the next time it goes forth again. */
  back(): void {
    if (!PROGRAMS.every(p => this.#there(kept(p)))) throw new Error(`there is no earlier version in ${this.path} to go back to`);
    // Asked of the new name: what has the old one may have been changed for something else meanwhile.
    for (const p of PROGRAMS) {
      if (this.#ours(kept(p))) this.#copy(kept(p), fresh(p));
      if (!this.#ours(fresh(p))) throw new Error(`${join(this.path, kept(p))} isn't a plain file of yours, so it isn't put back`);
    }
    this.#swap();
  }

  #swap(): boolean {
    const odd = PROGRAMS.find(p => this.#there(p) && linkInfo(join(this.path, p))?.isFile() !== true);
    if (odd !== undefined) throw new Error(`${join(this.path, odd)} isn't a plain file, so it isn't replaced`);
    // Without its own engine the program in place is no version to go back to.
    const whole = !this.#mixed && PROGRAMS.every(p => this.#there(p));
    try {
      if (whole) for (const p of PROGRAMS) this.#copy(p, old(p));
      else if (!this.#there(MARK)) { this.#create(MARK); this.#finish(MARK); };
      this.#forget();
      if (whole) for (const p of PROGRAMS) this.#rename(old(p), kept(p));
      this.#sync();
      this.#rename(fresh(ENGINE), ENGINE);
      this.#mixed = true;
      this.#rename(fresh(MAIN), MAIN);
      this.#mixed = false;
    } catch (e) {
      try {
        if (!this.#mixed) this.#remove(MARK);
        this.mend();
      } catch (x) { throw new Error(`${(e as Error).message}, and then: ${(x as Error).message}`, { cause: x }); }
      throw e;
    }
    // Both are in place, whatever comes of these.
    try { this.#sync(); this.#remove(MARK); } catch { /* the mark goes with the next change */ }
    return whole;
  }
  /** Removes the earlier version. Both must be there to count, so nobody takes one that is left for a version. */
  #forget(): void { for (const p of PROGRAMS) this.#remove(kept(p)); }

  /**
   * Gives a program's file a second name, or makes a copy where the file system has no such thing. A copy too of another user's file: that would stay theirs by
   * any name, and only what is this user's own is ever put back.
   */
  #copy(from: string, to: string): void {
    if (this.#ours(from)) try { this.#do("link", to, () => linkSync(join(this.path, from), join(this.path, to))); return; }
    catch { /* a copy then, which says what is wrong if that is something else */ }
    const own = this.#do("read", from, () => openSync(join(this.path, from), c.O_RDONLY | c.O_NOFOLLOW)), fd = this.#create(to), b = Buffer.allocUnsafe(CHUNK);
    try {
      for (let n = readSync(own, b, 0, CHUNK, null); n > 0; n = readSync(own, b, 0, CHUNK, null)) this.#do("write", to, () => writeAll(fd, b.subarray(0, n)));
    } finally { closeSync(own); }
    this.#finish(to);
  }
  #create(name: string): number {
    // Never through a link, and never a file that is there.
    const fd = this.#do("create", name, () => openSync(join(this.path, name), "wx+", 0o600));
    this.#open.set(name, fd);
    return fd;
  }
  /** A program is whole on the disk before it has its name, so that a power cut leaves no empty one. */
  #finish(name: string): void {
    const fd = this.#open.get(name)!;
    this.#do("finish", name, () => { fchmodSync(fd, 0o755); fsyncSync(fd); });
    this.#open.delete(name);
    closeSync(fd);
  }
  #rename(from: string, to: string): void { this.#do("rename", from, () => renameSync(join(this.path, from), join(this.path, to))); }
  #remove(name: string): void { if (this.#there(name)) this.#do("delete", name, () => unlinkSync(join(this.path, name))); }
  #sync(): void {
    this.#do("save", ".", () => {
      try { fsyncSync(this.#lock); }
      // Not every file system does that for a folder.
      catch (e) { if (code(e) !== "EINVAL" && code(e) !== "ENOTSUP") throw e; }
    });
  }
  #do<T>(what: string, name: string, change: () => T): T {
    try { this.step(`${what} ${name}`); return change(); }
    catch (e) { throw new Error(`cannot ${what} ${join(this.path, name)}: ${reason(e)}`, { cause: e }); }
  }

  #there(name: string): boolean { return isThere(join(this.path, name)); }
  /** Whether it is a plain file of this user's. In a folder that others may write into, theirs could have the name. */
  #ours(name: string): boolean {
    const s = linkInfo(join(this.path, name));
    return s !== null && s.isFile() && Number(s.uid) === process.getuid?.();
  }
  /** Whether two names lead to the same file, or to files with the same bytes, as copies have. */
  #same(a: string, b: string): boolean {
    const [x, y] = [a, b].map(n => linkInfo(join(this.path, n))) as [ReturnType<typeof linkInfo>, ReturnType<typeof linkInfo>];
    if (x === null || y === null || !x.isFile() || !y.isFile() || x.size !== y.size) return false;
    if (x.dev === y.dev && x.ino === y.ino) return true;
    const [f, g] = [a, b].map(n => openSync(join(this.path, n), c.O_RDONLY | c.O_NOFOLLOW)) as [number, number];
    try {
      for (let at = 0; at < fstatSync(f).size; at += CHUNK) if (!bytes(f, at, CHUNK).equals(bytes(g, at, CHUNK))) return false;
      return true;
    } finally { closeSync(f); closeSync(g); }
  }

  /** Removes what didn't get into place, and gives the folder back. */
  [Symbol.dispose](): void {
    for (const fd of this.#open.values()) closeSync(fd);
    this.#open.clear();
    for (const f of LEFTOVERS) try { this.#remove(f); } catch { /* the next `mend` does */ }
    closeSync(this.#lock);
  }
}
