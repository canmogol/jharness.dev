// Where the terminal's text goes (specs 055, 067, 078, 112, 186). While the prompt is read, or a turn runs beside it, whole lines go above it and the rest of a
// line waits for its end; otherwise text goes where the cursor is. A rule may wait to go out before the next text, so that a sent message and what answers it
// are set apart.
//
// Text belongs to a speaker, who is what a thread was in the original: the main agent's turn, a command, a subagent. So half a line of one never ends up in
// another's, and while a question is shown only its asker is heard.
import { AsyncLocalStorage } from "node:async_hooks";
import { wrapColored } from "./wrap.ts";

const speakers = new AsyncLocalStorage<string>();
export const Speaker = {
  /** Runs `body`, what it goes on to do later too, as this speaker. */
  as: <T>(who: string, body: () => T): T => speakers.run(who, body),
  now: (): string => speakers.getStore() ?? "",
};
/** Heard alone while a question that is over leaves the screen: nobody. */
const NOBODY = "\0nobody";
/** What prints whole lines, each with its end, above a line that is read. */
export interface Above { readonly reading: boolean; printAbove(text: string): void }

export class AboveWriter {
  #above = false;
  /** Who is heard alone, while a question is shown. */
  #only: string | null = null;
  /** Each speaker's text that waits: for the end of its line, or until it is heard. */
  readonly #waiting = new Map<string, string>();
  #rule: string | null = null;
  /** The command whose lines are wrapped for the window, and the start of its line. */
  #wrapped: string | null = null;
  #line = "";
  constructor(private readonly direct: (text: string) => void, private readonly reader: Above | null, private readonly columns: () => number = () => 0) {}

  /** Whole lines above the prompt, also between two reads: a turn runs beside it. */
  above(on: boolean): void { this.#above = on; }
  get lines(): boolean { return this.#above || (this.reader?.reading ?? false); }
  /** The line goes out once, before whatever comes next; a later one takes its place. */
  ruleBeforeNext(line: string): void { this.#rule = line; }
  dropRule(): void { this.#rule = null; }
  get ruleWaits(): boolean { return this.#rule !== null; }
  #takeRule(): string {
    const r = this.#rule;
    this.#rule = null;
    return r === null ? "" : r + "\n";
  }

  write(text: string): void {
    if (text === "") return;
    if (this.#wrapped !== Speaker.now()) { this.#put(text); return; }
    const all = this.#line + text, end = all.lastIndexOf("\n") + 1;
    this.#line = all.slice(end);
    if (end > 0) this.#put(all.slice(0, end - 1).split("\n").map(l => wrapColored(l, this.columns())).join("\n") + "\n");
  }
  #put(text: string): void {
    const who = Speaker.now(), all = (this.#waiting.get(who) ?? "") + text;
    this.#waiting.delete(who);
    if (this.#only !== null && this.#only !== who) this.#waiting.set(who, all);
    else if (this.lines) this.#emit(who, all);
    else this.direct(this.#takeRule() + all);
  }
  /** Prints whole lines above the prompt; what follows them waits. */
  #emit(who: string, all: string): void {
    const end = all.lastIndexOf("\n") + 1;
    if (end > 0) this.#printAbove(all.slice(0, end - 1));
    if (end < all.length) this.#waiting.set(who, all.slice(end));
  }
  #printAbove(text: string): void {
    // With its end, as the last line may be an empty one.
    text = this.#takeRule() + text + "\n";
    if (this.reader) this.reader.printAbove(text); else this.direct(text);
  }

  /** From now on only this speaker's text shows, and the others' waits: a question is shown. */
  hold(): void { if (this.#only !== NOBODY) this.#only = Speaker.now(); }
  /** The question that is shown was stopped, and its row is still being read: what the stop has to say comes under it, so everybody's text waits. */
  silence(): void { this.#only = NOBODY; }
  /** Whether the lines were to end while nobody was heard. */
  #ends = false;
  /** Prints what the others wrote meanwhile, and after a silence what the asker did. */
  release(): void {
    const all = this.#only === NOBODY, ends = this.#ends;
    this.#only = null;
    this.#ends = false;
    for (const [who, waited] of [...this.#waiting]) {
      if (!all && who === Speaker.now()) continue;
      this.#waiting.delete(who);
      const text = ends && !waited.endsWith("\n") ? waited + "\n" : waited;
      if (this.lines) this.#emit(who, text); else this.direct(this.#takeRule() + text);
    }
  }
  /** Ends this speaker's line, if it has begun one, so that it shows now. */
  endLine(): void { this.#ends ||= this.#only === NOBODY; if (this.#only === null || this.#only === Speaker.now()) this.#end(Speaker.now()); }
  /** Ends every speaker's line: a turn's last words show before text goes where the cursor is again. */
  endLines(): void {
    this.#ends ||= this.#only === NOBODY;
    if (this.#only === null || this.#only === Speaker.now()) for (const who of [...this.#waiting.keys()]) this.#end(who);
  }
  #end(who: string): void {
    const text = this.#waiting.get(who);
    if (text === undefined) return;
    this.#waiting.delete(who);
    if (this.lines) this.#printAbove(text); else this.direct(this.#takeRule() + text + "\n");
  }

  /** Runs a command whose lines are wrapped at words for the window (spec 186); others' text is left as it is. */
  async wrapping<T>(body: () => T | Promise<T>): Promise<T> {
    this.#wrapped = Speaker.now();
    try { return await body(); }
    finally { this.partial(); this.#wrapped = null; }
  }
  /** Shows a command's line that isn't over, such as a question's prompt, as it is. */
  partial(): void {
    const line = this.#line;
    this.#line = "";
    if (line !== "" && this.#wrapped === Speaker.now()) this.#put(line);
  }
}
