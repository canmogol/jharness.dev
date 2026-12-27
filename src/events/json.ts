// JSON as Jackson reads and writes it, which wrote 0.0.4's logs and saved files and reads them.
//
// Unlike JSON.parse, Jackson ignores text after the first value, refuses more than 1000 levels and has its own messages. Unlike
// JSON.stringify, it writes a double as Java does (1.0E7), a control character in capitals (\u001B), and a lone surrogate as it
// is. Three checks of Jackson's are left out, as nothing depends on them: numbers over 1000 digits, names over 50,000 characters
// and strings over 20 million.
import { atOnce, CHUNK, chunkEnd, inSlices, STEP } from "./slices.ts";

/** A JSON object. */
export type Fields = Record<string, unknown>;
/** The text isn't the JSON that was asked for; the message is shown to people and models. */
export class JsonError extends Error {}

const MAX_DEPTH = 1000;
const tooDeep = (depth: number): never => {
  throw new JsonError(`invalid JSON: Document nesting depth (${depth}) exceeds the maximum allowed (${MAX_DEPTH}, from \`StreamReadConstraints.getMaxNestingDepth()\`)`);
};
/** Whether v has more than `left` levels; stops there, so that no text can use up the stack. */
function deeper(v: unknown, left: number): boolean {
  if (typeof v !== "object" || v === null) return false;
  if (left === 0) return true;
  for (const k in v) if (deeper((v as Fields)[k], left - 1)) return true;
  return false;
}

/** The first JSON value in a text. Numbers become doubles: where a number's text matters, use `parseExact`. */
export function parse(text: string): unknown {
  let v: unknown;
  // An escaped surrogate may stand in a name, where Jackson wants a pair.
  if (/\\u[dD][89a-fA-F]/.test(text)) return plain(parseExact(text));
  try { v = JSON.parse(text); }
  catch { return plain(parseExact(text)); }
  if (text.length > MAX_DEPTH && deeper(v, MAX_DEPTH)) tooDeep(MAX_DEPTH + 1);
  return v;
}
export const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
/** The first JSON value in a text, which must be an object. */
export function parseObject(text: string): Fields {
  const v = parse(text);
  if (!isObject(v)) throw new JsonError("expected a JSON object");
  return v;
}

/** A number as Jackson writes it back. */
export class Num {
  constructor(readonly text: string, readonly integral: boolean) {}
}
/** A value that keeps what a plain one loses: a number's text and the order of names that look like numbers. */
export type Exact = null | boolean | string | Num | Exact[] | Map<string, Exact>;

export function plain(v: Exact): unknown {
  if (v instanceof Num) return Number(v.text.replaceAll('"', ""));
  if (Array.isArray(v)) return v.map(plain);
  // fromEntries defines each name, also __proto__.
  return v instanceof Map ? Object.fromEntries(Array.from(v, ([k, x]) => [k, plain(x)])) : v;
}
/** As `plain`, with pauses. */
export function* plainly(v: Exact): Generator<void, unknown> {
  let steps = 0;
  function* of(x: Exact): Generator<void, unknown> {
    if (!Array.isArray(x) && !(x instanceof Map)) return plain(x);
    const list: unknown[] = [], object: Fields = {};
    for (const [k, y] of x.entries()) {
      if (++steps % STEP === 0) yield;
      const z = Array.isArray(y) || y instanceof Map ? yield* of(y) : plain(y);
      if (Array.isArray(x)) list.push(z);
      // Assigned, it would be the object's prototype.
      else if (k === "__proto__") Object.defineProperty(object, k, { value: z, enumerable: true, configurable: true, writable: true });
      else object[k as string] = z;
    }
    return Array.isArray(x) ? list : object;
  }
  return yield* of(v);
}
/** As `parse`, for a text that may be large: in slices, so that the prompt stays live. */
export async function parseInSlices(text: string, signal?: AbortSignal): Promise<unknown> {
  if (text.length <= CHUNK) return parse(text);
  return inSlices((function* () { return yield* plainly(yield* parsing(text)); })(), signal);
}
/** A deep copy of a JSON value without its undefined fields. */
export function copy(v: unknown): unknown {
  if (typeof v !== "object" || v === null || v instanceof Num) return v;
  if (Array.isArray(v)) return v.map(copy);
  return Object.fromEntries((v instanceof Map ? [...v] : Object.entries(v)).filter(([, x]) => x !== undefined).map(([k, x]) => [k, copy(x)]));
}

