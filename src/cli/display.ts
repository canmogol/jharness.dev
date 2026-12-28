// What is on the screen: a block of rows, the prompt with what is typed, wherever the cursor is; and the status rows, which stay at the bottom, outside the
// region that scrolls. Only this file moves the cursor. What it is given is safe text with colors.
import { cutTo, rows as split, width, type Grouping, type Row } from "./width.ts";

/** What this needs of a terminal. */
export interface Screen {
  readonly columns: number;
  readonly rows: number;
  readonly grouping: Grouping;
  write(sequence: string): void;
}
export interface Cursor { readonly row: number; readonly column: number }

const up = (n: number): string => n > 0 ? `\x1b[${n}A` : "", down = (n: number): string => n > 0 ? `\x1b[${n}B` : "",
  right = (n: number): string => n > 0 ? `\x1b[${n}C` : "";
const CLEAR_LINE = "\x1b[K", DOWN = "\x1bD", SAVE = "\x1b7", RESTORE = "\x1b8", ELLIPSIS = "\x1b[7m…\x1b[0m";
const region = (last: number): string => `\x1b[1;${last + 1}r`, to = (row: number): string => `\x1b[${row + 1};1H`;

export class Display {
  /** The block as it was drawn, and where the cursor is in it. */
  #block: readonly Row[] = [];
  #at: Cursor = { row: 0, column: 0 };
  /** The status rows as they were given and as they are on the screen, and the last row that scrolls. */
  #status: readonly string[] = [];
  #drawn: string[] = [];
  #scrolls: number;
  /** How many rows right above the status rows were theirs and are still empty, as nothing was printed since. */
  #empty = 0;
  #columns: number;
  #rows: number;

