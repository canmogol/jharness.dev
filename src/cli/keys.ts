// What is typed: the keys that wait to be read, and the tree that turns their sequences into the editor's widgets.
import { SYSTEM, type HostClock } from "../events/clock.ts";
import { Breath, CHUNK } from "../events/slices.ts";

/** No more keys will come; none came in time; the read was ended (`interrupt`). */
export const EOF = -1, EXPIRED = -2, INTERRUPTED = -3;
/** What stands around pasted text. */
export const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * The keys typed and not read yet, as code points. One reader at a time: the prompt, a question or an Esc watcher. While somebody reads, `reading` keeps the
 * terminal's input open; in between, what is typed waits in the terminal.
 */
export class KeyInput {
  readonly #keys: number[] = [];
  #ended = false;
  #stopped = false;
  #interrupted = false;
  #wake: ((why: number) => void) | null = null;
  /** The first half of a character whose second half is still to come. */
  #half = "";
  /** Called as an Esc comes in, before it is known whether it is a key of its own. */
  onEscape: () => void = () => {};
  constructor(private readonly clock: HostClock = SYSTEM) {}

  /** Whether the system holds keys that didn't come in yet. */
  unread: () => boolean = () => false;

  type(text: string): void {
    if (this.#stopped) return;
    if (text.includes("\x1b")) this.onEscape();
    text = this.#half + text;
    this.#half = /[\ud800-\udbff]$/.exec(text)?.[0] ?? "";
    if (this.#half !== "") text = text.slice(0, -1);
    for (const c of text) this.#keys.push(c.codePointAt(0)!);
    if (this.#keys.length > 0) this.#wake?.(0);
  }
  /** Puts keys before those that wait. */
  pushBack(text: string): void {
    this.#keys.unshift(...Array.from(text, c => c.codePointAt(0)!));
    if (this.#keys.length > 0) this.#wake?.(0);
  }
  end(): void { this.#ended = true; this.#wake?.(EOF); }
  /** The program ends: every read does, now and from now on, and what is typed is nobody's answer. */
  stop(): void {
    this.#stopped = true;
    this.#keys.length = 0;
    this.end();
  }
  /** Ends the read that waits now, or else the next one. */
  interrupt(): void { if (this.#wake) this.#wake(INTERRUPTED); else this.#interrupted = true; }
  /** Forgets an interrupt that ended nothing. */
  settle(): void { this.#interrupted = false; }
  /** Whether a key can be read right now. */
  get ready(): boolean { return this.#keys.length > 0 && !this.#interrupted; }
  get ended(): boolean { return this.#ended && this.#keys.length === 0; }

  /** The next key without taking it, or why there is none; waits at most `ms`, or as long as it takes. */
  async peek(ms: number | null = null): Promise<number> {
    if (this.#interrupted) { this.#interrupted = false; return INTERRUPTED; }
    if (this.#keys.length > 0) return this.#keys[0]!;
    if (this.#ended) return EOF;
    if (ms !== null && ms <= 0) return EXPIRED;
    if (this.#wake) throw new Error("two readers of one terminal");
    const woken = Promise.withResolvers<number>(), cancel = ms === null ? null : this.clock.after(ms, () => woken.resolve(EXPIRED));
    this.#wake = woken.resolve;
    let why: number;
    try { why = await woken.promise; }
    finally { this.#wake = null; cancel?.(); }
    // The program may have ended since the key came, which takes it away.
    return why === 0 ? this.#keys[0] ?? EOF : why;
  }
  async read(ms: number | null = null): Promise<number> {
    const k = await this.peek(ms);
    if (k >= 0) this.#keys.shift();
    return k;
  }
  /**
   * What is pasted, up to its end mark, which is taken too. A paste comes in pieces, on a slow link with long pauses: it is taken whole, however long that
   * takes and even when the read is to end meanwhile, as what is left of it would be read as keys, by a question perhaps; `interrupted` then says so.
   */
  async pasted(): Promise<{ text: string; interrupted: boolean }> {
    const ks = this.#keys, breath = new Breath(), mark = Array.from(PASTE_END, c => c.codePointAt(0)!);
    for (let from = 0, interrupted = false; ;) {
      for (let i = ks.indexOf(mark[0]!, from); i >= 0; i = ks.indexOf(mark[0]!, i + 1))
        if (mark.every((c, j) => ks[i + j] === c)) {
          // The piece that just came took its time already.
          await breath.take();
          const got = ks.slice(0, i), rest = ks.slice(i + mark.length);
          // Taking a million keys out of the front of the list would hold the thread.
          ks.length = 0;
          for (const k of rest) ks.push(k);
          return { text: await inPieces(got, breath), interrupted };
        }
      from = Math.max(0, ks.length - mark.length + 1);
      const why = await this.#more();
      if (why === INTERRUPTED) interrupted = true;
      else if (why === EOF) return { text: this.takeAll(), interrupted };
    }
  }
  /** Ends when more keys came than there are now, or gives why none do. */
  async #more(): Promise<number> {
    if (this.#ended) return EOF;
    if (this.#interrupted) { this.#interrupted = false; return INTERRUPTED; }
    const woken = Promise.withResolvers<number>();
    this.#wake = woken.resolve;
    try { return await woken.promise; }
    finally { this.#wake = null; }
  }
  /** Everything that waits. */
  takeAll(): string { return text(this.#keys.splice(0)); }
}
/** Their text, others having their turn meanwhile: a paste can be long. */
async function inPieces(codePoints: readonly number[], breath: Breath): Promise<string> {
  let s = "";
  for (let i = 0; i < codePoints.length; i += CHUNK) {
    s += text(codePoints.slice(i, i + CHUNK));
    await breath.take();
  }
  return s;
}
function text(codePoints: readonly number[]): string {
  let s = "";
  // fromCodePoint takes its arguments from the stack.
  for (let i = 0; i < codePoints.length; i += 4096) s += String.fromCodePoint(...codePoints.slice(i, i + 4096));
  return s;
}

/** A node of the tree: what the keys so far mean, and what more of them may. */
class Node { widget: string | null = null; readonly next = new Map<string, Node>(); }
export const ctrl = (letter: string): string => String.fromCharCode(letter.charCodeAt(0) & 0x1f);
export const alt = (keys: string): string => "\x1b" + keys;

export class KeyMap {
  readonly #root = new Node();
  constructor(...bound: readonly (readonly [widget: string, ...keys: string[]])[]) { for (const [w, ...keys] of bound) this.bind(w, ...keys); }
  bind(widget: string, ...sequences: string[]): void {
    for (const s of sequences) {
      let n = this.#root;
      for (const c of s) { let m = n.next.get(c); if (!m) n.next.set(c, m = new Node()); n = m; }
      n.widget = widget;
    }
  }
  /** What a whole sequence is bound to. */
  bound(sequence: string): string | null { return this.#find(sequence)?.widget ?? null; }
  /** Whether more keys may follow this sequence. */
  goesOn(sequence: string): boolean { return (this.#find(sequence)?.next.size ?? 0) > 0; }
  #find(sequence: string): Node | undefined {
    let n: Node | undefined = this.#root;
    for (const c of sequence) if ((n = n.next.get(c)) === undefined) return undefined;
    return n;
  }
}

/** How long a lone Esc, which also starts the sequences of other keys, waits for one more key. */
export const AMBIGUOUS_MS = 100;
/** What the keys that a terminal sends as a sequence start with, complete or not; and a complete one. */
const SEQUENCE_PART = /^\x1b(?:\[[0-?]*[ -/]*|O)$/, SEQUENCE = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[ -~])$/;
/** So many characters are no key's sequence. */
const LONGEST = 64;

export interface Binding { readonly widget: string; readonly keys: string }
/**
 * Reads the next key: its widget and the keys it was, or a number that says why there is none. `local` is asked before `keys`. A key's sequence that nobody
 * bound is `ignored` whole, so that its end isn't typed as text.
 */
export async function readBinding(input: KeyInput, keys: KeyMap, local: KeyMap | null = null): Promise<Binding | number> {
  for (let seq = ""; ;) {
    const k = await input.read();
    if (k < 0) {
      // What was read of a sequence is what it means alone.
      const w = seq === "" ? null : (local?.bound(seq) ?? keys.bound(seq));
      if (w === null || k === INTERRUPTED) return k;
      return { widget: w, keys: seq };
    }
    seq += String.fromCodePoint(k);
    for (;;) {
      const widget = local?.bound(seq) ?? keys.bound(seq), open = (local?.goesOn(seq) ?? false) || keys.goesOn(seq) || SEQUENCE_PART.test(seq) &&
        seq.length < LONGEST;
      if (open) {
        // Longer sequences start so: this one is meant when nothing follows.
        if (widget === null) break;
        const more = await input.peek(AMBIGUOUS_MS);
        if (more === EXPIRED) return { widget, keys: seq };
        if (more === INTERRUPTED) return more;
        break;
      }
      if (widget !== null) return { widget, keys: seq };
      if (SEQUENCE.test(seq)) return { widget: "ignored", keys: seq };
      if (seq.length === (k > 0xffff ? 2 : 1)) return { widget: k >= 0x80 ? "self-insert" : "ignored", keys: seq };
      // No key starts so: the first character stands alone, and the rest is read again.
      const first = String.fromCodePoint(seq.codePointAt(0)!);
      input.pushBack(seq.slice(first.length));
      const alone = local?.bound(first) ?? keys.bound(first);
      return { widget: alone ?? "ignored", keys: first };
    }
  }
}
