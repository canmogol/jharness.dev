// The colors of what the terminal shows (specs 009, 068, 121, 127): the Markdown of a streamed reply, step lines, errors and diffs. Everything here makes what
// it is given safe to print first, so that what it returns can go to the terminal as it is; without colors that is all it does.
import { DEFAULT, type Role, type Theme } from "../config/theme.ts";
import { isBlank, strip } from "../events/paths.ts";
import { broken, kinds } from "../host/diffs.ts";
import * as Highlighter from "./highlighter.ts";
import { text as safe } from "./terminalsafe.ts";
import { RESET } from "./width.ts";

const BOLD = "\x1b[1m", DIM = "\x1b[2m", ITALIC = "\x1b[3m";
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,}).*$/, HEADING = /^#{1,6}[ \t].*$/, BULLET = /^([ \t]*)([-*+]|[0-9]+[.)])([ \t].*)$/,
  INLINE = /`([^`]+)`|\*\*([^*]+)\*\*/g;
/** The labels of the blocks that the agent runs. */
const RUN = ["js", "javascript"];
/** At most so many code blocks, and so many characters in all, are kept for /copy; the oldest go first. */
export const KEPT_BLOCKS = 200, KEPT_CHARS = 1_000_000;

/** A code block of a reply: its number in the session, its language and its text as the model wrote it. */
export interface Block { readonly number: number; readonly lang: string; readonly text: string }

/** The fence that a line of Markdown opens, or null. */
const opens = (line: string): string | null => FENCE.exec(line)?.[1] ?? null;
const closes = (line: string, fence: string): boolean => { const t = strip(line); return t.length >= fence.length && t === fence[0]!.repeat(t.length); };

/** A reply that streams while nobody watches: what somebody who comes now must see of it to read on, its open code block from the start and its last line. */
export class Unseen {
  #fence: string | null = null;
  #block = "";
  #opening = "";
  #line = "";
  add(delta: string): void {
    this.#line += delta;
    if (!delta.includes("\n")) return;
    const lines = this.#line.split("\n");
    this.#line = lines.pop()!;
    for (const l of lines) {
      const text = safe(l);
      if (this.#fence === null) { this.#fence = opens(text); this.#block = ""; this.#opening = l + "\n"; }
      else if (closes(text, this.#fence)) this.#fence = null;
      if (this.#fence === null) this.#block = "";
      // Past what a block keeps its first lines go, as nobody reads back that far.
      else this.#block = this.#block.length > KEPT_CHARS ? this.#opening : this.#block + l + "\n";
    }
  }
  get text(): string { return this.#block + this.#line; }
}

// ---- Colors

/** Spec 121: whether the terminal says that it takes 24-bit colors; else a theme's become the nearest of xterm's 256. */
export const truecolor = (colorterm: string | undefined): boolean => /^(truecolor|24bit)$/i.test(colorterm ?? "");
export const foreground = (rgb: number, full: boolean): string =>
  full ? `\x1b[38;2;${rgb >> 16 & 255};${rgb >> 8 & 255};${rgb & 255}m` : `\x1b[38;5;${nearest256(rgb)}m`;
const LEVELS = [0, 95, 135, 175, 215, 255];
/** The nearest of xterm's colors 16 to 255, the cube and the grays; a terminal changes the first sixteen with its own theme. */
export function nearest256(rgb: number): number {
  const c = [rgb >> 16 & 255, rgb >> 8 & 255, rgb & 255],
    at = c.map(v => LEVELS.reduce((best, l, i) => Math.abs(l - v) < Math.abs(LEVELS[best]! - v) ? i : best, 0));
  const gray = Math.max(0, Math.min(23, Math.round((Math.trunc((c[0]! + c[1]! + c[2]!) / 3) - 8) / 10))), g = 8 + 10 * gray;
  // The eye tells green apart best, then red, then blue.
  const far = (d: readonly number[]): number => [3, 4, 2].reduce((sum, weight, i) => sum + weight * (c[i]! - d[i]!) ** 2, 0);
  return far([g, g, g]) < far(at.map(i => LEVELS[i]!)) ? 232 + gray : 16 + 36 * at[0]! + 6 * at[1]! + at[2]!;
}
type Codes = Readonly<Record<"text" | "dim" | "step" | "heading" | "code" | "added" | "removed" | "error" | "warning" |
  "keyword" | "string" | "number" | "comment" | "function", string>>;
/** The default theme uses the terminal's own sixteen colors, and none for the text of a reply. */
export const PLAIN_CODES: Codes = { text: "", dim: DIM, step: "\x1b[36m", heading: BOLD + "\x1b[34m", code: "\x1b[33m", added: "\x1b[32m", removed: "\x1b[31m",
  error: "\x1b[31m",
  warning: "\x1b[33m", keyword: "\x1b[35m", string: "\x1b[32m", number: "\x1b[36m", comment: DIM, function: "\x1b[34m" };
function codesOf(t: Theme, full: boolean): Codes {
  if (!t.palette) return PLAIN_CODES;
  const all = Object.fromEntries(Object.keys(PLAIN_CODES).map(role => [role, foreground(t.color(role as Role), full)])) as Codes;
  return { ...all, heading: BOLD + all.heading };
}

export class Styler {
  #theme: Theme = DEFAULT;
  #codes = PLAIN_CODES;
  /** Spec 113: with /events none, replies don't show the code that the agent runs. */
  hideRunCode = false;
  /** The terminal's width, for the lines that stand for a block's fences. */
  width: () => number = () => 80;
  #fence: string | null = null;
  #hiding = false;
  #lastBlank = false;
  #block: string[] | null = null;
  #blockLang = "";
  #blockChars = 0;
  #numbers = 0;
  readonly #kept: Block[] = [];
  #keptChars = 0;
  /** Spec 264: what waits, as it is shown: empty code blocks in a row, how many, and a block that is empty so far. */
  #run: string[] = [];
  #empty = 0;
  #open: string[] = [];
  /** The open block's language when it is highlighted, the scanner's state, and how far it is. */
  #lang: string | null = null;
  #mode = Highlighter.NORMAL;
  #at = 0;
  /** @param numbered false for text other than the session's own replies, whose blocks /copy doesn't know (spec 072) */
  constructor(readonly color: boolean, readonly truecolor = false, private readonly numbered = true) {}
  /** Another one with the same colors, for a text that streams beside this one's. */
  beside(): Styler {
    const s = new Styler(this.color, this.truecolor, false);
    s.theme = this.#theme;
    s.width = this.width;
    return s;
  }
  get theme(): Theme { return this.#theme; }
  set theme(t: Theme) { this.#theme = t; this.#codes = codesOf(t, this.truecolor); }
  /** The codes now, or null without colors. */
  get codes(): Codes | null { return this.color ? this.#codes : null; }
  /** The kept code blocks, oldest first. */
  get blocks(): readonly Block[] { return this.#kept; }

  // ---- A reply, line by line

  /** Forgets an open fence: a new reply starts. */
  reset(): void {
    this.#fence = null;
    this.#hiding = this.#lastBlank = false;
    this.held();
    this.#endBlock();
  }
  /**
   * One line of a streamed reply, with those that waited for it, or null when there is none to show: a line of a code block that is empty so far waits, as
   * empty blocks in a row become one line (spec 264); code that the agent runs may be hidden, which /copy still knows, and so is a blank line after another
   * then (spec 113).
   */
  replyLine(raw: string): string | null {
    const inside = this.#fence !== null, shown = this.#replyLine(raw);
    if (shown === null) return null;
    if (!inside && this.#fence !== null) this.#open = [shown];
    else if (inside && this.#fence === null && this.#open.length > 0) {
      this.#run.push(...this.#open.splice(0), shown);
      this.#emptyClosed();
    } else if (isBlank(raw) && (inside ? this.#open.length > 0 : this.#empty > 0)) (inside ? this.#open : this.#run).push(shown);
    else return [...this.held(), shown].join("\n");
    return null;
  }
  /** The lines that wait, which nothing follows now. */
  held(): string[] {
    const run = this.#run.splice(0), empty = this.#empty;
    this.#empty = 0;
    return [...empty > 1 ? [this.dim(`── ${empty} empty code blocks`), ...run.at(-1) === "" ? [""] : []] : run, ...this.#open.splice(0)];
  }
  /** Empty blocks in a row have no number and aren't kept for /copy, where they would push out real ones. */
  #emptyClosed(): void {
    for (let gone = ++this.#empty === 1 ? 0 : this.#empty === 2 ? 2 : 1; gone > 0; gone--) {
      this.#keptChars -= this.#kept.pop()?.text.length ?? 0;
      this.#numbers--;
    }
  }
  #replyLine(raw: string): string | null {
    const opens = this.#fence === null && FENCE.test(safe(raw)), shown = this.line(raw);
    if (opens && this.hideRunCode && RUN.includes(this.#blockLang.toLowerCase())) this.#hiding = true;
    if (this.#hiding) {
      if (this.#fence === null) this.#hiding = false;
      return null;
    }
    const blank = isBlank(raw);
    if (this.hideRunCode && blank && this.#lastBlank) return null;
    this.#lastBlank = blank;
    return shown;
  }
  /** One line of Markdown, without its line end. */
  line(raw: string): string {
    const line = safe(raw), c = this.#codes, fence = this.#fence;
    if (fence === null) {
      const f = opens(line);
      if (f !== null) {
        this.#fence = f;
        this.#startBlock(/^[^ \t\n\x0b\f\r]*/.exec(strip(strip(line).slice(f.length)))![0].slice(0, 30));
        return this.color ? c.dim + this.#openLine() + RESET : line;
      }
    } else {
      if (closes(line, fence)) {
        this.#fence = null;
        this.#endBlock();
        return this.color ? c.dim + "─".repeat(Math.max(3, this.width() - 1)) + RESET : line;
      }
      // One that is too long isn't kept, so it isn't gathered either.
      if ((this.#blockChars += raw.length + 1) <= KEPT_CHARS) this.#block?.push(raw);
      return !this.color ? line : this.#highlighted(line, c) ?? c.code + line + RESET;
    }
    if (!this.color) return line;
    if (HEADING.test(line)) return c.heading + line + RESET;
    const close = c.text === "" ? "" : RESET, b = BULLET.exec(line);
    if (b) return b[1]! + c.step + b[2]! + RESET + c.text + inline(b[3]!, c) + close;
    return line === "" ? "" : c.text + inline(line, c) + close;
  }
  /** What stands for an opening fence: ── code 3 · java ───…, one column short of the width. */
  #openLine(): string {
    const lang = this.#blockLang, head = this.numbered ? `── code ${this.#numbers}${lang === "" ? "" : " · " + lang} ` : `── ${lang === "" ? "" : lang + " "}`;
    return head + "─".repeat(Math.max(3, this.width() - 1 - head.length));
  }
  #startBlock(lang: string): void {
    this.#numbers++;
    this.#blockLang = lang;
    this.#lang = Highlighter.lang(lang);
    this.#mode = Highlighter.NORMAL;
    this.#at = this.#blockChars = 0;
    this.#block = [];
  }
  #endBlock(): void {
    const lines = this.#block;
    this.#block = null;
    if (lines === null || this.#blockChars > KEPT_CHARS) return;
    this.#kept.push({ number: this.#numbers, lang: this.#blockLang, text: lines.map(l => l + "\n").join("") });
    this.#keptChars += this.#blockChars;
    while (this.#kept.length > KEPT_BLOCKS || this.#keptChars > KEPT_CHARS) this.#keptChars -= this.#kept.shift()!.text.length;
  }
  /** Spec 127: a line of code with its tokens in the theme's syntax colors; null for a language it doesn't know, or past what is highlighted. */
  #highlighted(line: string, c: Codes): string | null {
    if (this.#lang === null) return null;
    const end = this.#at + line.length;
    if (end > Highlighter.MAX_CHARS) { this.#lang = null; return null; }
    const tokens: Highlighter.Token[] = [];
    this.#mode = Highlighter.line(line, this.#lang, this.#mode, 0, tokens);
    this.#at = end + 1;
    if (line === "") return line;
    let out = c.text, at = 0;
    for (const t of tokens) {
      out += line.slice(at, t.start) + (t.type === "hunk" ? c.step : c[t.type]) + line.slice(t.start, t.end) + RESET + c.text;
      at = t.end;
    }
    return out + line.slice(at) + RESET;
  }

  // ---- Other text

  /**
   * Each line by itself (spec 067): text above the prompt is cut at line ends, and a color left open across one would color the prompt and what the user
   * types.
   */
  #paint(code: string, s: string): string {
    const t = safe(s);
    return this.color ? t.replace(/[^\n]+/g, l => code + l + RESET) : t;
  }
  step(s: string): string { return this.#paint(this.#codes.step, s); }
  error(s: string): string { return this.#paint(this.#codes.error, s); }
  heading(s: string): string { return this.#paint(this.#codes.heading, s); }
  dim(s: string): string { return this.#paint(this.#codes.dim, s); }
  warn(s: string): string { return this.#paint(this.#codes.warning, s); }
  code(s: string): string { return this.#paint(this.#codes.code, s); }
  /** Bold: what must be seen in the status rows. */
  bold(role: "error" | "step" | "warning", s: string): string { return this.#paint(BOLD + this.#codes[role], s); }
  /** In the color of a reply's text. */
  body(s: string): string { return this.#codes.text === "" ? safe(s) : this.#paint(this.#codes.text, s); }
  thinking(s: string): string { return this.#paint(this.#codes.dim + ITALIC, s); }
  plain(s: string): string { return safe(s); }
  /** Spec 121: the color of a table's first column, or null without colors. */
  get tableColor(): string | null { return this.codes?.code ?? null; }
  /**
   * A unified diff: additions green, removals red, hunk headers cyan. With `columns`, as a question shows it, long lines are broken here, and each next row of
   * one begins with a mark that no line has.
   */
  diff(diff: string, columns: number | null = null): string {
    const lines = safe(diff).split("\n"), c = this.#codes, colors = { file: BOLD, hunk: c.step, added: c.added, removed: c.removed, "": null }, all = kinds(lines);
    return lines.flatMap((l, i) => {
      const code = this.color && l !== "" ? colors[all[i]!] : null;
      return (columns === null ? [l] : broken(l, columns)).map(r => code === null ? r : code + r + RESET);
    }).join("\n");
  }
  /** A file's text in a question: a column of its own says where a line begins, with a space, and where one goes on. */
  file(text: string, columns: number): string { return safe(text).split("\n").flatMap(l => broken(" " + l, columns)).join("\n"); }
}
/** Inline code and bold text; after each the color of the reply's text again. */
const inline = (s: string, c: Codes): string => s.replace(INLINE, (_, code: string | undefined,
  bold: string) => (code !== undefined ? c.code + code : BOLD + bold) + RESET + c.text);
