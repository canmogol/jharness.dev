// Watches for Esc while something other than the prompt has the terminal: a subagent that is watched or talked to, a question that comes up (specs 154, 181;
// D-190). Every other key is kept, in the order typed, and given to `typed` in the end; the next prompt then holds them as text, never sent. A pause first
// takes what is typed already, so that a question reads only keys typed after it was asked.
import { SYSTEM, type HostClock } from "../events/clock.ts";
import { EXPIRED, PASTE_START, type KeyInput } from "./keys.ts";

/**
 * The most that is kept, such as of a paste; and how long keys on their way are waited for, each and in all, so that a key held down holds no question
 * back.
 */
export const KEEP_MAX = 64 * 1024, DRAIN_MS = 10, DRAIN_MAX_MS = 200;

/** Text, Enter, Tab and Backspace are kept; other control keys, Ctrl-D among them, are not typed into a prompt later. */
export const keep = (key: number): boolean => key >= 0x20 || key === 13 || key === 10 || key === 9 || key === 8;

/** Takes the keys that are typed already; gives those to keep, and calls `esc` for each lone Esc. */
export async function drain(input: KeyInput, clock: HostClock = SYSTEM, esc: () => void = () => {}): Promise<string> {
  let kept = "";
  for (const end = clock.now() + DRAIN_MAX_MS; clock.now() < end; ) {
    const k = await input.read(DRAIN_MS);
    // A busy machine may take longer to bring what the terminal has.
    if (k === EXPIRED && input.unread()) continue;
    if (k < 0) break;
    if (k === 27) kept += await afterEsc(input, esc);
    else if (keep(k)) kept += String.fromCodePoint(k);
  }
  return kept;
}
/**
 * What follows an Esc: nothing right behind it makes it a lone one, which is `esc`'s; the rest of a key's sequence goes, so that its letters don't become text.
 * Pasted text is given, whole: what is left of it would be read as keys by the question that comes next.
 */
async function afterEsc(input: KeyInput, esc: () => void): Promise<string> {
  const n = await input.read(DRAIN_MS);
  if (n < 0) { esc(); return ""; }
  let seq = "\x1b" + String.fromCodePoint(n);
  if (n === 0x5b) { for (let i = 0; i < 32; i++) { const c = await input.read(DRAIN_MS); if (c < 0) break; seq += String.fromCodePoint(c);
    if (c >= 0x40 && c <= 0x7e) break; } }
  else if (n === 0x4f) await input.read(DRAIN_MS);
  if (seq !== PASTE_START) return "";
  const { text, interrupted } = await input.pasted();
  if (interrupted) input.interrupt();
  return text.slice(0, KEEP_MAX).replace(/[^\t\n\r\x20-\x7e\x80-\u{10ffff}]/gu, "");
}

export class EscWatcher {
  #kept = "";
  #running = true;
  #paused = false;
  /** Rung when the watcher has let go of the input, and when it may take it again. */
  #idle = Promise.withResolvers<void>();
  #resumed = Promise.withResolvers<void>();
  readonly #done: Promise<void>;
  readonly #input: KeyInput;
  readonly #clock: HostClock;
  readonly #whileStopping: boolean;

  /**
   * @param whileStopping whether an Esc still counts that is read after `close`, before the prompt reads again: one right after an answer stops the turn
   * @param stop what Ctrl-C and Ctrl-Z do, as nothing else reads them
   */
  constructor(input: KeyInput, private readonly esc: () => void, private readonly typed: (keys: string) => void,
    { whileStopping = false, clock = SYSTEM, stop = () => {} }: { whileStopping?: boolean; clock?: HostClock;
    stop?: (key: "interrupt" | "suspend") => void } = {}) {
    this.#input = input;
    this.#clock = clock;
    this.#whileStopping = whileStopping;
    this.stop = stop;
    this.#done = this.#watch();
  }
  private readonly stop: (key: "interrupt" | "suspend") => void;
  async #watch(): Promise<void> {
    const { esc } = this;
    while (this.#running) {
      if (this.#paused) {
        // What was typed before the pause belongs to the prompt, not to the question that reads next.
        await this.#drain(false);
        this.#idle.resolve();
        await this.#resumed.promise;
        continue;
      }
      const k = await this.#input.read();
      // The pause or the end woke it.
      if (k === -3) continue;
      if (k < 0) break;
      if (k === 27) {
        this.#kept = (this.#kept + await afterEsc(this.#input, () => { if (!this.#paused && (this.#running || this.#whileStopping)) esc(); })).slice(0,
          KEEP_MAX);
      } else if (k === 3 || k === 26) this.stop(k === 3 ? "interrupt" : "suspend");
      else this.#keep(k);
    }
    // Nothing more is watched when the input ended: a pause has nothing to wait for.
    this.#running = false;
    // Keys typed before the prompt comes back are typed ahead too: an Enter among them must not send.
    await this.#drain(this.#whileStopping);
    this.#idle.resolve();
    if (this.#kept !== "") this.typed(this.#kept);
  }
  /** Keeps keys that somebody else took meanwhile. */
  take(keys: string): void { this.#kept = (this.#kept + keys).slice(0, KEEP_MAX); }
  #keep(k: number): void { if (keep(k) && this.#kept.length < KEEP_MAX) this.#kept += String.fromCodePoint(k); }
  async #drain(esc: boolean): Promise<void> {
    // The interrupt that ended the watch may have come between two reads; it isn't one of the drain's.
    this.#input.settle();
    this.#kept = (this.#kept + await drain(this.#input, this.#clock, esc ? this.esc : undefined)).slice(0, KEEP_MAX);
  }

  /** Lets go of the input, once it has what was typed already. */
  async pause(): Promise<void> {
    if (this.#paused || !this.#running) return;
    this.#paused = true;
    this.#idle = Promise.withResolvers();
    this.#resumed = Promise.withResolvers();
    this.#input.interrupt();
    await this.#idle.promise;
    this.#input.settle();
  }
  resume(): void {
    if (!this.#paused) return;
    this.#paused = false;
    this.#resumed.resolve();
  }
  /** Ends it, once what it kept was given away. */
  async close(): Promise<void> {
    this.#running = false;
    if (this.#paused) this.resume(); else this.#input.interrupt();
    await this.#done;
    this.#input.settle();
  }
}