/** A double as Java's Double.toString gives it; JSON has no NaN or infinity, which Jackson writes as strings. */
export function double(v: number): string {
  if (!Number.isFinite(v)) return `"${v}"`;
  if (v === 0) return Object.is(v, -0) ? "-0.0" : "0.0";
  const a = Math.abs(v);
  if (a >= 1e-3 && a < 1e7) return Number.isInteger(v) ? v + ".0" : String(v);
  const s = v.toExponential(), [digits, e] = (s.includes(".") ? s : v.toExponential(1)).split("e");
  return `${digits}E${Number(e)}`;
}
// A whole number is written as one up to where JSON.stringify starts to use an exponent.
const number = (v: number): string => Number.isInteger(v) && Math.abs(v) < 1e21 ? String(v) : double(v);

const SHORT: Record<string, string> = { "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r", '"': '\\"', "\\": "\\\\" };
/** The control characters that JSON.stringify writes with a letter, which it takes from abcdef and Jackson from ABCDEF; found again in its text after an even number of `\\`. */
const LETTERS = [0x0b, 0x0e, 0x0f, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f].map(c => {
  const hex = c.toString(16).padStart(4, "0");
  return { char: String.fromCharCode(c), written: new RegExp(`(?<!\\\\)((?:\\\\\\\\)*\\\\u)${hex}`, "g"), as: "$1" + hex.toUpperCase() };
});
function quote(s: string): string {
  if (!s.isWellFormed()) return `"${s.replace(/["\\\0-\x1f]/g, c => SHORT[c] ?? "\\u" + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"))}"`;
  let text = JSON.stringify(s);
  // Without a function for each: a reply may hold millions of them.
  if (/[\x0b\x0e\x0f\x1a-\x1f]/.test(s)) for (const { char, written, as } of LETTERS) if (s.includes(char)) text = text.replace(written, as);
  return text;
}

/** JSON text; a field that is undefined is left out. */
export function write(v: unknown): string {
  if (typeof v === "string") return quote(v);
  if (typeof v === "number") return number(v);
  if (typeof v === "boolean" || typeof v === "bigint") return String(v);
  if (v === null || v === undefined) return "null";
  if (v instanceof Num) return v.text;
  if (Array.isArray(v)) return `[${v.map(write).join(",")}]`;
  if (typeof v !== "object") throw new TypeError(`a ${typeof v} isn't JSON`);
  let out = "";
  for (const [k, x] of v instanceof Map ? v as Map<string, unknown> : Object.entries(v))
    if (x !== undefined) out += `${out && ","}${quote(k)}:${write(x)}`;
  return `{${out}}`;
}
/** As `write`, for a large value: the text in parts, none of which ends inside a character, with a pause between them. */
export function* writing(v: unknown): Generator<void, string[]> {
  const parts: string[] = [];
  let part = "", steps = 0;
  /** Adds text; says whether it is time to pause. */
  const add = (s: string): boolean => {
    part += s;
    if (part.length < CHUNK && ++steps < STEP) return false;
    parts.push(part);
    part = "";
    steps = 0;
    return true;
  };
  function* put(x: unknown): Generator<void, void> {
    if (typeof x === "string") {
      if (add('"')) yield;
      for (let at = 0; at < x.length;) {
        const end = chunkEnd(x, at);
        if (add(quote(x.slice(at, end)).slice(1, -1))) yield;
        at = end;
      }
      if (add('"')) yield;
      return;
    }
    const list = Array.isArray(x);
    let first = true;
    if (add(list ? "[" : "{")) yield;
    for (const [k, y] of list ? x.entries() : x instanceof Map ? x as Map<string, unknown> : Object.entries(x as Fields)) {
      if (y === undefined && !list) continue;
      if (add((first ? "" : ",") + (list ? "" : quote(k as string) + ":"))) yield;
      first = false;
      if (small(y)) { if (add(write(y))) yield; } else yield* put(y);
    }
    if (add(list ? "]" : "}")) yield;
  }
  if (small(v)) return [write(v)];
  yield* put(v);
  parts.push(part);
  return parts;
}
const small = (v: unknown): boolean => typeof v === "string" ? v.length < CHUNK : typeof v !== "object" || v === null || v instanceof Num;

/** As String.getBytes(UTF_8): a lone surrogate is a question mark. */
export const utf8 = (s: string): Buffer => Buffer.from(s.isWellFormed() ? s : s.replace(/\p{Surrogate}/gu, "?"));
/** How many bytes that gives. */
export const utf8Length = (s: string): number => s.isWellFormed() ? Buffer.byteLength(s) : utf8(s).length;

