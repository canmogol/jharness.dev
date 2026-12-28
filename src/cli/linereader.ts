// Reads lines at a terminal: the prompt, and the answers to questions. The keys, what they do and how the line shows are JLine 4.7.1's, which the original
// stands on, without what JHarness has no use for (vi keys, macros, a mouse). There is one for the whole program, and one read at a time.
//
// Between two keys nothing of a read is under way: a key's widget runs and the line is drawn in one step, so others may print above the line, draw the status
// rows or end the read whenever they run.
import { Breath } from "../events/slices.ts";
import { Display, type Screen } from "./display.ts";
import { EditBuffer } from "./editbuffer.ts";
import type { History } from "./history.ts";
import { alt, ctrl, EOF, INTERRUPTED, KeyInput, KeyMap, readBinding, type Binding } from "./keys.ts";
import { Menu, menuRows } from "./menu.ts";
import { commonStart, escape, matching, split, type Candidate, type Words } from "./words.ts";
import { cutTo, dropColumns, rows as splitRows, wcwidth, width, withoutColors, type Row } from "./width.ts";

/** What a read needs of a terminal. */
export interface Terminal extends Screen {
  readonly input: KeyInput;
  /** Without cursor movement: the terminal edits the line itself, and only plain text is written. */
  readonly dumb: boolean;
  /** Whether a dumb one shows by itself what is typed. */
  readonly echoes: boolean;
  /** Takes the keys one by one, not echoed; the answer gives the terminal back as it was. */
  raw(): () => void;
  /** Whether what was written has gone out, waiting `ms` at most. */
  flushed(ms: number): Promise<boolean>;
  /** Grows with each write that a terminal which stopped reading never gets. */
  readonly drops: number;
}
/** How a read ended: with a line; by Ctrl-C or `interrupt`, with what was typed; or because no more can come. */
export type Read = { readonly line: string; /** It left the screen when it was sent (`eraseSent`). */ readonly erased: boolean } | {
  readonly interrupted: string } | { readonly end: true };
export type Widget = () => boolean | void | Promise<boolean | void>;

const PASTE_ON = "\x1b[?2004h", PASTE_OFF = "\x1b[?2004l", APP_KEYS = "\x1b[?1h\x1b=", NORMAL_KEYS = "\x1b[?1l\x1b>", BELL = "\x07";
const INVERSE = "\x1b[7m", UPRIGHT = "\x1b[27m", UNDERLINE = "\x1b[4m", FLAT = "\x1b[24m", RESET = "\x1b[0m";
/** What stands before each line of the text but the first; how far apart tab stops are. */
const SECOND = ". ", TAB = 4;
/** With fewer rows the line scrolls sideways in one of them. */
const FEW_ROWS = 3;
/** More choices than this are only listed when the user says so. */
const MANY = 100;
/** How long the cursor shows what a typed bracket closes, if no key comes. */
const BLINK_MS = 500;
/** How often a screen is drawn while more keys wait to be read. */
const DRAW_MS = 40;

class Interrupted extends Error {}
class Ended extends Error {}

const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
const PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
/** The arrows and the keys around them, as every terminal sends them. */
const ARROWS: readonly (readonly [string, ...string[]])[] = [
  ["up-line-or-search", "\x1b[A", "\x1bOA"], ["down-line-or-search", "\x1b[B", "\x1bOB"], ["forward-char", "\x1b[C", "\x1bOC"],
  ["backward-char", "\x1b[D", "\x1bOD"],
  ["beginning-of-line", "\x1b[H", "\x1bOH", "\x1b[1~", "\x1b[7~"], ["end-of-line", "\x1b[F", "\x1bOF", "\x1b[4~", "\x1b[8~"],
  ["delete-char", "\x1b[3~"], ["overwrite-mode", "\x1b[2~"], ["begin-paste", "\x1b[200~"]];
