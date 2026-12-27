// The tokens of an HTML page, as jsoup 1.24.1 reads them, which is nearly the HTML standard. Only what can show in a page's text
// is kept: a comment is only its place, and a script's text only where it ends.
import { atOnce, CHUNK } from "../events/slices.ts";
import entities from "../../assets/entities.json" with { type: "json" };

export type Attributes = Map<string, string | null>;
/** Characters before the next tag. `raw` text, from CDATA, keeps its white space. */
export interface Chars { readonly type: "chars"; data: string; readonly raw?: boolean }
export interface Tag { readonly type: "start" | "end"; name: string; readonly attrs: Attributes; readonly selfClosing: boolean }
export type Token = Chars | Tag | { readonly type: "comment" } | { readonly type: "doctype"; readonly quirks: boolean } | { readonly type: "eof" };
/** What the text after a start tag is: with character references (title), without (style), a script, or text to the end of the page. */
export type TextMode = "data" | "rcdata" | "rawtext" | "script" | "plaintext";

export const lower = (s: string): string => /[A-Z]/.test(s) ? s.replace(/[A-Z]+/g, x => x.toLowerCase()) : s;
/** HTML's white space, which is less than Java's. */
export const isBlank = (s: string): boolean => /^[\t\n\f\r ]*$/.test(s);
const MAX_ATTRIBUTES = 512;
/** How many attributes, references or other small things are read in one go. */
const AT_ONCE = 2000;

/** Where a NUL isn't left out, another character stands for it. */
const shown = (s: string): string => s.replaceAll("\0", "\ufffd");