  constructor(private readonly screen: Screen) {
    this.#columns = screen.columns;
    this.#rows = screen.rows;
    this.#scrolls = screen.rows - 1;
  }
  /** Whether status rows can be shown on a terminal of this size. */
  get #fits(): boolean { return this.#rows > 0 && this.#rows < 1000 && this.#columns > 0 && this.#columns < 1000; }
  get statusRows(): number { return this.#status.length; }
  /** The rows above the status rows, for the block. */
  get room(): number { return this.#rows - this.#status.length; }
  /** Whether the terminal has another size than the one that was drawn for. */
  get resized(): boolean { return this.screen.columns !== this.#columns || this.screen.rows !== this.#rows; }

  /**
   * Sets the region that scrolls again, for right before a line end: a terminal may have dropped it, as xterm.js does at each resize, and says nothing of it.
   * It may have taken the status rows away too, with the cursor now where they belong. Down and up again on the whole screen pushes the text up as far as is
   * needed then, and changes nothing where all is well.
   */
  #hold(): string {
    const n = this.#rows - 1 - this.#scrolls;
    return n <= 0 || !this.#fits || this.resized ? "" : SAVE + "\x1b[r" + RESTORE + DOWN.repeat(n) + up(n) + SAVE + region(this.#scrolls) + RESTORE;
  }
  /** Whether what was printed last goes on in the next text. */
  #open = false;
  /** Writes text with line ends where the cursor is. */
  print(text: string): void {
    // In the middle of a line the cursor may stand behind the last column, where moving it would lose a character; at the line's end that is no matter.
    const at = this.#open ? text.indexOf("\r\n") : 0;
    if (text !== "") this.#open = !text.endsWith("\n");
    this.screen.write(at < 0 ? text : text.slice(0, at) + this.#hold() + text.slice(at));
  }

  // ---- The block

  /** Moves the cursor from where the block has it. */
  #move(row: number, column: number): string {
    const { row: r, column: c } = this.#at;
    this.#at = { row, column };
    return row === r && column === c ? "" : up(r - row) + "\r" + down(row - r) + right(column);
  }
  /** Draws the block: only the rows that differ from what is there. */
  draw(next: readonly Row[], cursor: Cursor): void {
    const old = this.#block, columns = this.#columns > 0 ? this.#columns : Infinity;
    let there = Math.max(1, old.length), out = next.length > there ? this.#hold() : "";
    this.#open = false;
    for (const [i, r] of next.entries()) {
      const before = old[i], above = next[i - 1];
      if (before?.text === r.text && before.width === r.width && (before.wrapped || !r.wrapped)) continue;
      // The terminal wraps a line that goes on by itself, and so knows that it is one, when its text is copied or the window changes.
      const goesOn = above?.wrapped && above.width === columns && this.#at.row === i - 1 && this.#at.column === columns && r.text !== "";
      if (goesOn) this.#at = { row: i, column: 0 };
      else if (i < there) out += this.#move(i, 0);
      else { out += this.#move(there - 1, this.#at.row === there - 1 ? this.#at.column : 0) + "\r\n".repeat(i - there + 1); this.#at = { row: i, column: 0 }; }
      there = Math.max(there, i + 1);
      // At the right margin, erasing to the end would take the last character.
      out += r.text + (r.width < columns ? CLEAR_LINE : "");
      this.#at = { row: i, column: r.width };
    }
    for (let i = next.length; i < old.length; i++) out += this.#move(i, 0) + CLEAR_LINE;
    out += this.#move(cursor.row, cursor.column);
    this.#block = next;
    if (next.length > old.length) this.#empty = 0;
    if (out !== "") this.screen.write(out);
  }
  /** Takes the block away; the cursor is where it began. */
  clear(): void {
    let out = "";
    for (let i = 0; i < this.#block.length; i++) if (this.#block[i]!.width > 0) out += this.#move(i, 0) + CLEAR_LINE;
    out += this.#move(0, 0);
    this.#block = [];
    this.#empty = 0;
    if (out !== "") this.screen.write(out);
  }
  /** What is there stays as it is; the next block starts at the cursor. */
  leave(): void { this.#block = []; this.#at = { row: 0, column: 0 }; this.#empty = 0; }
  /** The rows are taken for something else's, but the next block starts where this one did, as the original's does. */
  forget(): void { this.#block = []; this.#at = { row: this.#at.row, column: 0 }; this.#empty = 0; }

  // ---- The status rows

  /** Shows these rows, bottom one last. The text above moves up when they need more room. */
  status(lines: readonly string[]): void {
    this.#status = [...lines];
    if (!this.#fits) return;
    const { grouping } = this.screen, columns = this.#columns, shown = lines.slice(-Math.max(1, this.#rows - 1)).map(l => width(l, grouping) > columns ?
      cutTo(l, columns - 1, grouping) + ELLIPSIS : l);
    const scrolls = this.#rows - 1 - shown.length, more = this.#scrolls - scrolls;
    if (more === 0 && shown.every((l, i) => l === this.#drawn[i])) return;
    let out = this.#hold();
    if (more > 0) {
      // Rows that they gave up a moment ago are taken back as they are, so that the prompt doesn't climb each time a row comes and goes.
      const moves = Math.max(0, more - this.#empty);
      this.#empty = Math.max(0, this.#empty - more);
      out += SAVE + to(this.#scrolls) + "\n".repeat(moves) + region(scrolls) + RESTORE + up(moves);
      this.#drawn = [...Array<string>(more).fill(""), ...this.#drawn];
    } else if (more < 0) {
      const empty = this.#drawn.splice(0, -more);
      out += SAVE + region(scrolls) + empty.map((_, i) => to(this.#scrolls + 1 + i) + CLEAR_LINE).join("") + RESTORE;
      this.#empty = this.#block.length > 0 ? this.#empty - more : 0;
    }
    this.#scrolls = scrolls;
    const changed = shown.flatMap((l, i) => l === this.#drawn[i] ? [] : [to(scrolls + 1 + i) + l + (width(l, grouping) < columns ? CLEAR_LINE : "")]);
    if (changed.length > 0) out += SAVE + changed.join("") + RESTORE;
    this.#drawn = shown;
    if (out !== "") this.screen.write(out);
  }
  /** Draws them again where something took them away. */
  redrawStatus(): void {
    this.#drawn = this.#drawn.map(() => "");
    this.status(this.#status);
  }
  /** The screen was cleared, rows and all. */
  cleared(): void {
    this.leave();
    this.redrawStatus();
  }
  /** Begins anew on a screen that others wrote on meanwhile. */
  restart(): void {
    this.leave();
    this.#rows = this.screen.rows;
    this.#columns = this.screen.columns;
    this.#scrolls = this.#rows - 1;
    this.#status = this.#drawn = [];
  }
  /** Gives the whole screen back to the user, the rows cleared. */
  close(): void {
    if (this.#status.length > 0 || this.#drawn.length > 0) this.status([]);
    if (this.#fits) this.screen.write(SAVE + region(this.#rows - 1) + RESTORE);
  }

  // ---- Another size

  /**
   * The window changed. The terminal wrapped again what is on it, and a taller one may have brought lines back from above, so what is drawn is found again from
   * the cursor, which stayed in its place in the text: the block is drawn anew from its own first row, and the status rows at the new bottom.
   */
  resize(reading: boolean): void {
    this.#empty = 0;
    const { rows, columns } = this.screen, oldRows = this.#rows, oldColumns = this.#columns, taller = rows > oldRows;
    if (this.#status.length === 0 && reading) {
      // Without status rows nothing of ours has to move: the terminal wrapped the block itself.
      this.#wrapAgain(columns);
      this.#rows = rows;
      this.#columns = columns;
      this.#scrolls = rows - 1;
      return;
    }
    // An old region may not fit the screen any more.
    let out = SAVE + "\x1b[r" + RESTORE;
    this.#wrapAgain(columns);
    // The whole block goes, also the rows that its line took when it was wrapped anew.
    if (reading) out += up(this.#at.row) + "\r\x1b[J"; else if (taller) out += "\x1b[J";
    this.#block = [];
    this.#at = { row: reading ? 0 : this.#at.row, column: 0 };
    this.#rows = rows;
    this.#columns = columns;
    const n = this.#status.length, before = this.#scrolls;
    if (this.#fits) {
      this.#scrolls = Math.max(0, rows - 1 - n);
      let first = this.#scrolls + 1;
      if (rows < oldRows) first = Math.min(first, Math.max(0, first - n));
      // A row that got too wide for the window takes several.
      if (columns < oldColumns) first = Math.max(0, first - (Math.ceil(oldColumns / columns) - 1) * n);
      // A terminal that got lower may have taken the status rows, and left the cursor in their place.
      out += DOWN.repeat(rows - 1 - this.#scrolls) + up(rows - 1 - this.#scrolls) + SAVE;
      if (n > 0) for (let r = first; r < rows; r++) out += to(r) + CLEAR_LINE;
      out += region(this.#scrolls) + RESTORE;
      this.#drawn = Array<string>(rows - 1 - this.#scrolls).fill("");
    } else { this.#drawn = []; this.#scrolls = Math.max(0, Math.min(before, rows - 1)); }
    this.screen.write(out);
    this.status(this.#status);
  }
  /** Where the cursor is in the block after the terminal wrapped it for another width. */
  #wrapAgain(columns: number): void {
    const wide = columns > 0 ? columns : Infinity;
    let row = 0, line = 0, column = this.#at.column;
    for (const [i, r] of this.#block.entries()) {
      if (i === this.#at.row) { column += line; break; }
      line += r.width;
      if (!r.wrapped) { row += Math.max(1, Math.ceil(line / wide)); line = 0; }
    }
    const over = column > 0 && column % wide === 0 ? column / wide - 1 : Math.floor(column / wide);
    this.#at = { row: row + over, column: column - over * wide };
    this.#block = split(this.#block.map((r, i) => r.text + (r.wrapped || i === this.#block.length - 1 ? "" : "\n")).join(""), wide, this.screen.grouping);
  }
}