const VALUES = "(JSON String, Number, Array, Object or token 'null', 'true' or 'false')";
/** As Character.isJavaIdentifierStart and isJavaIdentifierPart, for one UTF-16 unit. */
const START = /^[\p{L}\p{Nl}\p{Sc}\p{Pc}]$/u, PART = /^[\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Mn}\p{Mc}\p{Nd}\p{Cf}\0-\x08\x0e-\x1b\x7f-\x9f]$/u;
/** What next() passes over; a pattern takes a tenth of the time of a loop where megabytes of it come. */
const SPACE = /[ \n\r\t]*/y;
/** The longest name that is read character by character, as one with escaped surrogates is, in one go; Jackson reads none over 50,000. */
const MAX_SLOW_NAME = 80_000;
const NUMBER = /-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/y;

/** The first JSON value in a text, by Jackson's rules and with its messages (ReaderBasedJsonParser 2.23). */
export const parseExact = (text: string): Exact => atOnce(parsing(text));
/** The same for a large text, with pauses. */
export function* parsing(text: string): Generator<void, Exact> {
  let i = 0, paused = 0, steps = 0;
  const due = (): boolean => {
    if (i - paused < CHUNK && ++steps < STEP) return false;
    paused = i;
    steps = 0;
    return true;
  };
  const n = text.length;
  const fail = (m: string): never => { throw new JsonError("invalid JSON: " + m); };
  const eof = (m: string): never => fail("Unexpected end-of-input" + m);
  const show = (c: string): string => {
    const x = c.charCodeAt(0);
    return x < 32 || x > 126 && x < 160 ? `(CTRL-CHAR, code ${x})` : x > 255 ? `'${c}' (code ${x} / 0x${x.toString(16)})` : `'${c}' (code ${x})`;
  };
  const odd = (c: string, m: string): never => fail(`Unexpected character (${show(c)}): ${m}`);
  const inNumber = (c: string, m: string): never => fail(`Unexpected character (${show(c)}) in numeric value: ${m}`);

  /** The next character that isn't white space, or "" at the end. */
  function next(): string {
    for (;;) {
      const c = text[i++];
      if (c === undefined) return "";
      if (c > " ") return c === "/" ? odd(c, "maybe a (non-standard) comment? (not recognized as one since Feature 'ALLOW_COMMENTS' not enabled for parser)") : c;
      if (c === " " || c === "\n" || c === "\r" || c === "\t") {
        const after = text[i];
        if (after !== undefined && after <= " ") { SPACE.lastIndex = i; SPACE.exec(text); i = SPACE.lastIndex; }
      } else
        fail(`Illegal character (${show(c)}): only regular white space (\\r, \\n, \\t) is allowed between tokens${
          c === "\x1e" ? " (consider enabling `JsonReadFeature.ALLOW_RS_CONTROL_CHAR` to allow use of Record Separators (\\u001E))" : ""}`);
    }
  }
  /** Where the bracket at `at` stands, for a message. */
  function place(at: number): string {
    const lines = text.slice(0, at).split(/\r\n|\r|\n/);
    return `[Source: REDACTED (\`StreamReadFeature.INCLUDE_SOURCE_IN_LOCATION\` disabled); line: ${lines.length}, column: ${lines.at(-1)!.length + 1}]`;
  }
  /** The next quote at or after i; kept, so that a long text isn't searched again for each part. */
  let quoteAt = -1;
  /** Whether the string that is being read goes on after its last part. */
  let open = false;
  /** A string after its first quote, or its next part when it is long. `name` is set for a field's name. */
  function part(name: boolean): string {
    const from = i, limit = Math.min(n, from + CHUNK);
    let end = limit;
    open = true;
    for (; ; quoteAt++) {
      if (quoteAt < i || text[quoteAt] !== '"') quoteAt = text.indexOf('"', Math.max(i, quoteAt));
      if (quoteAt < 0) quoteAt = n;
      if (quoteAt >= limit) break;
      if (escapes(from, quoteAt)) continue;
      end = quoteAt;
      open = false;
      break;
    }
    if (open && limit === n) return slowly(name);
    if (open) {
      // Not inside an escape, the longest of which is \\u and four digits.
      const last = text.slice(limit - 6, limit).lastIndexOf("\\") + limit - 6;
      if (last >= limit - 6 && escapes(from, last + 1) && last + (text[last + 1] === "u" ? 6 : 2) > limit) end = last;
    }
    const s = text.slice(from, end);
    if (/[\0-\x1f]/.test(s) || name && /\\u[dD][89a-fA-F]/.test(s)) return slowly(name);
    let v = s;
    if (s.includes("\\")) try { v = JSON.parse(`"${s}"`) as string; } catch { return slowly(name); }
    i = open ? end : end + 1;
    return v;
  }
  /** Whether what stands at `at` is escaped by the backslash before it. */
  function escapes(from: number, at: number): boolean {
    let b = at;
    while (b > from && text[b - 1] === "\\") b--;
    return (at - b) % 2 === 1;
  }
  /** The rest of a long string. */
  function* rest(first: string, name: boolean): Generator<void, string> {
    const parts = [first];
    while (open) { yield; parts.push(part(name)); }
    return parts.join("");
  }
  /** Character by character to its end, to find what is wrong with it. */
  function slowly(name: boolean): string {
    let out = "";
    open = false;
    for (;;) {
      let c = text[i++];
      if (c === undefined) return eof(name ? " in field name" : ": was expecting closing quote for a string value");
      if (c === '"') return out;
      if (c < " ") fail(`Illegal unquoted character (${show(c)}): has to be escaped using backslash to be included in ${name ? "name" : "string value"}`);
      if (c === "\\") {
        c = escape();
        if (name && c >= "\ud800" && c <= "\udfff") {
          const hex = (x: string): string => x.charCodeAt(0).toString(16);
          if (c >= "\udc00") fail("Unexpected low surrogate in field name: 0x" + hex(c));
          const b = text[i];
          if (b === undefined) return eof(" in field name");
          if (b !== "\\") fail("Broken surrogate pair in field name: expected '\\' to start low surrogate, got 0x" + hex(b));
          i++;
          const low = escape();
          if (low < "\udc00" || low > "\udfff") fail("Broken surrogate pair in field name: expected low surrogate, got 0x" + hex(low).toUpperCase().padStart(4, "0"));
          c += low;
        }
      }
      out += c;
      if (name && out.length > MAX_SLOW_NAME) fail(`a name with escaped surrogates is over ${MAX_SLOW_NAME} characters`);
    }
  }
  function escape(): string {
    const c = text[i++] ?? eof(" in character escape sequence"), at = "btnfr\"/\\".indexOf(c);
    if (at >= 0) return "\b\t\n\f\r\"/\\"[at]!;
    if (c !== "u") fail("Unrecognized character escape " + show(c));
    const from = i;
    while (i < from + 4) {
      const h = text[i++] ?? eof(" in character escape sequence");
      if (!/[0-9a-fA-F]/.test(h)) odd(h, "expected a hex-digit for character escape sequence");
    }
    return String.fromCharCode(parseInt(text.slice(from, i), 16));
  }
  /** The rest of what looks like a word, for a message. */
  function word(start: string): never {
    let s = start;
    while (i < n && PART.test(text[i]!)) {
      s += text[i++];
      if (s.length >= 256) { s += "..."; break; }
    }
    return fail(`Unrecognized token '${s}': was expecting ${VALUES}`);
  }
  /** Reads the rest of a word of which `have` characters are read. */
  function match(whole: string, have: number): void {
    for (let k = have; k < whole.length; k++, i++) if (text[i] !== whole[k]) word(whole.slice(0, k));
    const c = text[i];
    if (c !== undefined && c >= "0" && c !== "]" && c !== "}" && PART.test(c)) word(whole);
  }
  const strange = (word: string): never => fail(`Non-standard token '${word}': enable \`JsonReadFeature.ALLOW_NON_NUMERIC_NUMBERS\` to allow`);
  function oddValue(c: string): never {
    if (c === "N") { match("NaN", 1); strange("NaN"); }
    if (c === "I") { match("Infinity", 1); strange("Infinity"); }
    if (c === "+") badStart(text[i++] ?? eof(" in a Number value"), "+");
    return START.test(c) ? word(c) : odd(c, "expected a valid value " + VALUES);
  }
  /** A sign and then no digit. */
  function badStart(c: string, sign: "+" | "-"): never {
    if (c === "I") {
      c = text[i++] ?? eof(" in a Number value");
      const w = c === "N" ? sign + "INF" : c === "n" ? sign + "Infinity" : "";
      if (w !== "") { match(w, 3); strange(w); }
    }
    return sign === "+" ? inNumber("+", "JSON spec does not allow numbers to have plus signs: enable `JsonReadFeature.ALLOW_LEADING_PLUS_SIGN_FOR_NUMBERS` to allow")
      : inNumber(c, "expected digit (0-9) to follow minus sign, for valid numeric value");
  }
  /** A number whose first character is at i - 1. */
  function numeric(root: boolean): Num {
    const from = NUMBER.lastIndex = i - 1, m = NUMBER.exec(text);
    if (m === null) {
      const c = text[i++] ?? eof("No digit following sign");
      return c === "." ? oddValue(c) : badStart(c, "-");
    }
    i = from + m[0].length;
    const c = text[i];
    if (/^-?0$/.test(m[0]) && c !== undefined && c >= "0" && c <= "9") fail("Invalid numeric value: Leading zeroes not allowed");
    if (m[2] === undefined) {
      // The pattern stops before a point or an exponent without digits.
      if (c === "." && m[1] === undefined) inNumber(text[i + 1] ?? ".", "Decimal point not followed by a digit");
      if (c === "e" || c === "E") {
        const at = i + (/[+-]/.test(text[i + 1] ?? "") ? 2 : 1);
        inNumber(text[at] ?? eof("expected a digit for number exponent"), "Exponent indicator not followed by a digit");
      }
    }
    if (root && c !== undefined && !" \t\r\n".includes(c)) odd(c, "Expected space separating root-level values");
    const integral = m[1] === undefined && m[2] === undefined;
    return new Num(!integral ? double(Number(m[0])) : m[0] === "-0" ? "0" : m[0], integral);
  }
  /** A value that is read in one go, or undefined for a list, an object or a long string, whose start is then in `held`. */
  let held = "";
  function simple(c: string, depth: number): Exact | undefined {
    switch (c) {
      case '"': held = part(false); return open ? undefined : held;
      case "{": case "[": return depth === MAX_DEPTH ? tooDeep(depth + 1) : undefined;
      case "t": match("true", 1); return true;
      case "f": match("false", 1); return false;
      case "n": match("null", 1); return null;
      default: return c === "-" || c >= "0" && c <= "9" ? numeric(depth === 0) : oddValue(c);
    }
  }
  const more = (c: string, depth: number): Generator<void, Exact> => c === '"' ? rest(held, false) : c === "{" ? object(depth + 1) : array(depth + 1);
  const unclosed = (kind: string, from: number): never => eof(`: expected close marker for ${kind} (start marker at ${place(from)})`);
  const mismatch = (c: string, want: string, kind: string, from: number): never =>
    fail(`Unexpected close marker '${c}': expected '${want}' (for ${kind} starting at ${place(from)})`);
  function* array(depth: number): Generator<void, Exact> {
    const from = i - 1, out: Exact[] = [];
    for (;;) {
      if (due()) yield;
      let c = next() || unclosed("Array", from);
      if (c === "]") return out;
      if (c === "}") mismatch(c, "]", "Array", from);
      if (out.length > 0) {
        if (c !== ",") odd(c, "was expecting comma to separate Array entries");
        c = next() || eof(" within/between Array entries");
        if (c === "}") odd(c, "expected a value");
      }
      const v = simple(c, depth);
      out.push(v === undefined ? yield* more(c, depth) : v);
    }
  }
  function* object(depth: number): Generator<void, Exact> {
    const from = i - 1, out = new Map<string, Exact>();
    for (let first = true; ; first = false) {
      if (due()) yield;
      let c = next() || unclosed("Object", from);
      if (c === "}") return out;
      if (c === "]") mismatch(c, "}", "Object", from);
      if (!first) {
        if (c !== ",") odd(c, "was expecting comma to separate Object entries");
        c = next() || eof(" within/between Object entries");
      }
      if (c !== '"') odd(c, "was expecting double-quote to start field name");
      let name = part(true);
      if (open) name = yield* rest(name, true);
      c = next() || eof(" within/between Object entries");
      if (c !== ":") odd(c, "was expecting a colon to separate field name and value");
      c = next() || eof(" within/between Object entries");
      const v = simple(c, depth);
      out.set(name, v === undefined ? yield* more(c, depth) : v);
    }
  }
  const c = next();
  if (c === "") throw new JsonError("empty JSON");
  if (c === "]" || c === "}") fail(`Unexpected close marker '${c}': no open ${c === "}" ? "Object" : "Array"} to close`);
  const v = simple(c, 0);
  return v === undefined ? yield* more(c, 0) : v;
}
