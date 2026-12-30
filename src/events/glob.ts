// A glob as the JDK's default file system reads it on Linux and macOS. Spec 216: unlike there, '**' goes on past a line break,
// so vault/** holds vault/a\nb too.
//
// Globs come from projects nobody has vouched for yet, and the host has one thread, so none becomes a RegExp: "*a*a*a*b" holds
// one up for minutes. Here the time is at most the glob's length times the text's.
export class GlobError extends Error {
  /**
   * @param at an index in `glob`, which a second line points at
   * @param first what is wrong, and where, on one line: the first thing that is, where the JDK names another or a place in an expression of its own
   */
  constructor(readonly what: string, glob: string, at: number, readonly first = { what, at: Math.min(at, glob.length - 1) }) {
    super(`${what} near index ${at}\n${glob}${at < glob.length ? `\n${glob.slice(0, at).replace(/[^\t]/g, " ")}^` : ""}`);
  }
  /** What is wrong with the glob, on one line. */
  get why(): string { return `${this.first.what} (at character ${this.first.at + 1})`; }
}

/** A glob that isn't valid as a message shows it, whoever wrote it: on one line, and not all of a long one. */
export const shown = (glob: string): string => (glob.length > 200 ? glob.slice(0, 200).toWellFormed() + "…" : glob).replace(/[\n\r\u0085\u2028\u2029]+/g, " ");

/** [a-c] or [!a-c]: code points from and to. None holds a '/'. */
interface Class { readonly not: boolean; readonly ranges: readonly (readonly [number, number])[] }
/** What one character may be: this code point, anything, anything but '/', or one of a class. */
type One = number | "any" | "name" | Class;
/** A part of a glob: one character, a run of any length of them, or one of several sequences. */
export type Part = { readonly one: One } | { readonly run: "any" | "name" } | { readonly either: readonly (readonly Part[])[] };

const SLASH = 0x2f, UNCLOSED = "Unclosed character class";
export const slash: Part = { one: SLASH }, anything: Part = { run: "any" };

/** The parts of a glob; throws a GlobError. */
export function parts(g: string): Part[] {
  const cs = [...g], code = (c: string): number => c.codePointAt(0)!;
  const index = (at: number): number => at < cs.length ? cs.slice(0, at + 1).join("").length - 1 : g.length;
  const fail = (what: string, at: number): never => { throw new GlobError(what, g, index(at), bracket < 0 ? undefined : { what: UNCLOSED, at: index(bracket) }); };
  const top: Part[] = [];
  let group: Part[][] | null = null, out = top, i = 0, unclosed = -1, bracket = -1;
  while (i < cs.length) {
    const c = cs[i++]!;
    switch (c) {
      case "\\":
        if (i === cs.length) fail("No character to escape", i - 1);
        out.push({ one: code(cs[i++]!) });
        break;
      case "[": {
        const ranges: [number, number][] = [], add = (m: string, to = m): void => { ranges.push([code(m), code(to)]); };
        const from = i - 1;
        let not = false, start: string | null = null, closed = false, ends = true;
        if (cs[i] === "^") { add("^"); i++; }
        else {
          if (cs[i] === "!") { not = true; i++; }
          if (cs[i] === "-") { add("-"); i++; }
        }
        while (i < cs.length && !closed) {
          const m = cs[i++]!;
          if (m === "]") { closed = true; break; }
          if (m === "/") fail("Explicit 'name separator' in class", i - 1);
          if (m !== "-") { add(m); start = m; continue; }
          if (start === null) fail("Invalid range", i - 1);
          const end = cs[i++];
          if (end === undefined || end === "]") { add("-"); closed = end === "]"; break; }
          if (code(end) < code(start!)) fail("Invalid range", i - 3);
          // The JDK leaves both as they are in its regular expression, where the class then doesn't end.
          if (end === "[" || end === "\\") { unclosed = i - 1; ends = false; }
          add(start!, end);
          start = null;
        }
        if (!closed) fail("Missing ']", i - 1);
        if (ranges.length === 0) { unclosed = i - 1; ends = false; }
        if (!ends && bracket < 0) bracket = from;
        out.push({ one: { not, ranges } });
        break;
      }
      case "{":
        if (group) fail("Cannot nest groups", i - 1);
        out = [];
        group = [out];
        break;
      case "}":
        if (!group) { out.push({ one: code(c) }); break; }
        top.push({ either: group });
        group = null;
        out = top;
        break;
      case ",":
        if (!group) { out.push({ one: code(c) }); break; }
        out = [];
        group.push(out);
        break;
      case "*":
        if (cs[i] === "*") { out.push(anything); i++; }
        else out.push({ run: "name" });
        break;
      case "?": out.push({ one: "name" }); break;
      default: out.push({ one: code(c) });
    }
  }
  if (group) fail("Missing '}", i - 1);
  if (unclosed >= 0) fail(UNCLOSED, unclosed);
  return top;
}

