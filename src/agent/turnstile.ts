// Keeps two kinds of work apart that Java's threads did at the same time: blocks of agents' code, many at once, and reloads of what a block uses, one at a
// time and only while no block runs.
//
// - A new block waits for a reload that waits, so that blocks which overlap can't put it off for ever. One inside another (a subagent that a block waits for)
//   doesn't, as the reload waits for the outer one.
// - A block whose call waits for a held question (`aside`) doesn't count: that may take minutes. It counts again before the call goes on, and calls look anew
//   whether what the user said yes to is still what they do.
import { AsyncLocalStorage } from "node:async_hooks";
import { Bell, SYSTEM } from "../events/clock.ts";
import { Cancel, Interrupted } from "../process/cancel.ts";

interface Frame { readonly of: Turnstile; readonly who: string; readonly outer: Frame | null; over: boolean }
const frames = new AsyncLocalStorage<Frame>();

export class Turnstile {
  readonly #inside = new Set<Frame>();
  #alone = false;
  /** How many wait to be alone. */
  #waiting = 0;
  readonly #bell = new Bell();

  /** Whose blocks run now. */
  get inside(): string[] { return [...new Set([...this.#inside].map(f => f.who))]; }

  /**
   * Runs `body` while nobody is alone. The wait ends with the call that it is made in.
   * @param gives false for a block that others inside may wait for: it doesn't let a waiting reload go first
   */
  async enter<T>(body: () => Promise<T>, who = "main", gives = true): Promise<T> {
    const around = frames.getStore(), outer = around === undefined || around.over ? null : around;
    while (this.#alone || gives && outer === null && this.#waiting > 0) await this.#wait();
    const f: Frame = { of: this, who, outer, over: false };
    this.#inside.add(f);
    try { return await frames.run(f, body); }
    finally {
      f.over = true;
      this.#leave(f);
    }
  }
  /** Runs `body` alone. */
  async alone<T>(body: () => Promise<T>): Promise<T> {
    this.#waiting++;
    try { while (this.#alone || this.#inside.size > 0) await this.#wait(); }
    finally { this.#waiting--; }
    this.#alone = true;
    try { return await body(); }
    finally { this.#alone = false; this.#bell.ring(); }
  }
  #leave(f: Frame): boolean {
    const was = this.#inside.delete(f);
    if (was) this.#bell.ring();
    return was;
  }
  /** Runs what a block's call waits for without counting the block, and those around it. */
  static async aside<T>(body: () => Promise<T>): Promise<T> {
    const left: Frame[] = [];
    for (let f = frames.getStore() ?? null; f !== null; f = f.outer) if (f.of.#leave(f)) left.push(f);
    try { return await body(); }
    finally { for (const f of left) await f.of.#back(f); }
  }
  async #back(f: Frame): Promise<void> {
    while (this.#alone && !f.over) await this.#wait();
    if (!f.over) this.#inside.add(f);
  }
  async #wait(): Promise<void> {
    const signal = Cancel.current(), ring = (): void => this.#bell.ring();
    signal?.addEventListener("abort", ring);
    try {
      if (!signal?.aborted) await this.#bell.wait(SYSTEM, 60_000);
      if (signal?.aborted) throw new Interrupted("interrupted");
    } finally { signal?.removeEventListener("abort", ring); }
  }
}
