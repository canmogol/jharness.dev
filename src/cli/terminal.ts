// The terminal that the program sits in (D-308): its input, open only while something reads; its output, which never holds the program up; its size; and how it
// is given back in every ending. A program without a terminal on both sides gets a dumb one, which reads lines and writes text.
import { closeSync, constants, openSync, writeSync } from "node:fs";
import type { ReadStream } from "node:tty";
import { SYSTEM, within } from "../events/clock.ts";
import * as Environment from "../events/environment.ts";
import { comesBack } from "../events/jobcontrol.ts";
import { readable, terminalName } from "../events/libc.ts";
import { INTERRUPTED, KeyInput } from "./keys.ts";
import type { Terminal } from "./linereader.ts";
import { GROUPED, type Grouping } from "./width.ts";

/** How much is kept for a terminal that stopped reading. */
export const LIMIT = 8 << 20;
/** How long the end waits for it to take the rest. */
const CLOSE_WAIT_MS = 2000;
/** How long it then waits for what gives the terminal back. */
const LAST_WAIT_MS = 1000;
/** How long one turn may write to a terminal that takes it all. */
const SLICE_MS = 10;

/**
 * What is written, kept until the terminal takes it (spec 103, AC-10): a paused SSH session or a stopped tmux never stalls the agent. When it holds too much,
 * whole writes are dropped, and once the terminal reads again a line says how much didn't show; the session's log has every event.
 */
