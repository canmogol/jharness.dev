// Spec 201 (threat model F-13): the paths a bubblewrap child reads back, opened by JHarness before the child starts and handed to
// bubblewrap as descriptors (--ro-bind-fd), so a path swapped for a link after the check binds the file that was checked or
// nothing. A path that can't be opened without following a link, or isn't a folder or a plain file, refuses the run.
//
// The child gets descriptor 3 + i for the i-th path; bubblewrap closes each once it is bound, so the program it runs never holds
// one. JHarness's own copies are closed once the child has started.
import { closeSync, fstatSync, readFileSync } from "node:fs";
import * as P from "../events/paths.ts";
import { code, place } from "../events/safefs.ts";
import { OperationException } from "./operationexception.ts";
import { MAX_HIDDEN_FILES } from "./policy.ts";

/** Descriptors left for everything else JHarness has open while a run with many binds starts. */
const SPARE_DESCRIPTORS = 256;

/** The soft limit on open descriptors. */
function openFilesLimit(): number {
  try {
    const n = /^Max open files\s+(\S+)/m.exec(readFileSync("/proc/self/limits", "utf8"))![1]!;
    return n === "unlimited" ? Infinity : Number(n);
  } catch { return 1024; }
}
/**
 * Why n binds don't fit under the soft limit on open descriptors, or null: each needs its own and, while the run starts, a copy
 * above the child's numbers, besides the ones JHarness keeps open.
 */
export const tooFewDescriptors = (n: number, soft: number): string | null => 3 + 2 * n + SPARE_DESCRIPTORS <= soft ? null
  : `this run reads back ${n} paths (reads, processes.readable and deny-listed workspace files), more than the limit of ${soft}`
    + " open files (ulimit -n) leaves room to bind safely, so nothing runs. Raise the limit, or read back fewer";

/** Opens an absolute path from / without following a link anywhere. */
export function open(path: string): number {
  const refuse = (why: string): OperationException =>
    new OperationException(`cannot bind ${path} into the run: ${why}, so nothing runs (spec 201: a read-back path is opened without following links)`);
  if (!P.isAbsolute(path) || path === "/" || P.normalize(P.of(path)) !== path) throw refuse("it isn't a plain path");
  let fd: number;
  try { fd = place(path); }
  catch (e) {
    const c = code(e);
    throw refuse(c === "ENOENT" ? "it is gone" : c === "ELOOP" || c === "ENOTDIR" ? "a link is on its way now" : (e as Error).message);
  }
  const s = fstatSync(fd);
  if (s.isDirectory() || s.isFile()) return fd;
  closeSync(fd);
  throw refuse(s.isSymbolicLink() ? "it is a link now" : "it isn't a folder or a plain file");
}

export class ReadsDescriptors implements Disposable {
  readonly #beforeOpen: () => void;
  readonly #fds: number[] = [];
  #others = 0;
  #closed = false;
  readonly #limit = openFilesLimit();

  /** @param beforeOpen runs before each open (a test hook) */
  constructor(beforeOpen: () => void = () => {}) { this.#beforeOpen = beforeOpen; }

  /** Opens `path` and returns bubblewrap's arguments that bind it read-only at the same place. */
  bind(path: string): string[] {
    if (this.#closed) throw new Error("closed");
    // bubblewrap closes each descriptor once it is bound, so a path bound twice is opened twice.
    if (this.#fds.length >= MAX_HIDDEN_FILES)
      throw new OperationException(`this run reads back more than ${MAX_HIDDEN_FILES} paths (reads, processes.readable and deny-listed`
        + " workspace files); the OS sandbox can't bind them all safely, so nothing runs");
    const few = tooFewDescriptors(this.#fds.length + 1, this.#limit);
    if (few !== null) throw new OperationException(few);
    this.#beforeOpen();
    this.#fds.push(open(path));
    return ["--ro-bind-fd", String(2 + this.#fds.length), path];
  }
  /** Takes along a descriptor that is none of these, before any of them. Returns the child's number for it; whoever made it closes it. */
  first(fd: number): number {
    if (this.#fds.length > 0) throw new Error("not the first");
    this.#others = 1;
    this.#fds.push(fd);
    return 3;
  }
  /** Whether a path is among them. */
  get any(): boolean { return this.#fds.length > this.#others; }
  /** JHarness's descriptors, in the order the child gets them as 3, 4, ... */
  get descriptors(): readonly number[] { return this.#fds; }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#fds.slice(this.#others).forEach(fd => closeSync(fd));
  }
  [Symbol.dispose](): void { this.close(); }
}
