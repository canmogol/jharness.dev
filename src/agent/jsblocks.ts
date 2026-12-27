// Finds the code to run in a model reply: the first fenced block whose info string is js or javascript, with three or more backticks or tildes. Other blocks
// (json, ts, unlabelled) are ignored. `find` also counts the later js blocks, which don't run, and finds code that lacks only its opening line.
//
// The original's patterns are walked by hand, from fence to fence: a line starts and ends where Java's do, and the time is linear in the reply.
import { isBlank as nothing, strip } from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { shipped } from "../host/apidocs.ts";
import { due, LINE_ENDS, lines } from "./javatext.ts";

/** The code to run. */
export interface Found {
  readonly code: string;
  /** How many later js blocks the reply had. */
  readonly ignored: number;
  /** Whether the code had only its closing fence. */
  readonly fenceMissing?: true;
}

const isLineEnd = (c: string | undefined): boolean => c === "\n" || c === "\r" || c === "\u0085" || c === "\u2028" || c === "\u2029";
const isBlank = (c: string | undefined): boolean => c === " " || c === "\t";
/** The most blanks before a fence of a block that runs; `unrun` looks at any depth. */
const DEPTH = 3;
/** Where the line of the fence at `at` starts, when at most `depth` blanks are before it and it starts at `from` or later; else -1. */
function lineStart(text: string, at: number, from: number, depth: number): number {
  let s = at;
  while (s > from && at - s < depth && isBlank(text[s - 1])) s--;
  return s === 0 || isLineEnd(text[s - 1]) ? s : -1;
}
interface Opening { readonly start: number; readonly fence: string; /** What follows the fence on its line. */ readonly rest: string; readonly info: string;
  readonly end: number }