function emacs(): KeyMap {
  const m = new KeyMap(
    ["set-mark-command", ctrl("@"), alt(" ")], ["beginning-of-line", ctrl("A")], ["backward-char", ctrl("B")], ["interrupt", ctrl("C")], ["delete-char-or-list",
    ctrl("D")],
    ["end-of-line", ctrl("E")], ["forward-char", ctrl("F")], ["send-break", ctrl("G"), alt(ctrl("G")), "\x18\x07"], ["backward-delete-char", ctrl("H"), "\x7f"],
    ["complete-word", ctrl("I"), alt("\x1b")], ["accept-line", ctrl("J"), ctrl("M")], ["kill-line", ctrl("K"), "\x18\x7f"], ["clear-screen", ctrl("L")],
    ["down-line-or-history", ctrl("N")], ["accept-line-and-down-history", ctrl("O")], ["up-line-or-history", ctrl("P")], ["search-backward", ctrl("R")],
    ["search-forward", ctrl("S")], ["transpose-chars", ctrl("T")], ["kill-whole-line", ctrl("U")], ["quoted-insert", ctrl("V")],
    ["backward-kill-word", ctrl("W"), alt(ctrl("H")), alt("\x7f")], ["yank", ctrl("Y")], ["suspend", ctrl("Z")], ["undo", ctrl("_"), "\x18\x15"],
    ["redo", "\x18\x12"],
    ["self-insert", ...PRINTABLE], ["insert-close", ")", "]", "}"], ["match-bracket", "\x18\x02"], ["join", "\x18\n"], ["kill-buffer", "\x18\x0b"],
    ["overwrite-mode", "\x18\x0f"], ["exchange-point-and-mark", "\x18\x18"], ["self-insert-unmeta", alt("\r")], ["copy-prev-word", alt(ctrl("_"))],
    ["neg-argument", alt("-")], ["digit-argument", ...[..."0123456789"].map(d => alt(d))], ["beginning-of-history", alt("<")], ["end-of-history", alt(">")],
    ["list-choices", alt("="), alt("?")], ["accept-and-hold", alt("a")], ["backward-word", alt("b"), "\x1b[1;5D", "\x1b\x1b[D", "\x1b\x1bOD"],
    ["capitalize-word", alt("c")],
    ["kill-word", alt("d"), "\x1b[3;5~"], ["forward-word", alt("f"), "\x1b[1;5C", "\x1b\x1b[C", "\x1b\x1bOC"], ["down-case-word", alt("l")],
    ["history-search-forward", alt("n")],
    ["history-search-backward", alt("p")], ["transpose-words", alt("t")], ["up-case-word", alt("u")], ["yank-pop", alt("y")], ...ARROWS);
  for (const l of letters) m.bind("do-lowercase-version", ...["\x1b", "\x18"].map(p => p + l).filter(k => m.bound(k) === null && !m.goesOn(k)));
  return kitty(m);
}
/** The same keys as a terminal with the kitty keyboard protocol sends them. */
function kitty(m: KeyMap): KeyMap {
  for (const l of letters) for (const [plain, modifier] of [[ctrl(l), 5], [alt(l.toLowerCase()), 3], [alt(ctrl(l)), 7]] as const) {
    const w = m.bound(plain);
    if (w !== null) m.bind(w, `\x1b[${l.toLowerCase().charCodeAt(0)};${modifier}u`);
  }
  m.bind("backward-kill-word", "\x1b[127;5u");
  return m;
}
const menuKeys = (): KeyMap => new KeyMap(["menu-complete", "\t"], ["reverse-menu-complete", "\x1b[Z", "\x1b[9;2u"], ["accept-line", "\r", "\n", "\x1b[13;2u",
  "\x1b[13;5u"], ...ARROWS);
const dumbKeys = (): KeyMap => new KeyMap(["self-insert", ...Array.from({ length: 128 }, (_, i) => String.fromCharCode(i))], ["accept-line", "\r", "\n"],
  ["beep", ctrl("G")]);

export class LineReader {
  readonly buffer = new EditBuffer();
  readonly display: Display;
  readonly keys: KeyMap;
  readonly widgets = new Map<string, Widget>();
  /** What Tab offers for the word the cursor is in. */
  completer: (words: Words) => readonly Candidate[] | Promise<readonly Candidate[]> = () => [];
  /** Spec 123 (F-06): which sent lines leave the screen: a message that will wait in the queue, which shows again when it goes. */
  eraseSent: ((line: string) => boolean) | null = null;
  /** Ctrl-Z: gives the terminal to the shell, and ends when it is ours again. */
  suspend: () => Promise<void> = async () => {};
  /** Told before each key's widget that the user is there. */
  onKey: () => void = () => {};

  #reading = false;
  #prompt: () => string = () => "";
  /** A line under the text: a search, or the choices. */
  #post: (() => string) | null = null;
  #last = "";
  #digits = 0;
  #minus = false;
  #argument = false;
  /** The keys that were pushed back draw only once they did something. */
  #skipDraw = false;
  #sent = false;
  #dropped = false;
  #sideways = 0;
  #search: string | null = null;
  #menu: KeyMap = menuKeys();
  /** Set by a widget that ends the read and goes on from the history with the next one. */
  #nextFrom: number | null = null;
  /** The text before the search through the history began, and what it searches for. */
  #searched: { readonly text: string; readonly cursor: number; readonly word: string } | null = null;