export const nfc = (s: string): string => s.normalize("NFC");
/**
 * Throws a GlobError unless the glob is valid in every form that a deny list matches: as written and in Unicode NFC, which can turn the range of a class around
 * ([\u2100-\u2126]). What a deny list makes of a valid glob besides is valid too.
 */
export function check(g: string): void {
  parts(g);
  const n = nfc(g);
  if (n === g) return;
  try { parts(n); }
  catch (e) {
    if (e instanceof GlobError) throw new GlobError(e.what, n, e.first.at, { what: e.first.what + " in Unicode NFC, which is matched too", at: e.first.at });
    throw e;
  }
}
export function valid(g: string): boolean {
  try { parts(g); return true; }
  catch (e) { if (e instanceof GlobError) return false; throw e; }
}

// --- Case, as Unicode's simple case folding has it: one character for one, so that a range and a '?' keep their meaning.

/** Characters it folds that have no other case of one character. */
const FOLDED = new Map([[0x1fd3, 0x390], [0x1fe3, 0x3b0], [0xfb05, 0xfb06]]);
const DOTLESS_I = 0x131, DOTTED_I = 0x130, SMALL_I = 0x69;
const single = (s: string, otherwise: string): string => s.length === (s.codePointAt(0)! > 0xffff ? 2 : 1) ? s : otherwise;
/** The one form of a character that all its cases have. */
function folded(c: string): string {
  const code = c.codePointAt(0)!, other = FOLDED.get(code);
  // The engine's functions for text know newer letters than its patterns; the older of the two tables decides, for all of it.
  if (code === DOTLESS_I || !/\p{Changes_When_Casemapped}/u.test(c)) return c;
  if (other !== undefined) return String.fromCodePoint(other);
  const upper = single(c.toUpperCase(), c);
  return single(upper.toLowerCase(), upper);
}
/** A text in the form that a Pattern which ignores case is asked with. */
export function canonical(s: string): string {
  if (/^[\0-\x7f]*$/.test(s)) return s.toLowerCase();
  let out = "";
  for (const c of s) out += folded(c);
  return out;
}
let cases: Map<number, number[]> | null = null;
/** The characters whose form `c` is, itself included. */
function casesOf(c: number): readonly number[] {
  // The table takes a while to make, and most names need none of it.
  if (c < 0x80) return c < 0x61 || c > 0x7a ? [c] : c === 0x6b ? [c, 0x4b, 0x212a] : c === 0x73 ? [c, 0x53, 0x17f] : [c, c - 0x20];
  if (cases === null) {
    cases = new Map();
    // Nothing above has a case.
    for (let x = 0; x < 0x20000; x++) {
      const s = String.fromCodePoint(x), f = folded(s);
      if (f !== s) { const at = f.codePointAt(0)!; cases.set(at, [...cases.get(at) ?? [at], x]); }
    }
  }
  return cases.get(c) ?? [c];
}

// --- Matching

/** One step of the matching: the character it takes, if any, and where that and taking none lead. */
interface Step { readonly takes: One | null; to: number; readonly free: number[] }

const isRun = (p: Part | undefined): p is { run: "any" | "name" } => p !== undefined && "run" in p;
const codeOf = (p: Part): number | null => "one" in p && typeof p.one === "number" ? p.one : null;
const least = (ps: readonly Part[]): number => {
  let n = 0;
  for (const p of ps) n += "one" in p ? 1 : "run" in p ? 0 : p.either.reduce((m, e) => Math.min(m, least(e)), Infinity);
  return n;
};

/** Steps of matching that may still be taken; below 0 the matching gave up. */
export interface Steps { left: number }

/** Whether whole texts are what the parts say. One that ignores case is asked with `canonical` texts. */
export class Pattern {
  readonly #parts: readonly Part[];
  readonly #ignoreCase: boolean;
  readonly #least: number;
  /** The plain text before the first other part and after the last. */
  readonly #start: string;
  readonly #end: string;
  /** The longest plain text in it, which spares most texts the walk. */
  readonly #needs: string;
  /** The plain texts between runs, when there is nothing else, and what the runs hold: none, one run within a name, or anything. */
  readonly #texts: readonly string[] | null;
  readonly #runs: "none" | "one name" | "any" | null;
  #steps: Step[] | null = null;
  /** For each step, the last character it was reached at, counted over all texts. */
  #seen = new Float64Array(0);
  #count = 0;