/** The next line at or after `from` that opens a block, up to where Java's $ holds. */
function* opening(text: string, from: number, depth: number): Generator<void, Opening | null> {
  const run = /`{3,}|~{3,}/g, info = /[ \t]*([^ \t\n\x0b\f\r`]*)/y;
  run.lastIndex = from;
  for (let m = run.exec(text), i = 0; m; m = run.exec(text), i++) {
    if (due(i)) yield;
    const start = lineStart(text, m.index, from, depth);
    if (start < 0) continue;
    info.lastIndex = run.lastIndex;
    const lf = text.indexOf("\n", run.lastIndex), end = lf < 0 ? text.length : text[lf - 1] === "\r" ? lf - 1 : lf;
    return { start, fence: m[0], rest: text.slice(run.lastIndex, end), info: info.exec(text)![1]!, end };
  }
  return null;
}
/** The line at or after `from` that closes the block of `fence`. */
function* closing(text: string, fence: string, from: number, depth: number): Generator<void, { start: number; end: number } | null> {
  // Whole runs, whose length is looked at here: a pattern with the length in it tries every start in a run that is one too short.
  const run = fence[0] === "`" ? /`{3,}/g : /~{3,}/g;
  run.lastIndex = from;
  for (let m = run.exec(text), i = 0; m; m = run.exec(text), i++) {
    if (due(i)) yield;
    const start = m[0].length < fence.length ? -1 : lineStart(text, m.index, from, depth);
    if (start < 0) continue;
    let end = run.lastIndex;
    while (isBlank(text[end])) end++;
    if (end === text.length || isLineEnd(text[end])) return { start, end };
  }
  return null;
}
interface Block { readonly start: number; readonly rest: string; readonly info: string; /** Null when the reply ends in the fence's own line. */ readonly body: string | null;
  readonly end: number }
/** The fenced block at or after `from`; one that isn't closed runs to the end of the reply (the stream may have stopped at max tokens). */
function* block(text: string, from: number, depth = DEPTH): Generator<void, Block | null> {
  const o = from < text.length ? yield* opening(text, from, depth) : null;
  if (o === null) return null;
  if (o.end === text.length) return { start: o.start, rest: o.rest, info: o.info, body: null, end: text.length };
  const c = yield* closing(text, o.fence, o.end + 1, depth);
  return { start: o.start, rest: o.rest, info: o.info, body: text.slice(o.end + 1, c?.start), end: c?.end ?? text.length };
}

export const find = (reply: string | null): Promise<Found | null> => inSlices(finding(reply ?? ""));
function* finding(reply: string): Generator<void, Found | null> {
  let code: string | null = null, ignored = 0, i = 0;
  for (let b = yield* block(reply, 0); b; b = yield* block(reply, b.end)) {
    if (due(i++)) yield;
    if (b.body === null || !runs(b.info)) continue;
    if (code === null) code = b.body.endsWith("\n") ? b.body.slice(0, -1) : b.body;
    else ignored++;
  }
  return code === null ? yield* withoutOpening(reply) : { code, ignored };
}
const runs = (label: string): boolean => /^(js|javascript)$/i.test(label);

// ---- What reads as code

let atoms = 0;
/** Java's possessive repeat: what matched stays matched, so that a long line of the same characters is gone through once. */
const whole = (pattern: string): string => `(?=(?<a${++atoms}>${pattern}))\\k<a${atoms}>`;
// Each use has a group name of its own.
const blanks = (): string => whole("[ \\t]*"), blanks1 = (): string => whole("[ \\t]+"), name = (): string => whole("[\\w$]+");
/** Java's $: before a line end that ends the text, too. */
const AT_END = `(?=(?:\\r\\n|[${LINE_ENDS}])?$)`;

/** What comes before a name that is called on its own: `call.api` is a field, `[...api` isn't. */
const ALONE = "(?<![\\w$])(?<!(?<!\\.\\.)\\.)";
/**
 * A call that does something when it runs: of a method in api.d.ts, the text the model gets (the user's own project may have another "api"), or of a saved
 * function, but not of a function that is itself called fn.
 */
const CALLED = `(?:api\\.(?:${shipped().methods().join("|")})|fn\\.(?!(?:apply|call|bind|toString)\\()\\w+)\\(`;
const CALL = new RegExp(ALONE + CALLED), CALL_FROM = new RegExp(ALONE + CALLED, "g");
/** Labels of blocks that are about something else; `c` is also C++ and C#. Any other label may be the model's word for code it meant to run. */
const OTHER_LANGUAGES = new Set(("python py python3 java kotlin kt go golang rust rs c h cpp cc cxx csharp cs ruby rb php swift scala dart lua perl r elixir " +
  "erlang haskell clojure groovy zig julia objc diff patch json jsonc json5 jsonl yaml yml toml ini xml html svg css scss less sql graphql proto csv md " +
  "markdown hook").split(" "));

/** Spec 083: a line that starts like code calling the api, such as `const r = api.readFile(...)`. Each blank belongs to one part only (spec 160). */
const ASSIGNS = /^[ \t]*(?:const|let|var)[ \t]+(?![ \t])[\w$[\]{}, ]+=/;
const CALLS = new RegExp(`^${blanks()}(?:(?:await${blanks1()})?${CALLED}|JSON\\.parse\\(${blanks()}${CALLED})`);
const LINE_END = new RegExp(`[${LINE_ENDS}]`, "g");
function isCode(line: string): boolean {
  const m = ASSIGNS.exec(line);
  if (m === null) return CALLS.test(line);
  LINE_END.lastIndex = CALL_FROM.lastIndex = m[0].length;
  const end = LINE_END.exec(line)?.index ?? line.length, call = CALL_FROM.exec(line);
  return call !== null && call.index < end;
}
/** A line that starts like a declaration, a control statement, a comment or a saved function; "let me look" and "for example" don't. */
const CODE_START = new RegExp(`^${blanks()}(?://|/\\*|(?:const|let|var)${blanks1()}(?:${name()}${blanks()}(?:=(?!=)|;|${AT_END})|[{\\[])`
  + `|(?:async${blanks1()})?function\\b${blanks()}${whole("\\*?")}${blanks()}${whole("[\\w$]*")}${blanks()}\\(`
  + `|class${blanks1()}${name()}${blanks()}(?:extends${blanks1()}${whole("[\\w$.]+")}${blanks()})?\\{`
  + `|(?:if|while|switch|for(?:${blanks1()}await)?)${blanks()}\\(|(?:try|do)${blanks()}\\{|(?:await${blanks1()})?fn\\.)`);
const startsCode = (line: string): boolean => isCode(line) || CODE_START.test(line);

/** Words and the marks of plain sentences, after a list or heading mark; no operators, braces or semicolon. */
const WORDS = new RegExp(`^${whole(`(?:${whole("[#>*_\\-]+")}${blanks()}|${whole("\\d+")}[.)]${blanks1()})?`)}${whole("[*_]*")}`
  + `\\p{L}[\\p{L}\\p{M}\\p{N} \\t.,:!?'"’‘“”()\\[\\]\\/%*_#@…–—\\-]*$`, "u");
/** Marks that make a line of words code: a call, a comment or an address, a decrement. */
const CODE_MARK = new RegExp(`[\\w)\\]'"]\\(|^${whole("[^ \\t\\n\\x0b\\f\\r]+")}${blanks()}\\(|//|/\\*|\\w--|--\\w`);
const KEYWORD = new RegExp("^(?:async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|export|finally|for|function|if|import|let|" +
  "new|return|switch|throw|try|typeof|var|void|while|with|yield)\\b(?!\\p{Mn})", "u");
const INLINE_CODE = /`[^`]*`/g, CLOSING = /^[ \t]{0,3}(?:`{3,}|~{3,})$/;

/** Whether a stripped line reads as text: at least two words, with code only in backticks. */
function readsAsWords(line: string): boolean {
  if (line.includes("${")) return false;
  const said = line.replace(INLINE_CODE, "code");
  let words = 0;
  for (const [w] of said.matchAll(/[^ \t]+/g)) if (/\p{L}/u.test(w) && ++words > 1) break;
  return words > 1 && WORDS.test(said) && !CODE_MARK.test(said) && !KEYWORD.test(said);
}
/** Whether a line calls the api or a saved function, other than in a comment or, unless it starts like code, in backticks. */
function* calls(text: string): Generator<void, boolean> {
  let comment = false, i = 0;
  for (const raw of lines(text)) {
    if (due(i++)) yield;
    let line = strip(raw);
    comment ||= line.startsWith("/*");
    if (comment) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      comment = false;
      line = strip(line.slice(end + 2));
    }
    if (!line.startsWith("//") && CALL.test(line.includes("${") || startsCode(line) ? line : line.replace(INLINE_CODE, " "))) return true;
  }
  return false;
}

// ---- Code that isn't in a js block

/** Without the white space at its end alone. */
const stripTrailing = (s: string): string => strip("." + s).slice(1);
/** What is above a bare closing fence on the last line with text, when the reply has no other fence; else null. */
function beforeOnlyFence(reply: string): string | null {
  const text = stripTrailing(reply), last = text.lastIndexOf("\n") + 1, above = text.slice(0, last);
  return CLOSING.test(text.slice(last)) && !above.includes("```") && !above.includes("~~~") ? above : null;
}
/**
 * Code that ends with a bare closing fence and has no other: it lacks only its opening line. Narrow on purpose, since a reminder costs one request and a wrong
 * guess runs something. Above the code there may be only lines that read as words, or a lone js: a statement there would be left out and the rest would run
 * without it.
 */
function* withoutOpening(reply: string): Generator<void, Found | null> {
  const above = beforeOnlyFence(reply);
  if (above === null) return null;
  let from = 0, i = 0;
  while (from < above.length) {
    if (due(i++)) yield;
    const end = above.indexOf("\n", from), line = strip(above.slice(from, end));
    if (startsCode(line)) break;
    if (line !== "" && !readsAsWords(line) && !runs(line)) return null;
    from = end + 1;
  }
  const code = stripTrailing(above.slice(from));
  return (yield* calls(code)) ? { code, ignored: 0, fenceMissing: true } : null;
}

const OUTSIDE = "code outside a code block", LABEL = new RegExp(`^${whole("[{.]*")}(?<word>${whole("\\w*")})[^${LINE_ENDS}]*$`);
/** A label's first word: `js` of `js:a.js` and `{.js}`. */
const labelOf = (info: string): string => LABEL.exec(info.toLowerCase())?.groups!["word"] ?? info;
/** Whether the line's only fence is at its end, as in "api.tools()```". */
function endsWithFence(line: string): boolean {
  const at = line.indexOf("```");
  return at >= 0 && /^`+$/.test(line.slice(at));
}
/**
 * Spec 083: why a reply with nothing to run looks like it meant to run code, or null when it doesn't: a call in a block that isn't marked as another language,
 * or outside the blocks a line that starts like code calling the api. A bare fence that closes no block may be the end of code that lost its opening line, so
 * then any call outside counts.
 */
export const unrun = (reply: string | null): Promise<string | null> => inSlices((function* () {
  if (reply === null || (yield* finding(reply)) !== null) return null;
  const outside: string[] = [];
  let from = 0, i = 0, stray = false;
  for (let b = yield* block(reply, 0, Infinity); b; b = yield* block(reply, b.end, Infinity)) {
    if (due(i++)) yield;
    outside.push(reply.slice(from, b.start));
    stray ||= nothing(b.rest);
    if (!OTHER_LANGUAGES.has(labelOf(b.info))) {
      if (yield* calls(b.rest)) return "a code block with code on its opening line";
      if (yield* calls(b.body ?? ""))
        return b.info === "" ? "a code block with no js label" : runs(b.info) ? "a js block indented too far" : `a code block marked ${b.info}, not js`;
    }
    from = b.end;
  }
  const text = outside.join("") + reply.slice(from);
  for (const line of lines(text)) {
    if (due(i++)) yield;
    if (isCode(line)) return OUTSIDE;
    stray ||= endsWithFence(stripTrailing(line));
  }
  return stray && (yield* calls(text)) ? OUTSIDE : null;
})());