let named: { base: ReadonlySet<string>; all: ReadonlyMap<string, string> } | undefined;
function names(): NonNullable<typeof named> {
  if (named) return named;
  const words = entities.all.split(" "), all = new Map<string, string>();
  for (let i = 0; i < words.length; i += 2) all.set(words[i]!, words[i + 1]!.split("+").map(x => String.fromCodePoint(parseInt(x, 16))).join(""));
  return named = { base: new Set(entities.base.split(" ")), all };
}
/** What the references &#128; to &#159; mean, as browsers read them. */
const WINDOWS_1252 = [
  8364, 129, 8218, 402, 8222, 8230, 8224, 8225, 710, 8240, 352, 8249, 338, 141, 381, 143, 144, 8216, 8217, 8220, 8221, 8226, 8211, 8212, 732, 8482, 353, 8250,
    339, 157, 382, 376,
];
const at = (pattern: RegExp, s: string, from: number): RegExpExecArray | null => { pattern.lastIndex = from; return pattern.exec(s); };
/** The character reference after the & before `from`: its text and where it ends, or null when it is none. */
function reference(s: string, from: number, inAttribute: boolean): { text: string; end: number } | null {
  const number = at(/#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/y, s, from);
  if (number) {
    const n = number[1] !== undefined ? parseInt(number[1], 16) : Number(number[2]), code = n === 0 || n > 0x10ffff ? 0xfffd : n >= 128 && n < 160
      ? WINDOWS_1252[n - 128]! : n;
    return { text: String.fromCodePoint(code), end: from + number[0].length };
  }
  let name = at(/[A-Za-z]*[0-9]*/y, s, from)![0], end = from + name.length;
  if (name === "") return null;
  const { base, all } = names();
  if (!base.has(name) && !(s[end] === ";" && all.has(name))) {
    if (inAttribute) return null;
    // The longest of the old names, which need no semicolon, that it starts with; none is longer than six letters.
    let n = Math.min(name.length, 6);
    while (n > 0 && !base.has(name.slice(0, n))) n--;
    if (n === 0) return null;
    name = name.slice(0, n);
    end = from + n;
  }
  if (inAttribute && /[A-Za-z0-9=]/.test(s[end] ?? "")) return null;
  return { text: all.get(name)!, end: s[end] === ";" ? end + 1 : end };
}
/** A text with its character references read. */
const unescaped = (s: string, inAttribute = false): string => s.includes("&") ? atOnce(unescaping(s, inAttribute)) : s;
function* unescaping(s: string, inAttribute: boolean): Generator<void, string> {
  const parts: string[] = [];
  let done = 0, n = 0;
  for (let amp = s.indexOf("&"); amp >= 0; amp = s.indexOf("&", Math.max(amp + 1, done))) {
    if (++n % AT_ONCE === 0) yield;
    const r = reference(s, amp + 1, inAttribute);
    if (!r) continue;
    parts.push(s.slice(done, amp), r.text);
    done = r.end;
  }
  return parts.join("") + s.slice(done);
}

interface Tagging { readonly type: Tag["type"]; readonly name: string; readonly attrs: Attributes; readonly at: number;
  /** A long value that is still being read, and whose it is. */
  readonly value?: { readonly key: string; readonly text: Generator<void, string> } }
export class Tokens {
  readonly #s: string;
  #at = 0;
  #mode: TextMode = "data";
  /** The last start tag, whose end tag ends a text that isn't markup. */
  #last = "";
  /** Characters read and not given yet, those before the last pause apart, and what is to be given after them. */
  #before = "";
  #chars = "";
  #next: Token | null = null;
  /** A tag whose attributes go on, and where a text that isn't markup ends: a long one is read in pieces. */
  #tagging: Tagging | null = null;
  #textEnd = -1;
  /** Whether the last read stopped in the middle of something long, and whether that was white space of its own token. */
  #paused = false;
  #inWhite = false;
  /** Whether a [CDATA[ section is one here: only inside SVG and MathML. */
  readonly #cdata: () => boolean;
  constructor(s: string, cdata: () => boolean) { this.#s = s; this.#cdata = cdata; }

  /** Says what follows the start tag that was just read. */
  mode(m: TextMode): void { this.#mode = m; }
  /** Leaves out a line's end at the start of a pre or textarea. */
  skipLineEnd(): void {
    const r = this.#s[this.#at] === "&" ? reference(this.#s, this.#at + 1, false) : null;
    if (r?.text === "\n") this.#at = r.end;
    else this.#at += at(/(?:\r\n?|\n)?/y, this.#s, this.#at)![0].length;
  }

  /**
   * The next token, or null when it takes longer: then ask again after a pause. With `whiteFirst`, white space at the start of
   * text is a token of its own.
   */
  read(whiteFirst: boolean): Token | null {
    let white = this.#inWhite || whiteFirst && this.#mode === "data" && this.#next === null && !this.#paused;
    this.#paused = false;
    for (let n = 0; this.#next === null; n++) {
      if (n === AT_ONCE) {
        // Put together now, as a text of a million parts would take long to put together at its end.
        this.#before += /^/.test(this.#chars) ? this.#chars : "";
        this.#chars = "";
        this.#paused = true;
        return null;
      }
      if (white) {
        this.#inWhite = !this.#white();
        if (this.#inWhite) { this.#paused = true; return null; }
        white = false;
        if (this.#any() && this.#s[this.#at] !== "\0") return this.#text();
      }
      this.#step();
      if (this.#paused) return null;
    }
    if (this.#any()) return this.#text();
    const t = this.#next;
    this.#next = null;
    return t;
  }
  #any(): boolean { return this.#chars !== "" || this.#before !== ""; }
  #text(): Chars {
    const data = this.#before + this.#chars;
    this.#before = this.#chars = "";
    return { type: "chars", data };
  }
  /** White space, written out or as references; false when there may be more. */
  #white(): boolean {
    for (let n = 0; n < AT_ONCE; n++) {
      const run = at(/[\t\n\f\r ]*/y, this.#s, this.#at)![0], after = this.#at += run.length, r = this.#s[after] === "&" ? reference(this.#s, after + 1, false)
        : null;
      this.#chars += run;
      if (!r || !isBlank(r.text)) return true;
      this.#chars += r.text;
      this.#at = r.end;
    }
    return false;
  }

  #step(): void {
    const s = this.#s;
    if (this.#tagging) return this.#attributes(this.#tagging);
    if (this.#mode !== "data") return this.#notMarkup();
    // A page ends at a U+FFFF, too, when one starts a text.
    if (this.#at >= s.length || s[this.#at] === "\uffff") { this.#next = { type: "eof" }; return; }
    let open = s.indexOf("<", this.#at);
    if (open < 0) open = s.length;
    if (open > this.#at) return this.#some(open);
    const c = s[open + 1] ?? "", letter = /[A-Za-z]/;
    if (letter.test(c)) return this.#tag("start", open + 1);
    if (c === "?") return this.#instruction(open + 2);
    if (c === "!") return this.#declaration(open + 2);
    if (c !== "/") { this.#chars += "<"; this.#at++; return; }
    const d = s[open + 2] ?? "";
    if (letter.test(d)) return this.#tag("end", open + 2);
    if (d === "") { this.#chars += "</"; this.#at += 2; }
    else if (d === ">") this.#at += 3;
    else this.#comment(open + 2);
  }
  /** Text with character references, up to `end` or a good part of it. */
  #some(end: number): void {
    const s = this.#s, from = this.#at;
    let to = Math.min(end, from + CHUNK);
    if (to < end) {
      const amp = s.lastIndexOf("&", to - 1);
      // Not inside a reference; one that is longer than all this is read whole.
      if (amp >= from && /^&#?[0-9A-Za-z]*$/.test(s.slice(amp, to))) to = amp > from ? amp : Math.min(end, amp + at(/&#?[0-9A-Za-z]*;?/y, s, amp)![0].length);
      this.#paused = to < end;
    }
    this.#chars += unescaped(this.#mode === "data" ? s.slice(from, to) : shown(s.slice(from, to)));
    this.#at = to;
  }
  /** Something that only takes a place, to the first `end` at or after `from`. */
  #comment(from: number, end = /[>\uffff]/g): void {
    const m = at(end, this.#s, from);
    this.#at = m ? m.index + m[0].length : this.#s.length;
    this.#next = { type: "comment" };
  }
  #instruction(from: number): void {
    const target = at(/[A-Za-z_][A-Za-z0-9_-]*(?=[\t\n\f\r ?>])/y, this.#s, from)?.[0].toLowerCase(), known = target !== undefined && target !== "xml"
      && target !== "xml-stylesheet";
    // One that never ends is nothing at all, unlike a comment.
    if (from >= this.#s.length || known && this.#s.indexOf(">", from) < 0) { this.#at = this.#s.length; this.#next = { type: "eof" }; }
    else this.#comment(from);
  }
  #declaration(from: number): void {
    const s = this.#s;
    if (s.startsWith("--", from)) {
      const none = at(/-?>/y, s, from + 2);
      return none ? this.#comment(from + 2, />/g) : this.#comment(from + 2, /--!?>|\uffff/g);
    }
    if (/^doctype$/i.test(s.slice(from, from + 7))) {
      const m = at(/[>\uffff]/g, s, from + 7), to = m?.index ?? s.length;
      this.#at = m ? to + 1 : to;
      this.#next = { type: "doctype", quirks: quirks(s.slice(from + 7, to)) };
      return;
    }
    if (!s.startsWith("[CDATA[", from) || !this.#cdata()) return this.#comment(from);
    const end = s.indexOf("]]>", from + 7), to = end < 0 ? s.length : end;
    this.#at = end < 0 ? to : to + 3;
    this.#next = { type: "chars", data: s.slice(from + 7, to), raw: true };
  }

  /** Text up to the end tag that ends it. */
  #notMarkup(): void {
    const s = this.#s, from = this.#at;
    if (from >= s.length || s[from] === "\uffff" && this.#textEnd < from) { this.#next = { type: "eof" }; return; }
    if (this.#textEnd < from) this.#textEnd = this.#mode === "plaintext" ? s.length : this.#mode === "script" ? scriptEnd(s, from)
      : at(new RegExp(`</${this.#last}(?=[\\t\\n\\f\\r />])`, "gi"), s, from)?.index ?? s.length;
    const end = this.#textEnd;
    if (this.#mode === "rcdata" && from < end) return this.#some(end);
    this.#chars += shown(s.slice(from, end));
    this.#at = end;
    if (end < s.length) this.#tag("end", end + 2);
  }

  /** Reads a tag whose name is at `from`. One that the page ends in is left out. */
  #tag(type: Tag["type"], from: number): void {
    const [written] = at(/[^\t\n\f\r />]*/y, this.#s, from)!;
    this.#mode = "data";
    this.#textEnd = -1;
    this.#attributes({ type, name: lower(shown(written)), attrs: new Map(), at: from + written.length });
  }
  #attributes(tag: Tagging): void {
    const s = this.#s, { type, attrs } = tag;
    let p = tag.at;
    if (tag.value) {
      const v = tag.value.text.next();
      if (!v.done) { this.#tagging = tag; this.#paused = true; return; }
      attrs.set(tag.value.key, v.value);
    }
    this.#tagging = null;
    const done = (selfClosing: boolean, end: number): void => {
      this.#at = end;
      this.#next = { type, name: tag.name, attrs, selfClosing };
      if (type === "start") this.#last = tag.name;
    };
    for (let n = 0; ; n++) {
      if (n === AT_ONCE) { this.#tagging = { type, name: tag.name, attrs, at: p }; this.#paused = true; return; }
      p += at(/(?:[\t\n\f\r ]|\/(?!>))*/y, s, p)![0].length;
      const c = s[p];
      if (c === undefined) { this.#at = s.length; return; }
      if (c === ">") return done(false, p + 1);
      if (c === "/") return done(true, p + 2);
      // A name may start with = and hold quotes.
      const name = at(/=?[^\t\n\f\r /=>]*(?:[\t\n\f\r ]*\0[^\t\n\f\r /=>]*)*/y, s, p)![0], eq = at(/[\t\n\f\r ]*=[\t\n\f\r ]*/y, s, p + name.length);
      p += name.length;
      let value: string | null = null;
      if (eq) {
        p += eq[0].length;
        const q = s[p];
        if (q === undefined) { this.#at = s.length; return; }
        if (q === '"' || q === "'") {
          const close = s.indexOf(q, p + 1);
          if (close < 0) { this.#at = s.length; return; }
          value = s.slice(p + 1, close);
          p = close + 1;
        } else if (q !== ">") {
          value = at(/[^\t\n\f\r >]*/y, s, p)![0];
          p += value.length;
        }
      }
      const key = lower(name.replace(/[\t\n\f\r ]*\0/g, "\ufffd"));
      if (attrs.size >= MAX_ATTRIBUTES || attrs.has(key)) continue;
      if (value === null || value.length < CHUNK) { attrs.set(key, value === null ? null : unescaped(shown(value), true)); continue; }
      this.#tagging = { type, name: tag.name, attrs, at: p, value: { key, text: unescaping(shown(value), true) } };
      this.#paused = true;
      return;
    }
  }
}

/** Where a script ends: a <!-- in it may hold a <script> of its own, whose end tag isn't the script's. */
function scriptEnd(s: string, from: number): number {
  const marks = /<!--|-->|<\/?script(?=[\t\n\f\r />])/gi;
  marks.lastIndex = from;
  for (let inside = 0, m = marks.exec(s); m; m = marks.exec(s)) {
    if (m[0] === "-->") inside = 0;
    else if (m[0] === "<!--") {
      inside ||= 1;
      // Its dashes may be those of the end, too.
      marks.lastIndex = m.index + 2;
    } else if (m[0][1] !== "/") { if (inside === 1) inside = 2; }
    else if (inside === 2) inside = 1;
    else return m.index;
  }
  return s.length;
}

/** Whether a doctype asks for the old rules, where a table doesn't end a paragraph. */
function quirks(s: string): boolean {
  const W = "[\\t\\n\\f\\r ]", m = new RegExp(`^${W}*([^\\t\\n\\f\\r ]*)${W}*([^]*)$`).exec(s)!, name = lower(m[1]!), rest = m[2]!;
  if (name !== "html") return true;
  if (rest === "") return false;
  const id = `(?:"([^"]*)"|'([^']*)')`, pub = new RegExp(`^public${W}*${id}(?:${W}*$|${W}*${id})`, "i").exec(rest);
  if (pub) return lower(pub[1] ?? pub[2] ?? "") === "html";
  return !new RegExp(`^system${W}*${id}`, "i").test(rest);
}
