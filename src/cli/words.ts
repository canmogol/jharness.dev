// The words of a line for completion, as a shell reads them: quotes, backslashes, and where the cursor is in which word. And which candidates fit a word.
const SPACE = /[\t-\r\x1c-\x1f \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]/;

export interface Words {
  readonly words: readonly string[];
  /** The one the cursor is in, as it reads, and how far in; "" when it is in none. */
  readonly index: number;
  readonly word: string;
  readonly wordCursor: number;
  /** The same of what is typed, with its quotes and backslashes. */
  readonly rawCursor: number;
  readonly rawLength: number;
  /** The quote that is still open where the line ends. */
  readonly quote: string | null;
}
/** Whether the character at `i` follows a backslash that isn't escaped itself. */
function escaped(s: string, i: number): boolean {
  let n = 0;
  while (s[i - 1 - n] === "\\") n++;
  return n % 2 === 1;
}
/** For each character of a line, whether it is escaped; as `escaped`, but a long run of backslashes is gone through once. */
function allEscaped(s: string): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < s.length; i++) out.push(i > 0 && s[i - 1] === "\\" && !out[i - 1]);
  return out;
}
/** A backslash inside quotes stands for itself before most characters. */
const literal = (s: string, i: number, quote: string): boolean => {
  const next = s[i + 1];
  return next !== undefined && (quote === "'" ? next !== "'" : next !== quote && !'\\$`\n'.includes(next));
};
export function split(line: string, cursor: number): Words {
  const words: string[] = [];
  let now = "", index = -1, wordCursor = -1, rawCursor = -1, rawLength = -1, rawStart = 0, quote = -1, quotedWord = false, started = false;
  const slashed = allEscaped(line);
  const ends = (length: number): void => { if (rawCursor >= 0 && rawLength < 0) rawLength = length; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (i === cursor) { index = words.length; wordCursor = now.length; rawCursor = i - rawStart; }
    if (quote < 0 && (c === "'" || c === '"') && !slashed[i]) {
      quote = i;
      started = true;
      if (now === "") quotedWord = true; else now += c;
    } else if (quote >= 0 && c === line[quote] && !slashed[i]) {
      if (quotedWord) ends(i - rawStart + 1); else now += c;
      quote = -1;
      quotedWord = false;
    } else if (quote < 0 && SPACE.test(c) && !slashed[i]) {
      if (now !== "" || started) { words.push(now); now = ""; ends(i - rawStart); }
      rawStart = i + 1;
      started = false;
    } else if (c !== "\\" || slashed[i] || quote >= 0 && literal(line, i, line[quote]!)) now += c;
  }
  if (now !== "" || started || cursor === line.length) { words.push(now); ends(line.length - rawStart); }
  if (cursor === line.length) {
    index = words.length - 1;
    wordCursor = words[index]!.length;
    rawCursor = rawLength = cursor - rawStart;
  }
  return { words, index, word: words[index] ?? "", wordCursor, rawCursor, rawLength: Math.max(rawLength, 0), quote: quotedWord ? line[quote]! : null };
}
/** A candidate as it is typed into the line; `whole` closes the quote it was opened with. */
export function escape(candidate: string, whole: boolean, quote: string | null): string {
  const inner = quote !== null ? new RegExp(`[\\\\${quote}]`, "g") : [...candidate].some((c, i) => `'"`.includes(c) && !escaped(candidate, i)) ? /\\/g
    : new RegExp(`${SPACE.source}|[\\\\'"]`, "g");
  const s = candidate.replace(inner, "\\$&");
  return quote === null ? s : quote + s + (whole ? quote : "");
}

export interface Candidate {
  readonly value: string;
  readonly description?: string | null;
  /** A space goes after it, as nothing more belongs to the word. */
  readonly complete: boolean;
  /** What Tab writes, when that isn't the value as a shell reads it: a prompt is sent as it is typed. */
  readonly typed?: string;
  /** Its place in the list, before the order of the names. */
  readonly place?: number;
}
/** The candidates that go on with the word, or with none, those that hold it; in the order they are shown. */
export function matching(all: readonly Candidate[], word: string): Candidate[] {
  const once = [...new Map(all.toReversed().map(c => [c.value, c])).values()].reverse();
  for (const fits of [(v: string) => v.startsWith(word), (v: string) => v.includes(word)]) {
    const some = once.filter(c => fits(c.value));
    if (some.length > 0) return some.sort((a, b) => (a.place ?? 0) - (b.place ?? 0) || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  }
  return [];
}
/** What all of them start with. */
export function commonStart(all: readonly Candidate[]): string {
  let s = all[0]?.value ?? "";
  for (const { value } of all) {
    let n = 0;
    const a = [...s], b = [...value];
    while (n < a.length && a[n] === b[n]) n++;
    s = a.slice(0, n).join("");
  }
  return s;
}
