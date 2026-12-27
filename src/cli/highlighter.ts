// A small syntax highlighter for code blocks (spec 127, D-162): JavaScript and TypeScript, Java, Python, shell, JSON and diffs. It finds keywords, strings,
// numbers, comments and function names, and for diffs added, removed and hunk lines. The browser view's highlight.js is the same scanner; both pass the
// original's test vectors.
//
// It is written by hand, without regular expressions over the text: each line is read once, so the time is linear in it. A line is scanned with the state that
// the line before it left (inside a block comment, a template, a text block or a shell string), so that a reply can be colored as it streams.

/** Characters of one block that are highlighted; the rest shows plain. */
export const MAX_CHARS = 20_000;
export type Kind = "keyword" | "string" | "number" | "comment" | "function" | "added" | "removed" | "hunk";
/** [start, end) of the text. */
export interface Token { readonly start: number; readonly end: number; readonly type: Kind }

/** Where a line starts: outside any token of several lines, or inside one. */
export const NORMAL = 0;
const BLOCK_COMMENT = 1, TEMPLATE = 2, TRIPLE_DOUBLE = 3, TRIPLE_SINGLE = 4, SHELL_SINGLE = 5, SHELL_DOUBLE = 6;

/** The labels of a fence that name each language. */
const LANGS = new Map(Object.entries({ js: "js javascript mjs cjs jsx ts typescript tsx", java: "java", python: "python py", shell: "sh bash shell zsh",
  json: "json", diff: "diff patch" })
  .flatMap(([lang, labels]) => labels.split(" ").map((l): [string, string] => [l, lang])));
const KEYWORDS = new Map(Object.entries({
  js: "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from " +
    "function if implements import in instanceof interface keyof let namespace new null of private protected public readonly return static super switch " +
      "this throw true try type typeof undefined var void while with yield",
  java: "abstract assert boolean break byte case catch char class continue default do double else enum extends false final finally float for if implements " +
    "import instanceof int interface long native new null package permits private protected public record return sealed short static super switch " +
      "synchronized this throw throws transient true try var void volatile while yield",
  python: "False None True and as assert async await break case class continue def del elif else except finally for from global if import in is lambda " +
    "match nonlocal not or pass raise return try while with yield",
  shell: "break case continue declare do done elif else esac exit export fi for function if in local readonly return select shift then until unset while",
  json: "false null true",
}).map(([lang, words]): [string, ReadonlySet<string>] => [lang, new Set(words.split(" "))]));

/** The language that a fence's label names, or null. */
export const lang = (label: string | null): string | null => label === null ? null : LANGS.get(label.toLowerCase()) ?? null;

/** The tokens of a text in the language that `label` names; none for another language. */
export function tokens(text: string, label: string): Token[] {
  const l = lang(label), out: Token[] = [];
  if (l === null) return out;
  let mode = NORMAL;
  for (let at = 0; at <= text.length; ) {
    const nl = text.indexOf("\n", at), end = nl < 0 ? text.length : nl;
    if (end > MAX_CHARS) break;
    mode = line(text.slice(at, end), l, mode, at, out);
    if (nl < 0) break;
    at = nl + 1;
  }
  return out;
}

