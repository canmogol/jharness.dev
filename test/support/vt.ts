// A terminal's screen for tests: it plays the bytes that a program wrote, as xterm-256color, and gives the rows' text (the original's Vt, spec 151). Colors and
// modes are skipped, but it counts what no text from outside may cause: a title, a clipboard, a reset, an answer the terminal would type.
import { wcwidth } from "../../src/cli/width.ts";

const DEC_FROM = "jklmnqtuvwx", DEC_TO = "┘┐┌└┼─├┤┴┬│";
/** The second half of a character two columns wide. */
const HALF = "";

export class Vt {
  #grid: string[][];
  #row = 0;
  #col = 0;
  #wrapNext = false;
  #top = 0;
  #bottom: number;
  #saved: readonly [number, number] = [0, 0];
  #wrapped: boolean[];
  #graphics = false;
  #rest = "";
  /** Rows that scrolled off the top of the screen. */
  readonly scrolledOff: string[] = [];
  /** What went to the terminal itself: OSC, DCS and other strings, and requests that it answers. */
  readonly strings: string[] = [];
  constructor(public cols: number, public rows: number, private readonly wide = false) {
    this.#grid = Array.from({ length: rows }, () => this.#blank());
    this.#wrapped = Array<boolean>(rows).fill(false);
    this.#bottom = rows - 1;
  }
  static play(cols: number, rows: number, written: string, wide = false): Vt {
    const vt = new Vt(cols, rows, wide);
    vt.write(written);
    return vt;
  }
  #blank(): string[] { return Array<string>(this.cols).fill(" "); }
  get cursor(): readonly [row: number, column: number] { return [this.#row, this.#col]; }
  /** The rows' text without the spaces at their ends. */
  get lines(): string[] { return this.#grid.map(r => r.join("").trimEnd()); }
  /** The same, with what the terminal wrapped joined again. */
  get logicalLines(): string[] {
    const out: string[] = [];
    let line = "";
    for (const [i, r] of this.#grid.entries()) {
      line += r.join("");
      if (!this.#wrapped[i] || i === this.rows - 1) { out.push(line.trimEnd()); line = ""; }
    }
    return out;
  }
  get text(): string { return this.lines.join("\n"); }

  write(s: string): void {
    s = this.#rest + s;
    this.#rest = "";
    for (let i = 0; i < s.length; ) {
      const c = s[i]!;
      if (c === "\x1b") {
        const end = this.#escape(s, i + 1);
        // Cut off in the middle: the rest comes with the next write.
        if (end < 0) { this.#rest = s.slice(i); return; }
        i = end;
        continue;
      }
      const ch = String.fromCodePoint(s.codePointAt(i)!);
      i += ch.length;
      switch (c) {
        case "\r": this.#col = 0; this.#wrapNext = false; break;
        case "\n": case "\x0b": case "\x0c": this.#feed(); break;
        case "\b": this.#col = Math.max(0, this.#col - 1); this.#wrapNext = false; break;
        case "\t": this.#col = Math.min(this.cols - 1, (Math.trunc(this.#col / 8) + 1) * 8); break;
        default: if (c >= " " && c !== "\x7f") this.#put(ch);
      }
    }
  }
  #put(c: string): void {
    const w = this.wide ? wcwidth(c.codePointAt(0)!) : 1;
    if (w <= 0) {
      // It joins the character before it.
      const at = this.#wrapNext ? this.#col : this.#col - 1;
      if (at >= 0) this.#grid[this.#row]![at] += c;
      return;
    }
    if (this.#wrapNext || w === 2 && this.#col === this.cols - 1) {
      this.#col = 0;
      this.#wrapped[this.#row] = true;
      this.#feed();
    }
    const at = this.#graphics ? DEC_FROM.indexOf(c) : -1, r = this.#grid[this.#row]!;
    if (r[this.#col] === HALF && this.#col > 0) r[this.#col - 1] = " ";
    if (r[this.#col + w] === HALF) r[this.#col + w] = " ";
    r[this.#col] = at >= 0 ? DEC_TO[at]! : c;
    if (w === 2) r[this.#col + 1] = HALF;
    if (this.#col + w >= this.cols) { this.#col = this.cols - 1; this.#wrapNext = true; } else this.#col += w;
  }
  #feed(): void {
    this.#wrapNext = false;
    if (this.#row === this.#bottom) this.#scrollUp(this.#top, this.#bottom, 1);
    else if (this.#row < this.rows - 1) this.#row++;
  }
  #scrollUp(from: number, to: number, n: number): void {
    for (let k = 0; k < n; k++) {
      const [gone] = this.#grid.splice(from, 1);
      if (from === 0) this.scrolledOff.push(gone!.join("").trimEnd());
      this.#grid.splice(to, 0, this.#blank());
      this.#wrapped.splice(from, 1);
      this.#wrapped.splice(to, 0, false);
    }
  }
  #scrollDown(from: number, to: number, n: number): void {
    for (let k = 0; k < n; k++) {
      this.#grid.splice(to, 1);
      this.#grid.splice(from, 0, this.#blank());
      this.#wrapped.splice(to, 1);
      this.#wrapped.splice(from, 0, false);
    }
  }
  /** Reads one sequence after its ESC; gives where the next text starts, or -1 when its end is missing. */
  #escape(s: string, i: number): number {
    const c = s[i];
    if (c === undefined) return -1;
    if (c === "[") return this.#csi(s, i + 1);
    if ("]P_^X".includes(c)) {
      const end = /\x07|\x1b\\/g;
      end.lastIndex = i + 1;
      const m = end.exec(s);
      if (!m) return -1;
      this.strings.push(c + s.slice(i + 1, m.index));
      return m.index + m[0].length;
    }
    if ("()*+#%".includes(c)) {
      if (s[i + 1] === undefined) return -1;
      if (c === "(") this.#graphics = s[i + 1] === "0";
      return i + 2;
    }
    switch (c) {
      case "7": this.#saved = [this.#row, this.#col]; break;
      case "8": [this.#row, this.#col] = this.#saved; this.#wrapNext = false; break;
      case "M": if (this.#row === this.#top) this.#scrollDown(this.#top, this.#bottom, 1); else if (this.#row > 0) this.#row--; break;
      case "D": this.#feed(); break;
      case "E": this.#col = 0; this.#feed(); break;
      case "c": case "Z": this.strings.push(c); break;
    }
    return i + 1;
  }
  #csi(s: string, i: number): number {
    const m = /^([0-?]*)([ -/]*)([@-~])/.exec(s.slice(i, i + 200));
    if (!m) return s.length - i < 200 ? -1 : i;
    const [all, body = "", between, cmd = ""] = m, end = i + all.length;
    if ("cn".includes(cmd) || between === "$" && cmd === "p") this.strings.push("[" + all);
    if (/^[?<=>]/.test(body) || between !== "" || "mnhltcqp".includes(cmd)) return end;
    const p = body === "" ? [] : body.split(";").map(x => Number.parseInt(x, 10) || 0), arg = (k: number, or: number): number => p[k] || or, n = arg(0, 1),
      clamp = (v: number, max: number): number => Math.max(0, Math.min(max - 1, v)), g = this.#grid;
    this.#wrapNext = false;
    const erase = (row: number, from: number, to: number): void => { g[row]!.fill(" ", from, to); };
    switch (cmd) {
      case "A": this.#row = Math.max(this.#row >= this.#top ? this.#top : 0, this.#row - n); break;
      case "B": this.#row = Math.min(this.#row <= this.#bottom ? this.#bottom : this.rows - 1, this.#row + n); break;
      case "C": this.#col = Math.min(this.cols - 1, this.#col + n); break;
      case "D": this.#col = Math.max(0, this.#col - n); break;
      case "E": this.#row = Math.min(this.rows - 1, this.#row + n); this.#col = 0; break;
      case "F": this.#row = Math.max(0, this.#row - n); this.#col = 0; break;
      case "G": case "`": this.#col = clamp(n - 1, this.cols); break;
      case "d": this.#row = clamp(n - 1, this.rows); break;
      case "H": case "f": this.#row = clamp(n - 1, this.rows); this.#col = clamp(arg(1, 1) - 1, this.cols); break;
      case "J": {
        const how = p[0] ?? 0;
        for (let r = 0; r < this.rows; r++) if (how >= 2 || (how === 0 ? r > this.#row : r < this.#row)) { erase(r, 0, this.cols); this.#wrapped[r] = false; }
        if (how === 0) erase(this.#row, this.#col, this.cols); else if (how === 1) erase(this.#row, 0, this.#col + 1);
        this.#wrapped[this.#row] = false;
        break;
      }
      case "K": {
        const how = p[0] ?? 0;
        erase(this.#row, how === 0 ? this.#col : 0, how === 1 ? this.#col + 1 : this.cols);
        this.#wrapped[this.#row] = false;
        break;
      }
      case "L": if (this.#row >= this.#top && this.#row <= this.#bottom) this.#scrollDown(this.#row, this.#bottom, Math.min(n, this.#bottom - this.#row + 1));
        break;
      case "M": if (this.#row >= this.#top && this.#row <= this.#bottom) this.#scrollUp(this.#row, this.#bottom, Math.min(n, this.#bottom - this.#row + 1));
        break;
      case "S": this.#scrollUp(this.#top, this.#bottom, n); break;
      case "T": this.#scrollDown(this.#top, this.#bottom, n); break;
      case "P": { const r = g[this.#row]!, k = Math.min(n, this.cols - this.#col); r.splice(this.#col, k); r.push(...Array<string>(k).fill(" ")); break; }
      case "@": { const r = g[this.#row]!, k = Math.min(n, this.cols - this.#col); r.splice(this.#col, 0, ...Array<string>(k).fill(" "));
        r.length = this.cols; break; }
      case "X": erase(this.#row, this.#col, Math.min(this.cols, this.#col + n)); break;
      case "r": {
        const t = arg(0, 1) - 1, b = Math.min(this.rows, arg(1, this.rows)) - 1;
        if (t < b) { this.#top = t; this.#bottom = b; }
        this.#row = this.#col = 0;
        break;
      }
      case "s": this.#saved = [this.#row, this.#col]; break;
      case "u": [this.#row, this.#col] = this.#saved; break;
    }
    return end;
  }
  /** The whole screen scrolls again, as after a resize that the program heard nothing of; nothing else changes. */
  forget(): void { [this.#top, this.#bottom] = [0, this.rows - 1]; }
  /**
   * The window gets another size, as xterm and tmux do it: lines that were wrapped are wrapped anew, the cursor stays in its text, and rows that don't fit go
   * off the top. A taller window gets empty rows at its bottom, or with `back` the lines that had gone off the top. xterm itself wraps nothing anew: `cut`.
   * With `bottom` rows under the cursor go first, whatever is in them, as in xterm.js and tmux.
   */
  resize(cols: number, rows: number, { back = false, cut = false, bottom = false } = {}): void {
    if (cols === this.cols && rows === this.rows) return;
    if (cut) this.#wrapped.fill(false);
    if (cut && cols < this.cols) this.#grid = this.#grid.map(r => [...r.slice(0, cols), ...Array<string>(this.cols - cols).fill(" ")]);
    if (cut) this.#col = Math.min(this.#col, cols - 1);
    const logical: string[][] = [[]];
    let at = 0, offset = 0;
    for (let r = 0; r < this.rows; r++) {
      if (r === this.#row) { at = logical.length - 1; offset = logical.at(-1)!.length + this.#col; }
      logical.at(-1)!.push(...this.#grid[r]!);
      if (!this.#wrapped[r]) logical.push([]);
    }
    logical.pop();
    const grid: string[][] = [], wrapped: boolean[] = [];
    let row = 0, col = 0;
    for (const [i, l] of logical.entries()) {
      let end = l.length;
      while (end > 0 && l[end - 1] === " " && !(i === at && end <= offset)) end--;
      const first = grid.length;
      for (let from = 0; from === 0 || from < end; from += cols) {
        const part = l.slice(from, Math.min(end, from + cols));
        grid.push([...part, ...Array<string>(cols - part.length).fill(" ")]);
        wrapped.push(from + cols < end);
      }
      if (i === at) { row = Math.min(first + Math.trunc(offset / cols), grid.length - 1); col = offset % cols; }
    }
    this.cols = cols;
    this.rows = rows;
    while (grid.length > rows && grid.length - 1 > row && (bottom || grid.at(-1)!.every(c => c === " "))) { grid.pop(); wrapped.pop(); }
    while (grid.length > rows) { this.scrolledOff.push(grid.shift()!.join("").trimEnd()); wrapped.shift(); row--; }
    while (back && grid.length < rows && this.scrolledOff.length > 0) { const l = [...this.scrolledOff.pop()!.slice(0, cols)];
      grid.unshift([...l, ...Array<string>(cols - l.length).fill(" ")]); wrapped.unshift(false); row++; }
    while (grid.length < rows) { grid.push(this.#blank()); wrapped.push(false); }
    [this.#grid, this.#wrapped, this.#row, this.#col] = [grid, wrapped, Math.max(0, row), Math.min(col, cols - 1)];
    [this.#top, this.#bottom, this.#wrapNext] = [0, rows - 1, false];
    this.#saved = [this.#row, this.#col];
  }
}
