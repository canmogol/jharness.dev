// Unified diffs for review, cut at MAX_LINES. Lines are counted as git counts them (spec 124). The text is the original's to the
// letter, whose changes come from java-diff-utils 4.18: the same greedy Myers search, and the same way to put changes into hunks.
import { inSlices, STEP } from "../events/slices.ts";

export const MAX_LINES = 200;
/**
 * Spec 169: past this many changed lines (after the lines both sides share at the start and end) the diff is one hunk replacing
 * them, not a minimal diff, which takes time and memory in the lines times the changes. The review shows only the first MAX_LINES
 * lines anyway.
 */
const MAX_EXACT_LINES = 10_000;
/** Spec 169: the most characters of a line a diff shows, so that a file of one long line isn't whole in its event and the log. */
export const MAX_LINE_CHARS = 2_000;
const CONTEXT = 3;
/** How much of a diff there is: how many lines, how much of each, and how many unchanged ones around a change. */
export interface Extent { readonly lines: number; readonly chars: number; readonly context: number }
const REVIEW: Extent = { lines: MAX_LINES, chars: MAX_LINE_CHARS, context: CONTEXT };
/** For a question that must leave out no change (spec 268), and for one that shows the unchanged lines too, also of a file without a change. */
export const UNCUT: Extent = { lines: Infinity, chars: Infinity, context: CONTEXT }, EVERY_LINE: Extent = { ...UNCUT, context: Infinity };
/** git's line after a last line that has no newline. */
const NO_NEWLINE = "\\ No newline at end of file";
/** Marks that last line while diffing, so "a" and "a\n" differ; no text file holds it. */
const UNTERMINATED = "\0" + NO_NEWLINE;

/** Lines from..to of the old text replaced by lines fromNew..toNew of the new one. */
interface Change { from: number; to: number; fromNew: number; toNew: number }

/** `before` is null for a new file, `after` for a removed one. */
export const unified = (path: string, before: string | null, after: string | null, signal?: AbortSignal, extent?: Extent): Promise<string> =>
  inSlices(unifying(path, before, after, extent), signal);

/** A file's name on one line, as a line end in it would make the rest look like lines of the diff. */
export const oneLine = (path: string): string => path.replace(/[\n\r]/g, c => c === "\n" ? "\\n" : "\\r");
/** The same with places to pause: for `inSlices`, or `atOnce` where the texts are small. */
export function* unifying(path: string, before: string | null, after: string | null, extent = REVIEW): Generator<void, string> {
  const a = yield* lines(before), b = yield* lines(after), changes = yield* compare(a, b), { lines: most, chars, context } = extent;
  // A change of nothing at the end, whose context is the file.
  if (changes.length === 0 && context === Infinity && a.length > 0) changes.push({ from: a.length, to: a.length, fromNew: b.length, toNew: b.length });
  const from = before === null ? "/dev/null" : "a/" + oneLine(path), to = after === null ? "/dev/null" : "b/" + oneLine(path);
  // A new or removed empty file has no lines, but it is still a change.
  if (changes.length === 0) return before === null || after === null ? `--- ${from}\n+++ ${to}\n` : "";
  const out = [cut("--- " + from, chars), cut("+++ " + to, chars)];
  let total = out.length;
  const put = (line: string): void => { if (total++ < most) out.push(line); };
  const putAll = function* (sign: string, all: string[], start: number, end: number): Generator<void, void> {
    for (let i = start; i < end; i++) {
      if (i % STEP === 0) yield;
      const line = all[i]!, open = line.endsWith(UNTERMINATED);
      if (total < most) put(cut(sign + (open ? line.slice(0, -UNTERMINATED.length) : line), chars));
      else total++;
      if (open) put(NO_NEWLINE);
    }
  };
  for (let i = 0; i < changes.length;) {
    // Changes whose context would touch share a hunk.
    let last = i;
    while (last + 1 < changes.length && changes[last]!.to + context >= changes[last + 1]!.from - context) last++;
    const hunk = changes.slice(i, last + 1), start = Math.max(0, hunk[0]!.from - context), end = Math.min(a.length, hunk.at(-1)!.to + context);
    const added = hunk.reduce((n, c) => n + (c.toNew - c.fromNew) - (c.to - c.from), end - start);
    put(`@@ -${range(start + 1, end - start)} +${range(Math.max(1, hunk[0]!.fromNew + 1 - context), added)} @@`);
    let at = start;
    for (const c of hunk) {
      yield* putAll(" ", a, at, c.from);
      yield* putAll("-", a, c.from, c.to);
      yield* putAll("+", b, c.fromNew, c.toNew);
      at = c.to;
    }
    yield* putAll(" ", a, at, end);
    i = last + 1;
  }
  if (total > most) out.push(`[${total - most} more diff lines]`);
  return out.join("\n") + "\n";
}
/** Where a side of a hunk starts and how many lines it has; git writes a range of one line as "+1", and of none from the line before. */
const range = (start: number, count: number): string => count === 1 ? String(start) : `${count === 0 ? start - 1 : start},${count}`;

// ---- How a diff is shown