const letter = (c: string): boolean => c >= "a" && c <= "z" || c >= "A" && c <= "Z", digit = (c: string): boolean => c >= "0" && c <= "9";
/** Scans one line of a language that `lang` gave, starting in `mode`; adds its tokens, moved by `offset`, and gives the mode that the next line starts in. */
export function line(s: string, language: string, mode: number, offset: number, out: Token[]): number {
  const n = s.length, add = (start: number, end: number,
    type: Kind): void => { if (end > start) out.push({ start: offset + start, end: offset + end, type }); };
  if (language === "diff") {
    if (!s.startsWith("+++") && !s.startsWith("---")) {
      if (s.startsWith("+")) add(0, n, "added"); else if (s.startsWith("-")) add(0, n, "removed"); else if (s.startsWith("@@")) add(0, n, "hunk");
    }
    return NORMAL;
  }
  const cLike = language === "js" || language === "java", starts = (c: string): boolean => letter(c) || c === "_" || c >= "\x80" || cLike && c === "$",
    keywords = KEYWORDS.get(language)!;
  let i = 0;
  if (mode !== NORMAL) {
    const end = mode === BLOCK_COMMENT ? after(s, "*/", 0) : mode === TEMPLATE ? closing(s, 0, "`") : mode === TRIPLE_DOUBLE ? closing(s, 0,
      '"""') : mode === TRIPLE_SINGLE ? closing(s, 0, "'''")
      : mode === SHELL_SINGLE ? after(s, "'", 0) : closing(s, 0, '"');
    add(0, end < 0 ? n : end, mode === BLOCK_COMMENT ? "comment" : "string");
    if (end < 0) return mode;
    i = end;
  }
  while (i < n) {
    const c = s[i]!;
    if (cLike && s.startsWith("//", i) || language === "python" && c === "#" || language === "shell" && c === "#" &&
      (i === 0 || " \t;|&(".includes(s[i - 1]!))) {
      add(i, n, "comment");
      return NORMAL;
    }
    if (cLike && s.startsWith("/*", i)) {
      const end = after(s, "*/", i + 2);
      add(i, end < 0 ? n : end, "comment");
      if (end < 0) return BLOCK_COMMENT;
      i = end;
    } else if (c === '"' || c === "'" || c === "`") {
      const r = string(s, i, language);
      if (r === null) { i++; continue; }
      add(i, r[0], "string");
      if (r[1] !== NORMAL) return r[1];
      i = r[0];
    } else if (digit(c)) {
      let j = i + 1;
      const hex = c === "0" && (s[j] === "x" || s[j] === "X");
      for (let d; j < n && (digit(d = s[j]!) || letter(d) || d === "_" || d === "." || (d === "+" || d === "-") && !hex &&
        (s[j - 1] === "e" || s[j - 1] === "E")); ) j++;
      add(i, j, "number");
      i = j;
    } else if (starts(c)) {
      let j = i + 1;
      while (j < n && (starts(s[j]!) || digit(s[j]!))) j++;
      const word = s.slice(i, j);
      // A prefix of Python's strings: up to two of r, b, f and u.
      if (language === "python" && (s[j] === '"' || s[j] === "'") && /^[rbfu]{1,2}$/i.test(word)) {
        const [end, next] = string(s, j, language)!;
        add(i, end, "string");
        if (next !== NORMAL) return next;
        i = end;
        continue;
      }
      if (keywords.has(word)) add(i, j, "keyword");
      else if (language !== "json") {
        let k = j;
        while (s[k] === " " || s[k] === "\t") k++;
        if (s[k] === "(") add(i, j, "function");
      }
      i = j;
    } else i++;
  }
  return NORMAL;
}
/** A string whose quote is at `q`: where it ends, and the mode after this line; null for a quote that starts none in this language. */
function string(s: string, q: number, language: string): readonly [end: number, mode: number] | null {
  const c = s[q]!, n = s.length, until = (end: number, open: number): readonly [number, number] => end < 0 ? [n, open] : [end, NORMAL];
  if (c === "`") return language === "js" ? until(closing(s, q + 1, "`"), TEMPLATE) : null;
  if (language === "json" && c !== '"') return null;
  if ((language === "python" || language === "java" && c === '"') && s.startsWith(c.repeat(3), q)) return until(closing(s, q + 3, c.repeat(3)),
    c === '"' ? TRIPLE_DOUBLE : TRIPLE_SINGLE);
  // A shell's single quotes have no escapes.
  if (language === "shell") return c === "'" ? until(after(s, "'", q + 1), SHELL_SINGLE) : until(closing(s, q + 1, '"'), SHELL_DOUBLE);
  return until(closing(s, q + 1, c), NORMAL);
}
/** After the next `what` from `i`, or -1. */
function after(s: string, what: string, i: number): number { const j = s.indexOf(what, i); return j < 0 ? -1 : j + what.length; }
/** The same, a backslash escaping the character after it. */
function closing(s: string, i: number, quote: string): number {
  while (i < s.length) {
    if (s[i] === "\\") i += 2;
    else if (s.startsWith(quote, i)) return i + quote.length;
    else i++;
  }
  return -1;
}
