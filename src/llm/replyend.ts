// Where a model's reply ends (spec 264): only its first js block runs, so what follows from a second block on, or from a result that the model makes up
// itself, is of no use and misleads it later. Reads the text as it comes, whatever parts it comes in, and lets through what belongs to the reply.
//
// What a block is agrees with src/agent/jsblocks.ts, which reads whole texts.

/** The words that a message with a result starts with. */
export const RESULT_LINE = "Result of your code:";
/** Why a reply ended early: at a second block, at a made-up result, or by a stop sequence before its first js block was whole. */
export type EndedAt = "block" | "result" | "sequence";
/**
 * What makes a model stop by itself in the usual shapes, so that the provider still says what the reply took. Each has the end of a block or a line of its own in
 * it, as a fixed text can't tell the first js block from the second; `ReplyEnd` alone decides whether the reply is over.
 */
export const STOP_SEQUENCES: readonly string[] = [...["\n", "\n\n", "\n\n\n"].map(gap => "```" + gap + "```js\n"), `\n${RESULT_LINE}\n`];

const LINE_END = /[\n\r\u0085\u2028\u2029]/, NEXT_LINE = /[\n\r\u0085\u2028\u2029]/g, SPACE = /\s/, INFO_ENDS = /[ \t\n\x0b\f\r`]/, JS = /^(js|javascript)$/i;
/** The most blanks before a fence. */
const DEPTH = 3;
/** No label that matters is longer. */
const LABEL = 12;

export class ReplyEnd {
  /** What was let through. */
  text = "";
  ended: Exclude<EndedAt, "sequence"> | null = null;
  #out: (text: string) => void;
  /** Text that may be the start of what ends the reply: a line that isn't decided yet, another block that is empty so far, and the line ends before them. */
  #held = "";
  /** The open block, or null outside of one. */
  #block: { readonly fence: string; readonly length: number; readonly js: boolean; empty: boolean } | null = null;
  /** The first js block is closed. */
  #ran = false;
  /** Where in its line the text is; `rest` is an opening line behind its label, which goes on to the next \n. */
  #at: "start" | "fence" | "label" | "rest" | "closed" | "result" | "plain" = "start";
  #blanks = 0;
  #mark = "";
  #count = 0;
  #label = "";
  constructor(out: (text: string) => void) { this.#out = out; }

  /** Whether the reply goes on. */
  feed(part: string): boolean {
    if (this.ended !== null) return false;
    /** Up to where the part, and all that was held, belongs to the reply, whatever comes; -1 for nowhere. */
    let sure = -1;
    for (let i = 0; i < part.length; i++) {
      // Nothing in the middle of a line matters.
      if (this.#at === "plain" && this.#block?.empty !== true) {
        NEXT_LINE.lastIndex = i;
        sure = i = NEXT_LINE.exec(part)?.index ?? part.length;
        if (i === part.length) break;
      }
      const c = part[i]!, blank = this.#at === "start";
      this.#take(c);
      if (this.ended !== null) break;
      if (!this.#holds()) sure = i + 1;
      // A line outside of blocks that is over, without its end: that and blank lines belong to the reply once more text follows.
      else if (this.#block === null && this.#at === "start" && !blank && LINE_END.test(c)) sure = i;
    }
    if (sure >= 0) this.#pass(part.slice(0, sure));
    this.#held += part.slice(Math.max(sure, 0));
    return this.ended === null;
  }
  /**
   * The model stopped at one of STOP_SEQUENCES, which it wrote and the provider leaves out. Once the first js block is whole the reply ends there, also where
   * nothing would end it, such as inside a block of text: the block runs, and what the model wanted to add is lost anyway. Before that the reply isn't over.
   */
  met(sequence: string): void {
    if (this.ended !== null) return;
    const ran = this.#ran, out = this.#out, before = this.text, said: string[] = [];
    this.#out = t => { said.push(t); };
    this.feed(sequence);
    this.#out = out;
    if (this.ended === null && ran) {
      this.text = before;
      this.#held = "";
      this.ended = sequence.includes(RESULT_LINE) ? "result" : "block";
    } else for (const t of said) out(t);
  }
  /** The text is over: what was held back belongs to the reply, unless it is a second block after all. */
  finish(): void {
    if (this.ended !== null) return;
    if (this.#at === "label") this.#opened();
    else if (this.#at === "closed" || this.#block !== null && this.#at === "fence" && this.#count >= this.#block.length && this.#mark === this.#block.fence) this.#close();
    if (this.ended === null) this.#pass("");
  }
  #pass(more: string): void {
    const t = this.#held + more;
    this.#held = "";
    if (t === "") return;
    this.text += t;
    this.#out(t);
  }
  #holds(): boolean { return this.#ran && (this.#block === null ? this.#at !== "plain" : this.#block.empty); }

  #take(c: string): void {
    if (this.#at === "rest") {
      if (c === "\n") this.#start();
      return;
    }
    if (this.#at === "label") {
      if (this.#label === "" && (c === " " || c === "\t")) return;
      if (!INFO_ENDS.test(c)) {
        if (this.#label.length < LABEL) this.#label += c;
        return;
      }
      this.#opened();
      if (this.ended === null && c === "\n") this.#start();
      return;
    }
    const b = this.#block;
    if (this.#at === "fence" && c !== this.#mark) {
      const enough = this.#count >= (b?.length ?? 3) && (b === null || b.fence === this.#mark);
      if (enough && b === null) {
        this.#at = "label";
        this.#label = "";
        this.#take(c);
        return;
      }
      this.#at = enough ? "closed" : "plain";
      if (!enough && b !== null) b.empty = false;
    }
    if (LINE_END.test(c)) {
      if (this.#at === "closed") this.#close();
      this.#start();
    } else if (this.#at === "start" && (c === " " || c === "\t") && this.#blanks < DEPTH) this.#blanks++;
    else if (this.#at === "start" && (c === "`" || c === "~")) {
      this.#at = "fence";
      this.#mark = c;
      this.#count = 1;
    } else if (this.#at === "fence") this.#count++;
    else if (this.#at === "closed" && (c === " " || c === "\t")) return;
    else if (b === null && (this.#at === "result" || this.#at === "start" && this.#blanks === 0) && c === RESULT_LINE[this.#at === "start" ? 0 : this.#count]) {
      this.#count = this.#at === "start" ? 1 : this.#count + 1;
      this.#at = "result";
      if (this.#ran && this.#count === RESULT_LINE.length) this.ended = "result";
    } else {
      // A block of nothing but white space is empty, however far in that is.
      if (b !== null && !SPACE.test(c)) b.empty = false;
      this.#at = "plain";
    }
  }
  #start(): void {
    this.#at = "start";
    this.#blanks = 0;
  }
  /** The label of an opening fence is whole. */
  #opened(): void {
    const js = JS.test(this.#label);
    if (js && this.#ran) this.ended = "block";
    this.#block = { fence: this.#mark, length: this.#count, js, empty: true };
    this.#at = "rest";
  }
  #close(): void {
    const { js, empty } = this.#block!;
    if (empty && this.#ran) this.ended = "block";
    this.#block = null;
    this.#ran ||= js;
  }
}