  constructor(readonly terminal: Terminal, readonly history: History) {
    this.display = new Display(terminal);
    this.keys = terminal.dumb ? dumbKeys() : emacs();
    this.#builtin();
  }
  get reading(): boolean { return this.#reading; }
  /** The keys that led to the widget that runs. */
  get lastKeys(): string { return this.#last; }

  // ---- A read

  /**
   * @param prompt its last line is where the text goes; asked again when the window changes
   * @param initial text that is there already, for the user to edit
   * @param keep whether the line goes into the history
   * @param shown runs once the prompt is written, before the first key is read
   */
  async readLine(prompt: () => string, { initial = "", keep = true, shown }: { initial?: string; keep?: boolean; shown?: () => Promise<void> } = {}):
    Promise<Read> {
    if (this.#reading) throw new Error("a line is being read already");
    const { buffer: b, history: h, terminal: t } = this;
    this.#prompt = prompt;
    this.#sent = this.#dropped = this.#erase = false;
    this.#post = this.#search = null;
    this.#sideways = this.#digits = 0;
    this.#minus = this.#skipDraw = false;
    h.edited.clear();
    b.start(initial);
    if (this.#nextFrom !== null) { h.moveTo(Math.min(this.#nextFrom, h.last)); b.insert(h.current); }
    b.keep();
    const from = this.#nextFrom;
    this.#nextFrom = null;
    const giveBack = t.raw();
    this.#reading = true;
    this.display.leave();
    // Whatever the terminal did to them since they changed last.
    if (!t.dumb && this.display.statusRows > 0) this.display.redrawStatus();
    try {
      if (!t.dumb) t.write(APP_KEYS + PASTE_ON);
      this.#from = from;
      this.redisplay();
      await shown?.();
      while (!this.#sent && !this.#dropped) await this.#step();
      if (this.#dropped) return { interrupted: b.text };
      const line = b.text;
      if (keep) h.add(line);
      return { line, erased: this.#erase = this.eraseSent?.(line) ?? false };
    } catch (e) {
      if (e instanceof Interrupted) return { interrupted: b.text };
      if (e instanceof Ended) return { end: true };
      throw e;
    } finally {
      this.#finish();
      this.#reading = false;
      t.input.settle();
      giveBack();
    }
  }
  #from: number | null = null;
  #erase = false;
  /** Ends the read that waits now, as Ctrl-C does, but without its mark. */
  interrupt(): void { if (this.#reading) this.terminal.input.interrupt(); }

  async #step(): Promise<void> {
    const { buffer: b } = this, k = await this.#binding();
    if (b.text === "" && k.keys[0] === ctrl("D")) throw new Ended();
    this.#argument = false;
    b.count = (this.#digits || 1) * (this.#minus ? -1 : 1);
    const before = b.text, undoes = k.widget === "undo" || k.widget === "redo", done = await this.run(k.widget);
    if (done === false) this.beep();
    if (!undoes && b.text !== before && before.length <= 1000) b.keep();
    if (this.#sent || this.#dropped) return;
    if (!this.#argument) { this.#digits = 0; this.#minus = false; }
    // Of a run of keys that are there already, such as a paste into a terminal that doesn't mark it, not each is worth a drawing.
    const { terminal: t } = this, now = performance.now();
    if (t.dumb || t.input.ready && !this.#skipDraw && now - this.#drawn < DRAW_MS) return;
    this.#drawn = now;
    this.redisplay();
  }
  #drawn = 0;
  readonly #breath = new Breath();
  /** Runs a widget by its name. */
  async run(name: string): Promise<boolean | void> { const w = this.widgets.get(name); return w ? w() : false; }
  async #binding(local: KeyMap | null = null): Promise<Binding> {
    await this.#breath.take();
    const k = await readBinding(this.terminal.input, this.keys, local);
    if (k === INTERRUPTED) throw new Interrupted();
    if (typeof k === "number") throw new Ended();
    this.#last = k.keys;
    this.buffer.before(k.widget);
    // What was pasted shows as such until the next key.
    if (!this.#marked) this.buffer.region = null;
    this.onKey();
    return k;
  }
  #marked = false;
  /** The key that ended something else, such as a menu, does its own work next. */
  #pushBack(quietly = false): void {
    this.terminal.input.pushBack(this.#last);
    this.#skipDraw = quietly;
  }
  /** In raw mode a line feed alone doesn't go back to the first column; what isn't a terminal gets no carriage returns. */
  get #newLine(): string { return this.terminal.dumb ? "\n" : "\r\n"; }
  /** The end of a read on the screen. */
  #finish(): void {
    const { buffer: b, terminal: t, display: d } = this, line = b.text;
    this.#post = this.#search = null;
    this.#marked = false;
    b.region = null;
    b.to(line.length);
    this.#skipDraw = false;
    if (this.#erase) d.clear();
    else if (t.dumb && t.echoes) this.#dumbShown = "";
    else {
      this.#drawNow();
      this.#dumbShown = "";
      d.leave();
      // Spec 123 (F-05): a line that Ctrl-C dropped is marked, as in a shell, so that it doesn't look like a message that was sent.
      d.print((this.#dropped && line !== "" ? " ^C" : "") + this.#newLine);
    }
    if (!t.dumb) t.write(NORMAL_KEYS + PASTE_OFF);
    this.history.toEnd();
  }
  beep(): void { this.terminal.write(BELL); }

  // ---- What others show meanwhile

  /** Prints lines above the prompt while it is read, else where the cursor is. */
  printAbove(text: string): void {
    const { terminal: t } = this;
    if (this.#reading && !t.dumb) this.display.clear();
    if (this.#reading && t.dumb) { const n = width(this.#dumbShown.slice(this.#dumbShown.lastIndexOf("\n") + 1), null); t.write("\r" + " ".repeat(n) + "\r");
      this.#dumbShown = ""; }
    this.display.print((text.endsWith("\n") ? text : text + "\n").replaceAll("\n", this.#newLine));
    if (this.#reading) this.#drawNow();
  }
  /**
   * The window changed: what is drawn is drawn again for its size. Told so with the size that it had, it changed there and back: the terminal moved the text and
   * dropped what it knew of the status rows all the same.
   */
  resized(): void {
    if (!this.display.resized && this.display.statusRows === 0) return;
    this.display.resize(this.#reading);
    if (this.#reading && this.display.statusRows > 0) this.#drawNow();
  }
  /** After the terminal was the shell's for a while. */
  redrawAll(): void {
    this.display.leave();
    if (this.#reading) { if (!this.terminal.dumb) this.terminal.write(APP_KEYS + PASTE_ON); this.#drawNow(); }
  }

  // ---- Drawing

  redisplay(): void {
    if (this.#skipDraw) { this.#skipDraw = false; return; }
    this.#drawNow();
  }
  /** The text as it shows: control characters as ^X, what is marked inverted, what was searched for underlined. */
  #shown(s: string, from: number, search: number): string {
    const { region, cursor } = this.buffer, lo = region === null ? -1 : Math.min(region, cursor), hi = region === null ? -1 : Math.max(region, cursor),
      end = search + (this.#search?.length ?? 0);
    const visible = (t: string, inverse = false): string => t.replace(/[^\x20-\x7e\t\n]/gu, c => {
      const cp = c.codePointAt(0)!, sign = cp < 32 ? "^" + String.fromCharCode(cp + 64) : HIDDEN.test(c) ? named(cp) : null;
      return sign !== null ? (inverse ? UPRIGHT : INVERSE) + sign + (inverse ? INVERSE : UPRIGHT) : wcwidth(cp) < 0 ? "" : c;
    });
    if (region === null && search < 0) return visible(s);
    let out = "";
    const marks = [...new Set([lo, hi, search, end].map(m => Math.max(0, Math.min(m - from, s.length))))].sort((a, b) => a - b);
    for (const [i, m] of [0, ...marks].entries()) {
      const part = s.slice(m, marks[i] ?? s.length), at = from + m;
      if (part === "") continue;
      const inverse = region !== null && at >= lo && at < hi, under = search >= 0 && at >= search && at < end;
      out += (inverse ? INVERSE : "") + (under ? UNDERLINE : "") + visible(part, inverse) + (under ? FLAT : "") + (inverse ? UPRIGHT : "");
    }
    return out;
  }
  /** The lines of the last drawing that nothing was marked in, by their text. */
  #wrapped: { readonly columns: number; readonly grouping: Terminal["grouping"]; readonly prompt: string; readonly rows: ReadonlyMap<string,
    readonly Row[]> } = { columns: 0, grouping: null, prompt: "", rows: new Map() };
  #drawNow(): void {
    const { terminal: t, buffer: b, display: d } = this, g = t.grouping, columns = t.columns > 0 ? t.columns : Infinity;
    const prompt = this.#prompt(), found = this.#search ? b.text.indexOf(this.#search) : -1;
    if (t.dumb) { this.#drawDumb(prompt); return; }
    if (t.rows > 0 && t.rows < FEW_ROWS) { this.#drawSideways(prompt, columns); return; }
    // Only the rows that show are made: those around the cursor's line, up to a screenful on each side.
    const room = Math.max(1, d.room), lines = lineStarts(b.text), at = lines.findLastIndex(s => s <= b.cursor);
    const was = this.#wrapped, kept = was.columns === columns && was.grouping === g && was.prompt === prompt ? was.rows : null,
      rows = new Map<string, readonly Row[]>(), marked = b.region !== null || found >= 0;
    this.#wrapped = { columns, grouping: g, prompt, rows };
    // A line stays as it was wrapped until its text changes: a long one takes a while.
    const line = (i: number, upTo = Infinity): readonly Row[] => {
      const from = lines[i]!, to = Math.min((lines[i + 1] ?? b.text.length + 1) - 1, upTo), before = i === 0 ? prompt : SECOND,
        tail = before.slice(before.lastIndexOf("\n") + 1), text = b.text.slice(from, to), key = (i === 0 ? "0" : "1") + text;
      const made = marked ? undefined : rows.get(key) ?? kept?.get(key);
      const all = made ?? splitRows(before + tabbed(this.#shown(text, from, found), withoutColors(tail).length), columns, g);
      if (!marked) rows.set(key, all);
      return all;
    };
    const all: Row[] = [];
    let first = at;
    // The cursor's own row: what stands before it on its line, wrapped.
    const own = line(at), ahead = line(at, b.cursor), end = ahead.at(-1)!;
    let row = ahead.length - 1, column = end.width;
    if (column >= columns) { row++; column = 0; }
    all.push(...own);
    while (first > 0 && row < room) { const more = line(--first); all.unshift(...more); row += more.length; }
    let last = at;
    while (last < lines.length - 1 && all.length - row <= room) all.push(...line(++last));
    const post = this.#post?.() ?? null;
    if (post !== null) {
      while (last < lines.length - 1) all.push(...line(++last));
      all.push(...splitRows(post, columns, g));
    }
    // The cursor stands after a full row.
    if (row >= all.length) all.push({ text: "", width: 0, wrapped: false });
    const whole = first === 0 && last === lines.length - 1 && all.length <= room;
    if (whole) { d.draw(all, { row, column }); return; }
    // Too long for the screen: its end, or when the cursor isn't there, what follows the cursor's row.
    const more: Row = { text: ">....", width: 5, wrapped: false };
    if (all.length - row <= room - 1 && last === lines.length - 1) {
      const from = all.length - room + 1;
      d.draw([more, ...all.slice(from)], { row: row - from + 1, column });
    } else d.draw([...all.slice(row, row + room - 1), more], { row: 0, column });
  }
  /** One row that shows what is around the cursor. */
  #drawSideways(prompt: string, columns: number): void {
    const b = this.buffer, g = this.terminal.grouping, one = (s: string): string => s.replaceAll("\n", `${INVERSE}\\n${UPRIGHT}`);
    const before = one(prompt + tabbed(this.#shown(b.beforeCursor, 0, -1), 0)), full = one(prompt + tabbed(this.#shown(b.text, 0, -1), 0)),
      at = width(before, g), step = Math.floor(columns / 2) + 1;
    while (this.#sideways > 0 && at <= this.#sideways + 1) this.#sideways = Math.max(0, this.#sideways - step);
    while (at >= this.#sideways + columns - 1) this.#sideways += step;
    let shown = full;
    if (this.#sideways > 0) shown = "…" + dropColumns(full, this.#sideways + 1, g);
    if (width(shown, g) >= columns) shown = cutTo(shown, columns - 1, g) + "…";
    this.display.draw([{ text: shown + RESET, width: width(shown, g), wrapped: false }], { row: 0, column: at - this.#sideways });
  }
  /** A terminal that can't move its cursor echoes what is typed; only what is new is written: the prompt, and the choices that Tab lists. */
  #drawDumb(prompt: string): void {
    const post = this.#post?.() ?? null, now = prompt + this.buffer.text;
    if (now === this.#dumbShown && post === null) return;
    if (this.#dumbShown === "" || !now.startsWith(this.#dumbShown)) this.terminal.write((this.#dumbShown === "" ? "" : "\n") + now);
    else this.terminal.write(now.slice(this.#dumbShown.length));
    this.#dumbShown = now;
    if (post !== null) { this.terminal.write("\n" + withoutColors(post) + "\n" + now.slice(now.lastIndexOf("\n") + 1)); }
  }
  #dumbShown = "";

  // ---- The widgets

  #builtin(): void {
    const b = this.buffer, h = this.history, w = this.widgets, g = (): Terminal["grouping"] => this.terminal.grouping;
    const add = (name: string, f: Widget): void => { w.set(name, f); };
    add("ignored", () => {});
    add("beep", () => { this.beep(); });
    add("self-insert", () => b.type(this.#last));
    add("self-insert-unmeta", () => b.type(this.#last === "\x1b\r" ? "\n" : this.#last.slice(1)));
    add("insert-close", () => this.#insertClose());
    add("accept-line", () => { this.#accept(); });
    add("interrupt", () => { this.#dropped = true; });
    add("suspend", async () => { await this.suspend(); });
    add("send-break", () => {
      // The rows stay as they are, and an empty line starts under them.
      b.set("");
      this.display.forget();
      this.display.print("\r\n");
      return false;
    });
    add("clear-screen", () => { this.clearScreen(); });
    add("backward-char", () => b.backwardChar(g()));
    add("forward-char", () => b.forwardChar(g()));
    add("beginning-of-line", () => b.beginningOfLine());
    add("end-of-line", () => b.endOfLine());
    add("backward-word", () => b.backwardWord());
    add("forward-word", () => b.forwardWord());
    add("delete-char", () => b.deleteChar(g()));
    add("delete-char-or-list", () => b.cursor !== b.text.length || b.text === "" ? b.deleteChar(g()) : this.#complete(true));
    add("backward-delete-char", () => b.backwardDeleteChar(g()));
    add("kill-line", () => b.killLine());
    add("kill-whole-line", () => b.killWholeLine());
    add("kill-buffer", () => b.killAll());
    add("kill-word", () => b.killWord());
    add("backward-kill-word", () => b.backwardKillWord());
    add("copy-prev-word", () => b.copyPreviousWord());
    add("capitalize-word", () => b.changeCase("capital"));
    add("down-case-word", () => b.changeCase("down"));
    add("up-case-word", () => b.changeCase("up"));
    add("transpose-chars", () => b.transposeChars(g()));
    add("transpose-words", () => b.transposeWords());
    add("yank", () => b.yank());
    add("yank-pop", () => b.yankPop());
    add("undo", () => b.undo());
    add("redo", () => b.redo());
    add("match-bracket", () => b.matchBracket());
    add("join", () => b.join());
    add("overwrite-mode", () => { b.overTyping = !b.overTyping; });
    add("set-mark-command", () => { this.#marked = b.count > 0; return b.setMark(); });
    add("exchange-point-and-mark", () => { this.#marked = b.count > 0; return b.exchangeMark(); });
    add("do-lowercase-version", () => { this.terminal.input.pushBack(this.#last.toLowerCase()); });
    add("neg-argument", () => { this.#minus = !this.#minus; this.#argument = true; });
    add("digit-argument", () => {
      const n = this.#digits * 10 + Number(this.#last.at(-1));
      // So many would only hold the terminal.
      if (n > 9999) return false;
      this.#digits = n;
      this.#argument = true;
      return true;
    });
    add("quoted-insert", async () => {
      const k = await this.terminal.input.read();
      if (k === INTERRUPTED) throw new Interrupted();
      if (k === EOF) throw new Ended();
      b.type(String.fromCodePoint(k));
    });
    add("begin-paste", () => this.#paste());
    const move = (next: boolean): boolean => {
      if (b.text !== h.current) h.edited.set(h.index, b.text);
      if (!(next ? h.next() : h.previous())) return false;
      b.set(h.edited.get(h.index) ?? h.current);
      return true;
    }, times = (next: boolean): boolean => { for (let n = b.count; n > 0; n--) if (!move(next)) return false; return true; };
    add("up-line-or-history", () => b.up() || times(false));
    add("down-line-or-history", () => b.down() || times(true));
    add("history-search-backward", () => this.#searchHistory(false));
    add("history-search-forward", () => this.#searchHistory(true));
    add("up-line-or-search", () => b.up() || this.#searchHistory(false));
    add("down-line-or-search", () => b.down() || this.#searchHistory(true));
    add("beginning-of-history", () => h.toFirst() && (b.set(h.current), true));
    add("end-of-history", () => h.toLast() && (b.set(h.current), true));
    add("accept-and-hold", () => { this.#accept(); this.#nextFrom = b.text === "" ? null : Infinity; });
    add("accept-line-and-down-history", () => {
      this.#accept();
      const next = (this.#from ?? h.index) + 1;
      this.#nextFrom = h.size > next ? next : null;
    });
    add("search-backward", () => this.#incrementalSearch(true));
    add("search-forward", () => this.#incrementalSearch(false));
    add("complete-word", () => this.#complete(false));
    add("list-choices", () => this.#complete(true));
  }
  /** What is sent is what is on the screen: no `!!` stands for something else, and a backslash is one. */
  #accept(): void { this.#sent = true; }
  clearScreen(): void {
    this.terminal.write("\x1b[H\x1b[2J");
    this.display.cleared();
  }
  async #insertClose(): Promise<void> {
    const { buffer: b } = this;
    b.put(this.#last);
    const end = b.cursor;
    b.to(end - 1);
    b.matchBracket();
    this.redisplay();
    if (await this.terminal.input.peek(BLINK_MS) === INTERRUPTED) throw new Interrupted();
    b.to(end);
  }
  /** What the terminal says was pasted goes in as text, whatever keys it looks like. */
  async #paste(): Promise<void> {
    const { input } = this.terminal, { buffer: b } = this, { text, interrupted } = await input.pasted();
    await this.#breath.take();
    const from = b.cursor;
    // The next read ends.
    if (interrupted) input.interrupt();
    b.insert(text.replace(/\r\n?/g, "\n"));
    this.#marked = false;
    b.region = b.mark = from;
    await this.#breath.take();
  }

  // ---- The history

  /** Goes to the next entry that starts with the first word of what was typed. */
  #searchHistory(on: boolean): boolean {
    const { buffer: b, history: h } = this;
    if (this.#searched === null || b.text === "" || b.text !== h.current)
      this.#searched = { text: b.text, cursor: b.cursor, word: /^[^\t-\r\x1c-\x20\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]*/.exec(b.text)![0] };
    const { text, word } = this.#searched;
    if (!on) {
      const i = h.searchBack(word, h.index, true);
      if (i < 0) return false;
      h.moveTo(i);
      b.set(h.current);
      return true;
    }
    const from = h.index + 1, i = from <= h.last ? h.searchOn(word, from, true) : -1;
    if (i >= 0) { h.moveTo(i); b.set(h.current); return true; }
    h.toEnd();
    if (b.text === text) return false;
    b.set(text);
    this.#searched = null;
    return true;
  }
  /** Ctrl-R and Ctrl-S. */
  async #incrementalSearch(back: boolean): Promise<boolean> {
    const { buffer: b, history: h } = this;
    if (h.size === 0) return false;
    const text = b.text, cursor = b.cursor, stops = new KeyMap(["accept-line", "\x1b", "\n"]), visited: number[] = [];
    let index = -1, failing = false, term = "";
    const restore = (): void => { b.set(text); b.to(cursor); };
    /** Where the term is in a line, as far as `ok` takes it; upper case is meant as such, lower case means both. */
    const places = (line: string): number[] => {
      const all: number[] = [];
      for (let i = 0; i + term.length <= line.length; i++) if (same(line, i, term)) { all.push(i); i += term.length - 1; }
      return all;
    };
    const go = (to: number, at: number): void => { index = to; b.set(to >= 0 ? h.get(to)! : text); b.to(at); failing = false; };
    this.#post = () => `${failing ? "failing " : ""}${back ? "bck" : "fwd"}-i-search: ${this.#shownTerm(term)}_`;
    this.redisplay();
    try {
      for (;;) {
        const k = await this.#binding(stops);
        let next = false, find = true;
        if (k.widget === "send-break") { this.beep(); restore(); return true; }
        if (k.widget === "search-backward" || k.widget === "search-forward") { back = k.widget === "search-backward"; next = true; }
        else if (k.widget === "backward-delete-char") {
          if (failing) { failing = false; find = false; }
          else if (visited.length > 0) {
            index = visited.pop()!;
            find = false;
            const at = term === "" ? [] : places(index >= 0 ? h.get(index)! : text);
            if (at.length > 0) go(index, at[0]!);
          } else if (term !== "") term = term.slice(0, -1);
          else { restore(); index = -1; }
        } else if (k.widget === "self-insert") { term += k.keys; visited.length = 0; }
        else {
          if (index !== -1) h.moveTo(index);
          this.#pushBack();
          return true;
        }
        this.#search = term;
        if (find) {
          if (term === "") { restore(); failing = false; }
          else {
            const here = places(b.text).filter(p => back ? next ? p < b.cursor : p <= b.cursor : next ? p > b.cursor : p >= b.cursor);
            let at = back ? here.at(-1) : here[0], to = index;
            if (at === undefined) {
              if (back) for (to = index < 0 ? h.last : index - 1; h.get(to) !== undefined && (at = places(h.get(to)!)[0]) === undefined; to--);
              else {
                for (to = (index < 0 ? h.last : index) + 1; h.get(to) !== undefined && (at = places(h.get(to)!)[0]) === undefined; to++);
                if (at === undefined && index >= 0) { at = places(text)[0]; to = -1; }
              }
            }
            if (at === undefined) { failing = true; this.beep(); }
            else { if (next && index !== -1 && to !== index) visited.push(index); go(to, at); }
          }
        }
        this.redisplay();
      }
    } finally { this.#post = this.#search = null; }
  }
  #shownTerm(term: string): string { return this.#shown(term, 0, -1).replaceAll(INVERSE, "").replaceAll(UPRIGHT, ""); }

  // ---- Completion

  /** Tab, or with `list` only what there is to choose from. */
  async #complete(list: boolean): Promise<boolean> {
    const { buffer: b } = this;
    const typed = b.text, cursor = b.cursor, w = split(typed, cursor), all = await this.completer(w);
    // Asked of the disk, it may have taken a while; what was typed meanwhile waits, but the read may be over.
    if (b.text !== typed || b.cursor !== cursor) return true;
    const some = matching(all, w.word);
    if (some.length === 0) return false;
    if (list) { this.#list(some, w.word); return true; }
    const put = (c: Candidate): string => c.typed ?? escape(c.value, c.complete, w.quote);
    b.to(cursor + w.rawLength - w.rawCursor);
    if (some.length === 1 && some[0]!.value !== "") {
      b.backspace(w.rawLength);
      b.insert(put(some[0]!));
      if (some[0]!.complete) { if (b.next === " ") b.to(b.cursor + 1); else b.insert(" "); }
      return true;
    }
    const common = commonStart(some);
    let current = w.word;
    if (common.startsWith(current) && common !== current) {
      b.backspace(w.rawLength);
      b.insert(some.every(c => c.typed !== undefined) ? common : escape(common, false, w.quote));
      this.redisplay();
      current = common;
    }
    if (!await this.#ask(some)) return true;
    // The list narrows as the word goes on; Tab goes into it.
    for (let more = ""; ;) {
      const word = current + more, fits = more === "" ? some : matching(some, word);
      this.#list(fits, word);
      this.redisplay();
      const k = await this.#binding();
      if (k.widget === "backward-delete-char") {
        if (more === "") { this.#pushBack(); this.#post = null; return true; }
        more = more.slice(0, -1);
        b.backspace(1);
      } else if (k.widget === "self-insert") {
        more += k.keys;
        b.put(k.keys);
        if (fits.length === 0) { this.#post = null; return true; }
      } else if (k.keys === "\t") {
        if (fits.length === 1 || more !== "") { this.#post = null; this.#pushBack(); }
        else { b.backspace(escape(word, false, w.quote).length); await this.#choose(fits, word, c => escape(c.value, true, w.quote)); }
        return true;
      } else { this.#pushBack(); this.#post = null; return true; }
    }
  }
  #list(some: readonly Candidate[], word: string): void {
    this.#post = () => {
      const { columns, rows, grouping } = this.terminal, all = menuRows(some, null, word, columns > 0 ? columns : 80, grouping),
        room = rows - this.#rowsOfText();
      if (all.lines.length < room) return all.lines.join("\n");
      // More than fits goes to the screen as text, and the prompt comes again under it.
      this.#post = null;
      const at = this.buffer.cursor;
      this.buffer.to(this.buffer.text.length);
      this.#drawNow();
      this.buffer.to(at);
      this.display.leave();
      this.display.print("\r\n" + all.lines.join("\r\n") + "\r\n");
      return "";
    };
  }
  #rowsOfText(): number {
    const { columns, grouping } = this.terminal, wide = columns > 0 ? columns : Infinity;
    return splitRows(this.#prompt() + this.buffer.text.split("\n").join("\n" + SECOND), wide, grouping).length;
  }
  /** Whether to show this many choices: the user says so when they are many. */
  async #ask(some: readonly Candidate[]): Promise<boolean> {
    const { columns, rows, grouping, input } = this.terminal, lines = menuRows(some, null, "", columns > 0 ? columns : 80, grouping).lines.length;
    if (rows === 0) return false;
    if (some.length <= MANY && lines < rows - this.#rowsOfText()) return true;
    this.#post = () => `jharness: do you wish to see all ${some.length} possibilities (${lines} lines)?`;
    this.redisplay();
    const k = await input.read();
    this.#post = null;
    if (k === INTERRUPTED) throw new Interrupted();
    return k === 121 || k === 89 || k === 9;
  }
  /** The menu: Tab, Shift+Tab and the arrows go through the choices, the one chosen in the line; any other key takes it. */
  async #choose(some: readonly Candidate[], word: string, put: (c: Candidate) => string): Promise<void> {
    const { buffer: b } = this, m = new Menu(some, word);
    let typed = "";
    const show = (): void => {
      b.backspace(typed.length);
      b.insert(typed = put(m.chosen));
      const { columns, grouping } = this.terminal;
      this.#post = () => m.lines(columns > 0 ? columns : 80, this.display.room - this.#rowsOfText(), grouping).join("\n");
      // Where the arrows go depends on how the choices lie.
      this.#post();
    };
    show();
    this.redisplay();
    for (;;) {
      const k = await this.#binding(this.#menu);
      switch (k.widget) {
        case "menu-complete": m.next(1); break;
        case "reverse-menu-complete": m.next(-1); break;
        case "up-line-or-history": case "up-line-or-search": m.up(); break;
        case "down-line-or-history": case "down-line-or-search": m.down(); break;
        case "forward-char": m.right(); break;
        case "backward-char": m.left(); break;
        case "clear-screen": this.clearScreen(); break;
        default:
          if (m.chosen.complete && !k.keys.startsWith(" ")) b.insert(" ");
          if (k.widget !== "accept-line") this.#pushBack(true);
          this.#post = null;
          return;
      }
      show();
      this.redisplay();
    }
  }
}

/**
 * What would not show, or would show the line in another order than it is sent: DEL and the C1 controls, bidi controls, spaces without a width, and tags.
 * Joiners and variation selectors stay, as they belong to letters and emoji.
 */
const HIDDEN = /[\x7f-\x9f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;
const named = (cp: number): string => cp < 0xa0 ? "\\x" + cp.toString(16) : cp > 0xffff ? `\\u{${cp.toString(16)}}` : "\\u" + cp.toString(16).padStart(4, "0");
function lineStarts(text: string): number[] {
  const at = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) at.push(i + 1);
  return at;
}
/** Tabs as spaces up to the next stop, counted in characters from the start of the line. */
function tabbed(line: string, before: number): string {
  if (!line.includes("\t")) return line;
  let out = "", at = before;
  for (const part of line.split(/(\t)/)) {
    if (part === "\t") { const n = TAB - at % TAB; out += " ".repeat(n); at += n; }
    else { out += part; at += withoutColors(part).length; }
  }
  return out;
}
/** Whether `term` is at `i`: its lower case letters stand for both cases. */
function same(line: string, i: number, term: string): boolean {
  for (let j = 0; j < term.length; j++) {
    const c = line[i + j]!, t = term[j]!;
    if (c !== t && !(t !== t.toUpperCase() && c === t.toUpperCase())) return false;
  }
  return true;
}
