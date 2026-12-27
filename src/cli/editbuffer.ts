// The line being edited: its text, the cursor, what was killed, and what can be undone. It knows nothing of keys or the terminal. Each command does what
// JLine's widget of that name does, for `count` times where that means something, and says whether it did anything (else the terminal beeps).
import { isFlag, wcwidth, type Grouping } from "./width.ts";

/** What makes up a word besides letters and digits (spec 070): JLine's own without "/", so that deleting a word of a path goes one folder at a time. */
const WORD_CHARS = "*?_-.[]~=&;!#$%^(){}<>";
const LETTER_OR_DIGIT = /^[\p{L}\p{Nd}]$/u;
const isWord = (c: string): boolean => LETTER_OR_DIGIT.test(c) || c !== "" && c < "\x80" && WORD_CHARS.includes(c);
const isDelimiter = (c: string): boolean => !LETTER_OR_DIGIT.test(c);
/** A longer text isn't kept for undo at each key. */
const UNDO_CHARS = 1000;
const RING = 60;

interface State { readonly text: string; readonly cursor: number }
interface Undo { readonly state: State; readonly before: Undo | null; after: Undo | null }

export class EditBuffer {
  text = "";
  /** Where the next character goes, in UTF-16 units, never inside a character. */
  cursor = 0;
  /** Ctrl-X Ctrl-O: typing replaces. */
  overTyping = false;
  /** How often the next command runs (Alt-3, Alt--). */
  count = 1;
  /** Where the marked or pasted part starts that shows inverted, or null. */
  region: number | null = null;
  mark = -1;
  /** The column that going up and down keeps, in characters. */
  #column: number | null = null;
  #undo: Undo | null = null;
  // The kill ring stays from line to line.
  readonly #ring: string[] = [];
  #head = 0;
  /** Whether the last command killed, so that one more adds to it; and whether it yanked. */
  #killed = false;
  #yanked = false;