/** Blank lines in a row that show each by itself; more show as one line that says how many there are. */
const MAX_BLANK = 3;
const MORE = /^\[\d+ more diff lines\]$/, FOLDED = /^\[… ([\d,]+) blank lines (added|removed|unchanged) …\]$/, HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const SIGNS: Readonly<Record<string, string>> = { "+": "added", "-": "removed", " ": "unchanged" };
/** The diff with long runs of blank lines folded, so that they push nothing out of sight. No line of a file looks like the line for them: each begins with its sign. */
export function folded(diff: string): string {
  const out: string[] = [], all = diff.split("\n");
  for (let i = 0; i < all.length;) {
    const line = all[i]!, sign = SIGNS[line[0] ?? ""], blank = (l: string | undefined): boolean => l !== undefined && l[0] === line[0] && /^.[ \t\r]*$/.test(l);
    let end = i;
    if (sign !== undefined) while (blank(all[end])) end++;
    if (end - i > MAX_BLANK) out.push(`[… ${(end - i).toLocaleString("en-US")} blank lines ${sign} …]`);
    else out.push(...end > i ? all.slice(i, end) : [line]);
    i = Math.max(end, i + 1);
  }
  return out.join("\n");
}
/** What a line of a diff is: the name of a file, the head of a hunk, or a line of the file. */
export type LineKind = "file" | "hunk" | "added" | "removed" | "";
/**
 * Each line's kind, by where it stands and not by how it looks: in a hunk "+++x.y;" is an added line of code. A hunk's head says how many lines follow. After a
 * part that was left out nobody knows, so each line is taken for the file's own until the next head.
 */
export function kinds(lines: readonly string[]): LineKind[] {
  let old = 0, fresh = 0;
  return lines.map(l => {
    const head = HUNK.exec(l), sign = l[0];
    if (head) { old = Number(head[1] ?? 1); fresh = Number(head[2] ?? 1); return "hunk"; }
    const fold = FOLDED.exec(l), many = fold ? Number(fold[1]!.replaceAll(",", "")) : 1, kind = fold ? fold[2] : SIGNS[sign ?? ""];
    if (old <= 0 && fresh <= 0 && /^(---|\+\+\+) /.test(l)) return "file";
    if (kind !== undefined) {
      if (kind !== "added") old -= many;
      if (kind !== "removed") fresh -= many;
      return kind === "unchanged" ? "" : kind as "added" | "removed";
    }
    if (MORE.test(l)) old = fresh = 0;
    else if (sign === "[") old = fresh = Infinity;
    return "";
  });
}
/** What stands before the next rows of a line that is broken. No line of a file begins there: its own sign, or a space, does. */
const GOES_ON = ">";
/**
 * A line as rows of fewer than `columns` columns, so that no terminal breaks it where its next row could pass for another line. Tabs are spaces, as the last
 * column would swallow them. What may take two columns counts as two: a row is rather too short than broken once more.
 */
export function broken(line: string, columns: number): string[] {
  const most = Math.max(10, columns - 1), out: string[] = [];
  let row = "", used = 0;
  const room = (w: number): boolean => {
    if (used + w <= most) return true;
    out.push(row);
    row = GOES_ON;
    used = 1;
    return false;
  };
  for (const c of line) {
    let w = c === "\t" ? 8 - used % 8 : c.codePointAt(0)! < 0x1100 ? 1 : 2;
    if (!room(w) && c === "\t") w = 8 - used % 8;
    row += c === "\t" ? " ".repeat(w) : c;
    used += w;
  }
  return [...out, row];
}
/** How many rows a text takes in a question on a terminal that wide. */
export const rowsIn = (text: string, columns: number): number => text.replace(/\n$/, "").split("\n").reduce((n, l) => n + broken(l, columns).length, 0);

/** A diff line cut after its sign and `chars` characters, saying how many more there were. */
function cut(line: string, chars: number): string {
  const keep = chars + 1;
  return line.length <= keep ? line : `${line.slice(0, keep)}… [${line.length - keep} more characters]`;
}

/** A file's lines as git sees them: a newline ends a line, so "new\n" is one line and "" none. */
function* lines(text: string | null): Generator<void, string[]> {
  const all: string[] = [];
  if (text === null) return all;
  for (let at = 0; at < text.length;) {
    const end = text.indexOf("\n", at);
    all.push(end < 0 ? text.slice(at) + UNTERMINATED : text.slice(at, end));
    at = end < 0 ? text.length : end + 1;
    if (all.length % STEP === 0) yield;
  }
  return all;
}