export class Outbox {
  readonly #chunks: Uint8Array[] = [];
  #size = 0;
  #dropped = 0;
  #at = 0;
  #planned = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #wait = 1;
  #gone = false;
  #drops = 0;
  /** Told once the terminal reads again after a drop, right behind the line that says so. */
  onDropped: () => void = () => {};
  #empty = Promise.withResolvers<void>();
  /** @param put writes some of the bytes and says how many, 0 when the terminal takes none now; it throws when the terminal is gone */
  constructor(private readonly put: (b: Uint8Array) => number, private readonly limit = LIMIT) { this.#empty.resolve(); }

  get pending(): number { return this.#size; }
  get dropped(): number { return this.#dropped; }
  /** How many writes were dropped so far. */
  get drops(): number { return this.#drops; }
  /** Whether nobody reads any more: the window is closed. */
  get gone(): boolean { return this.#gone; }
  write(s: string): void {
    if (s === "" || this.#gone) return;
    const b = Buffer.from(s);
    if (this.#size === 0 && this.#dropped === 0) this.#empty = Promise.withResolvers();
    // Nothing after a drop is kept before the line that says so, so that no text shows beside a gap that isn't mentioned.
    if (this.#dropped > 0 || this.#size + b.length > this.limit) { this.#dropped += b.length; this.#drops++; return; }
    this.#chunks.push(b);
    this.#size += b.length;
    // What is written in one go goes out as one.
    if (!this.#planned) { this.#planned = true; queueMicrotask(this.#drain); }
  }
  readonly #drain = (): void => {
    this.#planned = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const until = performance.now() + SLICE_MS;
    try {
      while (this.#chunks.length > 0) {
        if (this.#chunks.length > 1) this.#join();
        const n = this.put(this.#chunks[0]!.subarray(this.#at));
        if (n > 0) this.#wait = 1;
        this.#at += n;
        this.#size -= n;
        if (this.#at === this.#chunks[0]!.length) { this.#chunks.shift(); this.#at = 0; }
        if (n === 0 || performance.now() > until) {
          this.#timer = setTimeout(this.#drain, n === 0 ? this.#wait = Math.min(50, this.#wait * 2) : 0);
          return;
        }
        if (this.#chunks.length === 0 && this.#dropped > 0) {
          const said = Buffer.from(notice(this.#dropped));
          this.#dropped = 0;
          this.#chunks.push(said);
          this.#size = said.length;
          this.onDropped();
        }
      }
    } catch { this.#gone = true; this.#chunks.length = this.#size = this.#dropped = 0; }
    this.#planned = false;
    this.#empty.resolve();
  };
  /** Small writes go together. */
  #join(): void {
    let n = 0, size = 0;
    while (n < this.#chunks.length && size < 64 * 1024) size += this.#chunks[n++]!.length;
    if (n > 1) { this.#chunks.splice(0, n, Buffer.concat(this.#chunks.slice(0, n)).subarray(this.#at)); this.#at = 0; }
  }
  /** Whether the terminal took everything within `ms`. */
  async flushed(ms: number): Promise<boolean> { return within(SYSTEM, ms, this.#empty.promise); }
  /**
   * The last write: the program ends. What still waits is dropped for it, or the shell would get a terminal in the state of a program that is gone; as that may
   * have been cut in the middle of a sequence, and of a drawing, `ANEW` goes first.
   */
  last(s: string): void {
    if (this.#size > 0 || this.#dropped > 0) {
      this.#chunks.length = this.#size = this.#dropped = this.#at = 0;
      s = ANEW + s;
    }
    this.write(s);
    this.push();
  }
  /** Tries once more what still waits. */
  push(): void { if (!this.#gone && this.#size > 0) this.#drain(); }
  /** Gives up what the terminal never took. */
  stop(): void { this.#gone = true; if (this.#timer !== null) clearTimeout(this.#timer); }
}
/** Ends a sequence that was cut, lets the whole screen scroll again, and goes to a line of its own at the bottom. */
const ANEW = "\x18\x1b[0m\x1b[r\x1b[999;1H\r\n";
export const notice = (bytes: number): string =>
  `${ANEW}▸ the terminal stopped reading; ${bytes} bytes of output were not shown (jharness log shows every event)\r\n`;

export interface Tty extends Terminal {
  /** Whether it shows more than ASCII: the braille spinner and the middle dot. */
  readonly unicode: boolean;
  /** Called when the window has another size. */
  onResize(f: () => void): void;
  /** Called when a terminal that lost some of what was written reads again: what should show must be drawn anew. */
  onDropped(f: () => void): void;
  /** Called when the user stops the program (Ctrl-Z, or a signal); `stop` then does it. */
  onStop(f: () => Promise<void>): void;
  /** What Ctrl-Z does where it is read as a key: it stops all that the shell started with this program, or nothing where no shell could go on with it. */
  askStop(): void;
  /** Gives the terminal to the shell and stops the program, until it is brought back. */
  stop(): Promise<void>;
  /** Gives the terminal back for good. */
  close(): Promise<void>;
}

/** What the terminal answers to: which characters it draws as one, asked as the original asks. */
async function ask(t: { input: KeyInput; write(s: string): void }): Promise<{ grouping: Grouping; mode: boolean }> {
  const apple = Environment.get("TERM_PROGRAM") === "Apple_Terminal", none = { grouping: null, mode: false };
  if (!apple) {
    // Mode 2027 makes it draw whole clusters. The second question is one that every terminal answers, so that no answer to the first is known as one.
    t.write("\x1b[?2027$p\x1b[c");
    const said = await answer(t.input, /\x1b\[\?[0-9;]*c/);
    if (said === null) return none;
    if (/\x1b\[\?2027;[123]\$y/.test(said)) { t.write("\x1b[?2027h"); return { grouping: GROUPED, mode: true }; }
  }
  // It may draw them so without the mode: two emoji are drawn and taken away again, and the cursor tells how wide they came out.
  const column = async (): Promise<number> => Number(/;([0-9]+)R/.exec(await answer(t.input, /\x1b\[[0-9]+;[0-9]+R/) ?? "")?.[1] ?? NaN);
  t.write("\x1b[6n");
  const start = await column();
  if (Number.isNaN(start)) return none;
  const wide = async (emoji: string): Promise<number> => {
    t.write(`\x1b7${emoji}\x1b[6n`);
    const n = await column() - start;
    t.write(n > 0 ? `\x1b8${" ".repeat(n)}\x1b8` : "\x1b8\x1b[K");
    return n;
  };
  const flags = await wide("🇫🇷") === 2, joined = await wide("👩‍🔬") === 2;
  return { grouping: flags || joined ? { flags, joined } : null, mode: false };
}
/** What the terminal answers within 200 ms, up to what `end` matches, or null; keys that the user types meanwhile stay for the first prompt. */
export async function answer(input: KeyInput, end: RegExp): Promise<string | null> {
  const until = performance.now() + 200;
  let got = "", typed = "";
  try {
    for (;;) {
      const k = await input.read(until - performance.now());
      if (k < 0) { if (k === INTERRUPTED) input.interrupt(); return null; }
      got += String.fromCodePoint(k);
      if (end.test(got)) return got;
      // Not the start of an answer: a key.
      if (!/^(?:\x1b(?:\[[0-?]*[ -/]*[@-~]?)?)+$/.test(got)) { typed += got; got = ""; }
    }
  } finally {
    // A sequence that is no answer is a key, or the end of something pasted.
    input.pushBack(typed + got.replace(/\x1b\[\??[0-9;]*(?:\$y|[cR])/g, ""));
  }
}

const COOKED = "\x1b[?1l\x1b>\x1b[?2004l\x1b[>4m";
/** The terminal of this program. */
export async function open(): Promise<Tty> {
  const stdin = process.stdin as ReadStream, fd = process.stdout.isTTY ? 1 : process.stderr.isTTY ? 2 : null, type = Environment.get("TERM") ?? "";
  const input = new KeyInput(), decoder = new TextDecoder(), locale = Environment.get("LC_ALL") || Environment.get("LC_CTYPE") || Environment.get("LANG") || "";
  const live = stdin.isTTY && fd !== null, dumb = !live || type.startsWith("dumb"),
    unicode = /utf-?8/i.test(locale) || locale === "" && process.platform === "darwin";
  let out: number;
  if (fd === null) out = 1;
  else {
    // Opened anew, so that what doesn't block is ours alone and not the shell's descriptor.
    const name = terminalName(fd);
    try { out = name === null ? fd : openSync(name, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOCTTY); } catch { out = fd; }
  }
  if (live && !dumb) input.unread = () => readable(0);
  const outbox = new Outbox(b => {
    try { return writeSync(out, b); }
    catch (e) { if ((e as { code?: string }).code === "EAGAIN") return 0; throw e; }
  });
  let readers = 0, raw = false, cooked = false, closed = false, mode = false;
  /** What is written while the program stops: the terminal is the shell's then. Null at other times. */
  let held: string | null = null;
  // Only text that the terminal's encoding has.
  const write = (s: string): void => {
    if (held !== null) held += s;
    else if (!closed) outbox.write(unicode ? s : s.replace(/[^\0-\x7f]/gu, "?"));
  };
  const take = (on: boolean): void => {
    if (on === raw) return;
    raw = on;
    if (!dumb) try { stdin.setRawMode(on); } catch { /* the window is closed; reading says so */ }
    // Until now the terminal made a line end of Enter, which is another key at the prompt, and Linux's a NUL of Ctrl-D. Asked only now, as a key may come
    // up to the last moment.
    cooked = on && !dumb && readable(0);
    if (on) stdin.resume(); else stdin.pause();
  };
  stdin.on("data", (b: Buffer) => {
    const text = decoder.decode(b, { stream: true });
    input.type(cooked ? text.replaceAll("\n", "\r").replaceAll("\0", "\x04") : text);
    cooked = false;
  });
  stdin.on("end", () => input.end());
  stdin.on("error", () => input.end());
  stdin.pause();
  const size = (): [number, number] => fd === null ? [0, 0] : ((fd === 1 ? process.stdout : process.stderr) as NodeJS.WriteStream).getWindowSize();
  const release = (): void => {
    const late = held;
    held = null;
    if (late) { write(late); outbox.push(); }
  };
  const back = (): void => {
    if (closed) return;
    release();
    if (!dumb) outbox.last((mode ? "\x1b[?2027l" : "") + COOKED);
    take(false);
  };
  let stopping = false, group = false, asked: () => Promise<void> = async () => {};
  const begin = (whole: boolean): void => {
    if (stopping || !comesBack()) return;
    stopping = true;
    group = whole;
    void asked().finally(() => { stopping = false; });
  };
  const onStop = (): void => { begin(false); };
  // Whatever ends the program, the shell gets its terminal back.
  const atExit = (): void => {
    back();
    // Nothing runs after this, so a full terminal gets a moment here.
    for (let i = 0; i < 20 && outbox.pending > 0 && !outbox.gone; i++) { Bun.sleepSync(5); outbox.push(); }
  };
  process.on("exit", atExit);
  const tty = {
    input, dumb, unicode, write, grouping: null as Grouping, echoes: true,
    get columns() { return size()[0]; },
    get rows() { return size()[1]; },
    raw() {
      // While the program stops, the shell's settings stay; what the readers need then is set once it goes on.
      if (readers++ === 0 && held === null) take(true);
      let given = false;
      return () => { if (!given && --readers === 0 && held === null) take(false); given = true; };
    },
    onResize(f: () => void) { if (live) process.on("SIGWINCH", f); },
    onStop(f: () => Promise<void>) { asked = f; if (live) process.on("SIGTSTP", onStop); },
    // The others stop only once the terminal is given back: a shell takes it as soon as the program that it started, a script say, stands still.
    askStop() { if (live) begin(true); },
    onDropped(f: () => void) { outbox.onDropped = f; },
    async flushed(ms: number) {
      if (held === null) return outbox.flushed(ms);
      // What waits here wasn't shown: a question would take the keys that were typed before it as its answer.
      await new Promise(r => { setTimeout(r, ms); });
      return false;
    },
    get drops() { return outbox.drops; },
    async stop() {
      let continued = false;
      const onContinue = (): void => { continued = true; };
      process.on("SIGCONT", onContinue);
      write((mode ? "\x1b[?2027l" : "") + COOKED);
      held = "";
      await outbox.flushed(500);
      // After a signal from outside, a shell may have the terminal back already. Then the system stops the program right here, and once it goes on it was stopped.
      take(false);
      if (!group) await new Promise(r => { setTimeout(r, 20); });
      process.off("SIGCONT", onContinue);
      if (!continued) {
        // The system's own stop, which does nothing where no shell could bring the program back.
        process.off("SIGTSTP", onStop);
        process.kill(group ? 0 : process.pid, "SIGTSTP");
        await new Promise(r => { setTimeout(r, 20); });
        process.on("SIGTSTP", onStop);
      }
      if (closed) return;
      take(readers > 0);
      if (mode) held = "\x1b[?2027h" + (held ?? "");
      release();
    },
    async close() {
      if (closed) return;
      release();
      await outbox.flushed(CLOSE_WAIT_MS);
      back();
      await outbox.flushed(LAST_WAIT_MS);
      outbox.stop();
      closed = true;
      process.off("exit", atExit);
      process.off("SIGTSTP", onStop);
      if (out > 2) try { closeSync(out); } catch { /* nothing is lost */ }
    },
  };
  if (live && !dumb) {
    const giveBack = tty.raw();
    try { ({ grouping: tty.grouping, mode } = await ask(tty)); }
    finally { giveBack(); }
  }
  return tty;
}