  /** A new line, with this text in it. */
  start(text: string): void {
    this.set(text);
    this.#undo = null;
    this.region = null;
    this.mark = -1;
    this.count = 1;
  }
  set(text: string): void { this.text = text; this.to(text.length); }
  to(at: number): void {
    this.cursor = Math.max(0, Math.min(at, this.text.length));
    this.#column = null;
  }
  insert(s: string): void {
    this.text = this.text.slice(0, this.cursor) + s + this.text.slice(this.cursor);
    this.to(this.cursor + s.length);
  }
  /** What a key types, for `count` times. */
  type(s: string): boolean {
    for (let n = this.count; n > 0; n--) this.put(s);
    return true;
  }
  put(s: string): void {
    if (this.overTyping) this.#remove(this.cursor, this.#over(this.cursor, [...s].length));
    this.insert(s);
  }
  #remove(from: number, to: number): string {
    const gone = this.text.slice(from, to);
    this.text = this.text.slice(0, from) + this.text.slice(to);
    this.to(from);
    return gone;
  }
  get beforeCursor(): string { return this.text.slice(0, this.cursor); }

  // ---- Characters and lines

  /** The character that starts at `i`, or that ends there; "" past an end. */
  #at(i: number): string { const c = i < 0 ? undefined : this.text.codePointAt(i); return c === undefined ? "" : String.fromCodePoint(c); }
  #before(i: number): string { return i <= 0 ? "" : this.#at(i > 1 && /[\udc00-\udfff]/.test(this.text[i - 1]!) && /[\ud800-\udbff]/.test(this.text[i - 2]!) ?
    i - 2 : i - 1); }
  get next(): string { return this.#at(this.cursor); }
  get previous(): string { return this.#before(this.cursor); }
  /** `n` characters on, or back when it is negative. */
  #over(i: number, n: number): number {
    for (; n > 0 && i < this.text.length; n--) i += this.#at(i).length;
    for (; n < 0 && i > 0; n++) i -= this.#before(i).length;
    return i;
  }
  /** The end of the cluster at `i`, or with `back` the start of the one before it, on a terminal that draws clusters. */
  #cluster(i: number, back: boolean, g: Grouping): number {
    if (g === null) return this.#over(i, back ? -1 : 1);
    const joins = (c: string): boolean => c >= " " && c !== "\u200d" && wcwidth(c.codePointAt(0)!) === 0,
      flag = (c: string): boolean => c !== "" && isFlag(c.codePointAt(0)!);
    if (!back) {
      if (i >= this.text.length) return i;
      const first = this.#at(i);
      let end = i + first.length;
      if (flag(first) && flag(this.#at(end))) return end + this.#at(end).length;
      for (let c: string; (c = this.#at(end)) !== ""; ) {
        if (c === "\u200d" && end + 1 < this.text.length) end += 1 + this.#at(end + 1).length;
        else if (joins(c) || c === "\u200d") end += c.length;
        else break;
      }
      return end;
    }
    const step = (at: number): number => at - this.#before(at).length;
    let at = step(i);
    while (at > 0 && joins(this.#at(at))) at = step(at);
    while (at > 1 && this.#before(at) === "\u200d") {
      at = step(step(at));
      while (at > 0 && joins(this.#at(at))) at = step(at);
    }
    return at > 0 && flag(this.#at(at)) && flag(this.#before(at)) ? step(at) : at;
  }
  get #lineStart(): number { return this.#startBefore(this.cursor); }
  get #lineEnd(): number { const e = this.text.indexOf("\n", this.cursor); return e < 0 ? this.text.length : e; }

  /** Runs a command backwards for a negative count. */
  #turned(other: () => boolean): boolean {
    this.count = -this.count;
    try { return other(); } finally { this.count = -this.count; }
  }
  #times(f: () => boolean | void): void { for (let n = this.count; n > 0; n--) if (f() === false) break; }

  // ---- Moving

  forwardChar(g: Grouping): boolean {
    const was = this.cursor;
    if (g === null) this.to(this.#over(was, this.count)); else this.#times(() => this.to(this.#cluster(this.cursor, false, g)));
    return this.cursor !== was;
  }
  backwardChar(g: Grouping): boolean {
    const was = this.cursor;
    if (g === null) this.to(this.#over(was, -this.count)); else this.#times(() => this.to(this.#cluster(this.cursor, true, g)));
    return this.cursor !== was;
  }
  beginningOfLine(): boolean {
    this.#times(() => this.to(this.#lineStart === this.cursor && this.cursor > 0 ? this.#startBefore(this.cursor - 1) : this.#lineStart));
    return true;
  }
  /** The start of the line that `i` is in. */
  #startBefore(i: number): number { return i <= 0 ? 0 : this.text.lastIndexOf("\n", i - 1) + 1; }
  endOfLine(): boolean {
    this.#times(() => {
      const at = this.cursor < this.text.length && this.next === "\n" ? this.cursor + 1 : this.cursor, e = this.text.indexOf("\n", at);
      this.to(e < 0 ? this.text.length : e);
    });
    return true;
  }
  /** From `i` over what isn't a word and then a word (forward), or back. */
  #wordFrom(i: number, back: boolean): number {
    if (back) {
      while (i > 0 && !isWord(this.#before(i))) i -= this.#before(i).length;
      while (i > 0 && isWord(this.#before(i))) i -= this.#before(i).length;
    } else {
      while (i < this.text.length && !isWord(this.#at(i))) i += this.#at(i).length;
      while (i < this.text.length && isWord(this.#at(i))) i += this.#at(i).length;
    }
    return i;
  }
  forwardWord(): boolean {
    if (this.count < 0) return this.#turned(() => this.backwardWord());
    this.#times(() => {
      let i = this.cursor;
      while (i < this.text.length && isWord(this.#at(i))) i += this.#at(i).length;
      while (i < this.text.length && !isWord(this.#at(i))) i += this.#at(i).length;
      this.to(i);
    });
    return true;
  }
  backwardWord(): boolean {
    if (this.count < 0) return this.#turned(() => this.forwardWord());
    this.#times(() => this.to(this.#wordFrom(this.cursor, true)));
    return true;
  }
  #columnNow(): number { return this.#column ??= [...this.text.slice(this.#lineStart, this.cursor)].length; }
  #goTo(start: number, end: number, column: number): boolean {
    this.cursor = Math.min(this.#over(start, column), end);
    this.#column = column;
    return true;
  }
  up(): boolean {
    const start = this.#lineStart, column = this.#columnNow();
    return start > 0 && this.#goTo(this.#startBefore(start - 1), start - 1, column);
  }
  down(): boolean {
    const end = this.#lineEnd, column = this.#columnNow();
    if (end >= this.text.length) return false;
    const e = this.text.indexOf("\n", end + 1);
    return this.#goTo(end + 1, e < 0 ? this.text.length : e, column);
  }
  /** Ctrl-X Ctrl-B, and where a closing bracket's other half is: moves to it. */
  matchBracket(): boolean {
    const kinds = "[{()}]", kind = this.next === "" ? -1 : kinds.indexOf(this.next);
    if (kind < 0) return false;
    const other = kinds[5 - kind]!, step = kind < 3 ? 1 : -1, own = this.next;
    for (let i = this.cursor + step, open = 1; i >= 0 && i < this.text.length; i += step) {
      if (this.text[i] === own) open++;
      else if (this.text[i] === other && --open === 0) { this.to(i); return true; }
    }
    return false;
  }

  // ---- Changing

  deleteChar(g: Grouping): boolean {
    if (this.count < 0) return this.#turned(() => this.backwardDeleteChar(g));
    if (this.cursor === this.text.length) return false;
    this.#times(() => { this.#remove(this.cursor, this.#cluster(this.cursor, false, g)); });
    return true;
  }
  backwardDeleteChar(g: Grouping): boolean {
    if (this.count < 0) return this.#turned(() => this.deleteChar(g));
    if (this.cursor === 0) return false;
    this.#times(() => { this.#remove(this.#cluster(this.cursor, true, g), this.cursor); });
    return true;
  }
  /** Takes `length` units before the cursor away. */
  backspace(length: number): void { this.#remove(Math.max(0, this.cursor - length), this.cursor); }
  killWord(): boolean {
    if (this.count < 0) return this.#turned(() => this.backwardKillWord());
    let end = this.cursor;
    this.#times(() => { end = this.#wordFrom(end, false); });
    this.#kill(this.#remove(this.cursor, end), false);
    return true;
  }
  backwardKillWord(): boolean {
    if (this.count < 0) return this.#turned(() => this.killWord());
    let start = this.cursor;
    this.#times(() => { start = this.#wordFrom(start, true); });
    this.#kill(this.#remove(start, this.cursor), true);
    return true;
  }
  copyPreviousWord(): boolean {
    if (this.count <= 0) return false;
    for (let n = this.count, end = this.cursor; ; ) {
      const start = this.#wordFrom(end, true);
      if (--n === 0) { this.insert(this.text.slice(start, end)); return true; }
      if (start === 0) return false;
      end = start;
    }
  }
  /** Changes the case of the next words; with a negative count the cursor stays. */
  changeCase(how: "up" | "down" | "capital"): boolean {
    const was = this.cursor;
    // One character stays one, as in the original: ß has no upper case of its own.
    const one = (c: string, d: string): string => [...d].length === 1 ? d : c;
    for (let n = Math.abs(this.count); n > 0; n--) {
      while (this.next !== "" && !isWord(this.next)) this.to(this.cursor + this.next.length);
      let first = how === "capital";
      while (first && isWord(this.next) && !/^\p{L}$/u.test(this.next)) this.to(this.cursor + this.next.length);
      for (let c: string; isWord(c = this.next); first = false) {
        this.#remove(this.cursor, this.cursor + c.length);
        this.insert(one(c, how === "up" || first ? c.toUpperCase() : c.toLowerCase()));
      }
    }
    if (this.count < 0) this.to(was);
    return true;
  }
  /** Swaps the character before the cursor with the one at it, within the line. */
  transposeChars(g: Grouping): boolean {
    const start = this.#lineStart, end = this.#lineEnd, back = this.count < 0;
    if (this.#over(start, 2) > end || this.#over(start, 1) >= end) return false;
    for (let n = Math.abs(this.count); n > 0; n--) {
      if (this.cursor <= start) this.to(this.#over(start, 1));
      if (this.cursor >= end) this.to(this.#over(end, -1));
      const at = this.cursor, from = this.#cluster(at, true, g), to = this.#cluster(at, false, g), a = this.text.slice(from, at), b = this.text.slice(at, to);
      this.text = this.text.slice(0, from) + b + a + this.text.slice(to);
      this.to(back ? from : to);
    }
    return true;
  }
  transposeWords(): boolean {
    const from = this.#lineStart, to = this.#lineEnd, line = this.text.slice(from, to),
      words = [...line.matchAll(/[\p{L}\p{Nd}]+/gu)].map(m => ({ start: from + m.index,
      end: from + m.index + m[0].length }));
    if (words.length < 2) return false;
    const back = this.count < 0;
    for (let n = Math.abs(this.count); n > 0; n--) {
      // The word at the cursor, or the gap where one could be, and the next one that way; at the last one, the other way.
      let start1 = this.cursor;
      while (start1 > from && !isDelimiter(this.#before(start1))) start1 -= this.#before(start1).length;
      let end1 = start1;
      do end1 += this.#at(end1).length; while (end1 < to && !isDelimiter(this.#at(end1)));
      const all = this.#words(from, to), after = all.find(w => w.start >= end1), before = all.findLast(w => w.end <= start1),
        other = back ? before ?? after : after ?? before;
      if (!other) return true;
      const [a, b] = start1 < other.start ? [{ start: start1, end: end1 }, other] : [other, { start: start1, end: end1 }], t = this.text;
      this.text = t.slice(0, a.start) + t.slice(b.start, b.end) + t.slice(a.end, b.start) + t.slice(a.start, a.end) + t.slice(b.end);
      this.to(back ? a.end : b.end);
    }
    return true;
  }
  #words(from: number, to: number): { start: number; end: number }[] {
    return [...this.text.slice(from, to).matchAll(/[\p{L}\p{Nd}]+/gu)].map(m => ({ start: from + m.index, end: from + m.index + m[0].length }));
  }
  /** Ctrl-X Ctrl-J: this line and the next become one. */
  join(): boolean {
    if (!this.down()) return false;
    this.to(this.#lineStart);
    this.backspace(1);
    this.insert(" ");
    this.to(this.cursor - 1);
    return true;
  }

  // ---- Killing and yanking

  #kill(s: string, before: boolean): void {
    this.#yanked = false;
    const now = this.#ring[this.#head];
    if (this.#killed && now !== undefined) { this.#ring[this.#head] = before ? s + now : now + s; return; }
    this.#killed = true;
    if (now !== undefined) this.#head = (this.#head + 1) % RING;
    this.#ring[this.#head] = s;
  }
  /** Before each command: a kill adds to the last one only right after it, and Alt-Y replaces only what was just yanked. */
  before(widget: string): void {
    if (widget !== "yank" && widget !== "yank-pop") this.#yanked = false;
    if (!["kill-line", "kill-whole-line", "backward-kill-word", "kill-word"].includes(widget)) this.#killed = false;
  }
  killAll(): boolean {
    this.#kill(this.text, false);
    this.set("");
    return true;
  }
  killWholeLine(): boolean {
    if (this.text === "") return false;
    let start = this.#lineStart, end = start;
    if (this.count < 0) {
      end = this.#lineEnd;
      start = end;
      for (let n = -this.count; n > 0; n--) start = this.#startBefore(start) - 1;
      // Past the first line there is nothing to take, and the cursor goes to the start.
      if (start < 0) { this.to(0); this.#remove(0, Math.min(end - start, this.text.length)); this.#kill("", false); return true; }
    } else for (let n = this.count; n > 0; n--) { const e = this.text.indexOf("\n", end); end = e < 0 ? this.text.length : e + 1; }
    this.#kill(this.#remove(start, end), false);
    return true;
  }
  killLine(): boolean {
    if (this.count < 0) return this.#turned(() => this.#backwardKillLine());
    if (this.cursor === this.text.length) return false;
    let end = this.cursor;
    this.#times(() => {
      if (this.text[end] === "\n") end++;
      else { const e = this.text.indexOf("\n", end); end = e < 0 ? this.text.length : e; }
    });
    this.#kill(this.#remove(this.cursor, end), false);
    return true;
  }
  #backwardKillLine(): boolean {
    if (this.cursor === 0) return false;
    let start = this.cursor;
    this.#times(() => { start = this.text[start - 1] === "\n" ? start - 1 : this.#startBefore(start); });
    this.#kill(this.#remove(start, this.cursor), false);
    return true;
  }
  yank(): boolean {
    const s = this.#ring[this.#head];
    this.#killed = false;
    this.#yanked = true;
    if (s === undefined) return false;
    this.put(s);
    return true;
  }
  yankPop(): boolean {
    const s = this.#ring[this.#head];
    if (!this.#yanked || s === undefined) return false;
    this.backspace(s.length);
    this.#head = this.#head === 0 ? this.#ring.length - 1 : this.#head - 1;
    this.put(this.#ring[this.#head]!);
    return true;
  }
  setMark(): boolean {
    if (this.count < 0) { this.region = null; return true; }
    this.region = this.mark = this.cursor;
    return true;
  }
  exchangeMark(): boolean {
    const m = Math.max(0, this.mark);
    this.mark = this.cursor;
    this.to(m);
    if (this.count > 0) this.region = this.mark;
    return true;
  }

  // ---- Undo

  /** Keeps the state after a command that changed the text. */
  keep(): void {
    if (this.text.length > UNDO_CHARS) return;
    const u: Undo = { state: { text: this.text, cursor: this.cursor }, before: this.#undo, after: null };
    if (this.#undo) this.#undo.after = u;
    this.#undo = u;
  }
  #restore(u: Undo | null | undefined): boolean {
    if (!u) return false;
    this.#undo = u;
    this.text = u.state.text;
    this.to(u.state.cursor);
    return true;
  }
  undo(): boolean { return this.#restore(this.#undo?.before); }
  redo(): boolean { return this.#restore(this.#undo?.after); }
}