  /** @param bounded whether matching stops when the steps that `matches` is given are used up */
  constructor(ps: readonly Part[], ignoreCase: boolean, private readonly bounded = false) {
    this.#ignoreCase = ignoreCase;
    // Runs side by side are one: of anything, when one of them is.
    const parts: Part[] = [];
    for (const p of ps) {
      const last = parts.at(-1);
      if (!isRun(p) || !isRun(last)) parts.push(p);
      else if (p.run === "any") parts[parts.length - 1] = p;
    }
    this.#parts = parts;
    this.#least = least(parts);
    const texts = [""], runs: string[] = [];
    let plain = true;
    for (const p of parts) {
      const c = codeOf(p);
      if (c !== null) texts[texts.length - 1] += ignoreCase ? folded(String.fromCodePoint(c)) : String.fromCodePoint(c);
      else { texts.push(""); if (isRun(p)) runs.push(p.run); else plain = false; }
    }
    // Half a pair is a character of its own only where the other half isn't beside it, which a comparison of texts doesn't see.
    const whole = texts.every(t => t.isWellFormed());
    this.#start = whole ? texts[0]! : "";
    this.#end = whole && texts.length > 1 ? texts.at(-1)! : "";
    this.#needs = whole ? texts.reduce((a, b) => b.length > a.length ? b : a) : "";
    this.#runs = !plain || !whole ? null : runs.length === 0 ? "none" : runs.every(r => r === "any") ? "any" : runs.length === 1 ? "one name" : null;
    this.#texts = this.#runs === "any" ? texts : null;
  }

  /** @param allowed for a bounded one: it counts them down, and past the last it says true, whatever the text */
  matches(s: string, allowed: Steps | null = null): boolean {
    const start = this.#start, end = this.#end;
    if (this.#runs === "none") return s === start;
    if (s.length < this.#least || s.length < start.length + end.length || !s.startsWith(start) || !s.endsWith(end)) return false;
    if (this.#runs === "one name") { const at = s.indexOf("/", start.length); return at < 0 || at >= s.length - end.length; }
    if (this.#texts) return this.#inOrder(s, this.#texts);
    return s.includes(this.#needs) && this.#walk(s, this.bounded ? allowed : null);
  }
  /** With runs of anything between them, the first place for each text is as good as any. */
  #inOrder(s: string, texts: readonly string[]): boolean {
    let at = this.#start.length;
    for (let i = 1; i < texts.length - 1; i++) {
      const found = s.indexOf(texts[i]!, at);
      if (found < 0) return false;
      at = found + texts[i]!.length;
    }
    return at <= s.length - this.#end.length;
  }
  /** All ways at once: the steps that can be reached with each character, each looked at once. */
  #walk(s: string, allowed: Steps | null): boolean {
    const steps = this.#steps ??= this.#compile(), seen = this.#seen;
    let now: number[] = [], next: number[] = [], taken = 0;
    const reach = (step: number, into: number[]): void => {
      const open = [step];
      for (let i = open.pop(); i !== undefined; i = open.pop()) {
        if (seen[i] === this.#count) continue;
        seen[i] = this.#count;
        taken++;
        const { takes, free } = steps[i]!;
        if (takes !== null || i === 0) into.push(i);
        for (const f of free) open.push(f);
      }
    };
    this.#count++;
    reach(steps.length - 1, now);
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      this.#count++;
      next.length = 0;
      for (const i of now) {
        const { takes, to } = steps[i]!;
        // Each range of a class is looked at.
        if (typeof takes === "object" && takes !== null) taken += takes.ranges.length >> 2;
        if (takes !== null && this.#takes(takes, c)) reach(to, next);
      }
      if (allowed !== null && (allowed.left -= taken + now.length) < 0) return true;
      taken = 0;
      if (next.length === 0) return false;
      [now, next] = [next, now];
    }
    return now.includes(0);
  }
  #takes(one: One, c: number): boolean {
    if (typeof one === "number") return one === c;
    if (one === "any") return true;
    if (c === SLASH) return false;
    if (one === "name") return true;
    const within = (x: number): boolean => one.ranges.some(([from, to]) => from <= x && x <= to);
    if (!this.#ignoreCase) return within(c) !== one.not;
    // An i stands for the Turkish ones too, which the text no longer has. Not where a class leaves something out: that would hold less then.
    return (casesOf(c).some(within) || !one.not && c === SMALL_I && (within(DOTTED_I) || within(DOTLESS_I))) !== one.not;
  }
  /** The steps, the end being 0 and the start the last. */
  #compile(): Step[] {
    const steps: Step[] = [{ takes: null, to: 0, free: [] }];
    const add = (takes: One | null, to: number, free: number[]): number => steps.push({ takes, to, free }) - 1;
    const build = (ps: readonly Part[], after: number): number => {
      let at = after;
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i]!;
        if ("either" in p) at = add(null, 0, p.either.map(e => build(e, at)));
        else if ("run" in p) { at = add(p.run, 0, [at]); steps[at]!.to = at; }
        else at = add(typeof p.one === "number" && this.#ignoreCase ? folded(String.fromCodePoint(p.one)).codePointAt(0)! : p.one, at, []);
      }
      return at;
    };
    add(null, 0, [build(this.#parts, 0)]);
    this.#seen = new Float64Array(steps.length);
    return steps;
  }
}

/** What tells whether a text is what a glob says; throws a GlobError. */
export function glob(g: string, ignoreCase = false): (s: string) => boolean {
  const p = new Pattern(parts(g), ignoreCase);
  return s => p.matches(ignoreCase ? canonical(s) : s);
}
