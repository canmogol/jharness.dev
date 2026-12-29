// Spec 247: how JHarness learns that bubblewrap has got past a step of its set-up, from bubblewrap and not from a program that it starts, which could say
// anything. The step is a file to be made from a descriptor. That is one end of a pair of sockets with one byte in it: bubblewrap reads the byte and closes
// the descriptor, and so does every other copy of it that its processes hold. The kernel then tells the other end which it was: an end like any other when the
// byte was read, a broken connection when it was still there, as whoever should have read it is gone.
import { closeSync, readSync } from "node:fs";
import { socketPair } from "../events/libc.ts";

/** Where the file is made; the child's own /tmp is mounted over it right after. */
const FILE = "/tmp/.covered";

export class Receipt implements Disposable {
  /** For bubblewrap, which must be the only one to hold it once it was given. */
  readonly theirs: number;
  readonly #ours: number;
  #given = false;
  #closed = false;
  constructor() { [this.#ours, this.theirs] = socketPair("x"); }
  /** The step, for a bubblewrap that has the descriptor under this number. */
  args(fd: number): string[] { return ["--file", String(fd), FILE]; }
  /** bubblewrap has its own copy now. */
  given(): void {
    if (this.#given) return;
    this.#given = true;
    closeSync(this.theirs);
  }
  /** "taken" once the step is done; "lost" when it never will be. */
  get state(): "waiting" | "taken" | "lost" {
    try { return readSync(this.#ours, Buffer.alloc(1)) === 0 ? "taken" : "lost"; }
    catch (e) { return ["EAGAIN", "EINTR"].includes((e as NodeJS.ErrnoException).code!) ? "waiting" : "lost"; }
  }
  [Symbol.dispose](): void {
    if (this.#closed) return;
    this.#closed = true;
    this.given();
    closeSync(this.#ours);
  }
}