/** The changes from a to b, in order: a minimal set, or one for the changed middle when it is over MAX_EXACT_LINES lines. */
function* compare(a: string[], b: string[]): Generator<void, Change[]> {
  const most = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (head < most && a[head] === b[head]) if (++head % STEP === 0) yield;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) if (++tail % STEP === 0) yield;
  const removed = a.length - head - tail, added = b.length - head - tail;
  if (removed + added === 0) return [];
  if (removed + added > MAX_EXACT_LINES) return [{ from: head, to: head + removed, fromNew: head, toNew: head + added }];
  // Numbers for lines, as they are compared often. Not without the end both share: which of several minimal sets the search finds
  // may depend on it.
  const numbers = new Map<string, number>(), numbered = function* (all: string[]): Generator<void, Int32Array> {
    const out = new Int32Array(all.length - head);
    for (let i = 0; i < out.length; i++) {
      const line = all[head + i]!;
      let n = numbers.get(line);
      if (n === undefined) numbers.set(line, n = numbers.size);
      out[i] = n;
      if (i % STEP === 0) yield;
    }
    return out;
  };
  const changes = yield* myers(yield* numbered(a), yield* numbered(b), removed + added);
  return changes.map(c => ({ from: c.from + head, to: c.to + head, fromNew: c.fromNew + head, toNew: c.toNew + head }));
}

/**
 * Myers' greedy search as java-diff-utils has it. For d = 0, 1, … changed lines it keeps, for each diagonal k (old line minus new
 * line), how far a path gets, and prefers the same one of two equal paths. `most` is a number of changes that is surely enough.
 */
function* myers(a: Int32Array, b: Int32Array, most: number): Generator<void, Change[]> {
  const middle = most + 2, reach = new Int32Array(2 * middle + 1);
  /** For each diagonal the last run of equal lines on its path, or -1. */
  const run = new Int32Array(2 * middle + 1).fill(-1);
  const runs = new Runs();
  let work = 0;
  for (let d = 0; d <= most; d++) {
    for (let k = -d; k <= d; k += 2) {
      const at = middle + k, down = k === -d || (k !== d && reach[at - 1]! < reach[at + 1]!), from = down ? at + 1 : at - 1;
      let i = d === 0 ? 0 : down ? reach[from]! : reach[from]! + 1, last = d === 0 ? -1 : run[from]!;
      const start = i;
      while (i < a.length && i - k < b.length && a[i] === b[i - k]) i++;
      if (i !== start) last = runs.add(start, i, k, last);
      reach[at] = i;
      run[at] = last;
      if (i >= a.length && i - k >= b.length) return runs.changes(last, i, i - k);
      work += 1 + i - start;
      if (work > 8 * STEP) {
        work = 0;
        yield;
      }
    }
    if (runs.full) yield* runs.sweep(run, middle - d, middle + d);
  }
  throw new Error("could not find a diff path");
}

/** Runs of equal lines on the search's paths, each with the one before it. */
class Runs {
  #size = 0;
  #from = new Int32Array(1 << 12);
  #to = new Int32Array(1 << 12);
  #diagonal = new Int32Array(1 << 12);
  #before = new Int32Array(1 << 12);
  #limit = 1 << 20;

  add(from: number, to: number, diagonal: number, before: number): number {
    if (this.#size === this.#from.length) {
      const twice = (old: Int32Array): Int32Array<ArrayBuffer> => { const n = new Int32Array(old.length * 2); n.set(old); return n; };
      [this.#from, this.#to, this.#diagonal, this.#before] = [twice(this.#from), twice(this.#to), twice(this.#diagonal), twice(this.#before)];
    }
    const n = this.#size++;
    this.#from[n] = from; this.#to[n] = to; this.#diagonal[n] = diagonal; this.#before[n] = before;
    return n;
  }
  /** The changes between the runs that lead to `last`, and from there to the ends of both texts. */
  changes(last: number, end: number, endNew: number): Change[] {
    const all: Change[] = [];
    for (let to = end, toNew = endNew, n = last; ; n = this.#before[n]!) {
      const from = n < 0 ? 0 : this.#to[n]!, fromNew = n < 0 ? 0 : from - this.#diagonal[n]!;
      if (from !== to || fromNew !== toNew) all.push({ from, to, fromNew, toNew });
      if (n < 0) return all.reverse();
      to = this.#from[n]!;
      toNew = to - this.#diagonal[n]!;
    }
  }
  /** Whether it is time for a sweep. */
  get full(): boolean { return this.#size >= this.#limit; }
  /** Drops the runs that no path in `last[from..to]` leads through any more, and numbers the others anew, in the same order. */
  *sweep(last: Int32Array, from: number, to: number): Generator<void, void> {
    const kept = new Int32Array(this.#size);
    let size = 0, work = 0;
    // Every other diagonal: those between are the step before's.
    for (let i = from; i <= to; i += 2) for (let n = last[i]!; n >= 0 && kept[n] === 0; n = this.#before[n]!) {
      kept[n] = 1;
      if (++work % (1 << 14) === 0) yield;
    }
    for (let n = 0; n < this.#size; n++) {
      if (n % (1 << 16) === 0) yield;
      if (kept[n] === 0) continue;
      const before = this.#before[n]!, to = size++;
      this.#from[to] = this.#from[n]!; this.#to[to] = this.#to[n]!; this.#diagonal[to] = this.#diagonal[n]!;
      this.#before[to] = before < 0 ? -1 : kept[before]! - 1;
      kept[n] = to + 1;
    }
    for (let i = from; i <= to; i += 2) if (last[i]! >= 0) last[i] = kept[last[i]!]! - 1;
    this.#size = size;
    this.#limit = Math.max(1 << 20, size * 2);
  }
}
