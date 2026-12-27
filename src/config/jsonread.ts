// JSON as the settings and themes need it, with the texts of the original's Jackson: a number keeps whether it was written
// as a whole one (5 is a bigint here, 5.0 a number), keys keep their order, the later of two equal keys counts, text after
// the value is ignored, and a refusal is worded as before.

export type Node = null | boolean | string | bigint | number | Node[] | Obj;
export type Obj = Map<string, Node>;
export class JsonError extends Error {}

export const isObject = (n: Node | undefined): n is Obj => n instanceof Map;
export const isText = (n: Node | undefined): n is string => typeof n === "string";
export const isWhole = (n: Node | undefined): n is bigint => typeof n === "bigint";
export const isNumber = (n: Node | undefined): n is bigint | number => typeof n === "bigint" || typeof n === "number";

/** A whole number's low bits as Java's int or long, or a fraction cut off: 4294967297 is 1 as an int. */
export const asInt = (n: bigint | number): number => typeof n === "bigint" ? Number(BigInt.asIntN(32, n)) : Math.trunc(Math.min(Math.max(n, -(2 ** 31)), 2 ** 31 - 1));
export const asLong = (n: bigint): bigint => BigInt.asIntN(64, n);
export const fitsInt = (n: Node | undefined): n is bigint | number => isNumber(n) && n >= -(2 ** 31) && n <= 2 ** 31 - 1;

/** A double as Java writes it: 0.5, 5.0, 1.0E10. */
export function doubleText(d: number): string {
  if (!Number.isFinite(d)) return String(d);
  if (d === 0) return Object.is(d, -0) ? "-0.0" : "0.0";
  const abs = Math.abs(d), sign = d < 0 ? "-" : "", two = abs.toExponential(1);
  let text = abs.toExponential();
  // Java gives at least two digits, the nearest ones: 4.9E-324.
  if (!text.includes(".") && !two.includes(".0") && Number(two) === abs) text = two;
  const [m = "", e = ""] = text.split("e"), digits = m.replace(".", ""), exp = Number(e);
  if (abs < 1e-3 || abs >= 1e7) return `${sign}${m.includes(".") ? m : m + ".0"}E${exp}`;
  if (exp < 0) return `${sign}0.${"0".repeat(-exp - 1)}${digits}`;
  return `${sign}${digits.slice(0, exp + 1).padEnd(exp + 1, "0")}.${digits.slice(exp + 1) || "0"}`;
}
/** A plain value as text; nothing for a list or an object. */
export const asText = (n: Node): string => typeof n === "number" ? doubleText(n) : typeof n === "object" && n !== null ? "" : String(n);

const SHORT: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r" };
const quoted = (s: string): string =>
  `"${s.replace(/["\\\x00-\x1f]/g, c => SHORT[c] ?? "\\u" + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"))}"`;
const plainText = (n: Exclude<Node, Obj | Node[]>): string => isText(n) || typeof n === "number" && !Number.isFinite(n) ? quoted(asText(n)) : asText(n);

export function write(n: Node): string {
  if (Array.isArray(n)) return `[${n.map(write).join(",")}]`;
  if (isObject(n)) return `{${[...n].map(([k, v]) => `${quoted(k)}:${write(v)}`).join(",")}}`;
  return plainText(n);
}
/** Indented as the original writes a settings file: a line for each key, lists on one. */
export function writeIndented(n: Node, indent = ""): string {
  if (Array.isArray(n)) return n.length === 0 ? "[ ]" : `[ ${n.map(x => writeIndented(x, indent)).join(", ")} ]`;
  if (!isObject(n)) return plainText(n);
  if (n.size === 0) return "{ }";
  const deeper = indent + "  ";
  return `{\n${[...n].map(([k, v]) => `${deeper}${quoted(k)} : ${writeIndented(v, deeper)}`).join(",\n")}\n${indent}}`;
}

export const copy = (n: Node): Node => Array.isArray(n) ? n.map(copy) : isObject(n) ? copyObject(n) : n;
export const copyObject = (o: Obj): Obj => new Map([...o].map(([k, v]) => [k, copy(v)]));

/** A JavaScript value as a node; a number without a fraction counts as written whole. */
export function from(v: unknown): Node {
  if (v === null || typeof v === "string" || typeof v === "boolean" || typeof v === "bigint") return v;
  if (typeof v === "number") return Number.isSafeInteger(v) ? BigInt(v) : v;
  if (Array.isArray(v)) return v.map(from);
  if (typeof v !== "object") throw new TypeError("not JSON: " + typeof v);
  return new Map(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, from(x)]));
}

const LISTED = "(JSON String, Number, Array, Object or token 'null', 'true' or 'false')";
const MAX_DEPTH = 1000, MAX_DIGITS = 1000, MAX_NAME = 50_000, MAX_TOKEN = 256;
const isControl = (c: number): boolean => c < 0x20 || c >= 0x7f && c < 0xa0;
const NAME_START = /^[\p{L}\p{Nl}\p{Sc}\p{Pc}]$/u, NAME_PART = /^[\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Nd}\p{Mc}\p{Mn}\p{Cf}\x00-\x08\x0e-\x1b\x7f-\x9f]$/u;
const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "/": "/", "\\": "\\" };
const hex = (c: number): string => "0x" + c.toString(16);
const describe = (c: number): string => isControl(c) ? `(CTRL-CHAR, code ${c})` : `'${String.fromCharCode(c)}' (code ${c}${c > 255 ? " / " + hex(c) : ""})`;

/** Reads JSON text; throws JsonError with a short message on bad input. */
export function parse(text: string): Node {
  if (/^[ \t\r\n]*$/.test(text)) throw new JsonError("empty JSON");
  return new Reader(text).root();
}

type Scope = { readonly what: "root" | "Array" | "Object"; readonly close: string; readonly row: number; readonly column: number };
class Reader {
  readonly #text: string;
  #at = 0; #row = 1; #rowStart = 0;
  readonly #scopes: Scope[] = [{ what: "root", close: "", row: 1, column: 0 }];
  constructor(text: string) { this.#text = text; }

  root(): Node { return this.#value(this.#next(() => "")); }

  #fail(what: string): never { throw new JsonError("invalid JSON: " + what); }
  #unexpected(c: number, why: string, where = ""): never { this.#fail(`Unexpected character (${describe(c)})${where}: ${why}`); }
  #end(where: string): never { this.#fail("Unexpected end-of-input" + where); }
  /** The next character, or the end of the text, which ends the reading with `where`. */
  #read(where: string): number { return this.#at < this.#text.length ? this.#text.charCodeAt(this.#at++) : this.#end(where); }
  get #scope(): Scope { return this.#scopes.at(-1)!; }
  #opened(s: Scope): string { return `[Source: REDACTED (\`StreamReadFeature.INCLUDE_SOURCE_IN_LOCATION\` disabled); line: ${s.row}, column: ${s.column}]`; }

  /** The first character that isn't white space. */
  #next(where: () => string): number {
    for (;;) {
      if (this.#at >= this.#text.length) this.#end(where());
      const c = this.#text.charCodeAt(this.#at++);
      if (c === 0x0a || c === 0x0d && this.#text[this.#at] !== "\n") { this.#row++; this.#rowStart = this.#at; }
      else if (c === 0x2f) this.#unexpected(c, "maybe a (non-standard) comment? (not recognized as one since Feature 'ALLOW_COMMENTS' not enabled for parser)");
      else if (c > 0x20) return c;
      else if (c !== 0x20 && c !== 0x09 && c !== 0x0d) this.#fail(`Illegal character (${describe(c)}): only regular white space (\\r, \\n, \\t) is allowed between tokens`
        + (c === 0x1e ? " (consider enabling `JsonReadFeature.ALLOW_RS_CONTROL_CHAR` to allow use of Record Separators (\\u001E))" : ""));
    }
  }
  #between = (): string => ` within/between ${this.#scope.what} entries`;
  #unclosed = (): string => `: expected close marker for ${this.#scope.what} (start marker at ${this.#opened(this.#scope)})`;

  #open(what: "Array" | "Object"): void {
    this.#scopes.push({ what, close: what === "Array" ? "]" : "}", row: this.#row, column: this.#at - this.#rowStart });
    const depth = this.#scopes.length - 1;
    if (depth > MAX_DEPTH) this.#fail(`Document nesting depth (${depth}) exceeds the maximum allowed (${MAX_DEPTH}, from \`StreamReadConstraints.getMaxNestingDepth()\`)`);
  }
  /** The first character of the next entry, or null after the close marker. */
  #entry(first: boolean): number | null {
    const c = this.#next(this.#unclosed), s = String.fromCharCode(c), scope = this.#scope;
    if (s === "]" || s === "}") {
      if (scope.what === "root") this.#fail(`Unexpected close marker '${s}': no open ${s === "}" ? "Object" : "Array"} to close`);
      if (s !== scope.close) this.#fail(`Unexpected close marker '${s}': expected '${scope.close}' (for ${scope.what} starting at ${this.#opened(scope)})`);
      this.#scopes.pop();
      return null;
    }
    if (first) return c;
    if (s !== ",") this.#unexpected(c, `was expecting comma to separate ${scope.what} entries`);
    return this.#next(this.#between);
  }
  #object(): Obj {
    const out: Obj = new Map();
    this.#open("Object");
    for (let c = this.#entry(true); c !== null; c = this.#entry(false)) {
      if (c !== 0x22) this.#unexpected(c, "was expecting double-quote to start field name");
      const name = this.#string(true), colon = this.#next(this.#between);
      if (name.length > MAX_NAME) this.#fail(`Name length (${name.length}) exceeds the maximum allowed (${MAX_NAME}, from \`StreamReadConstraints.getMaxNameLength()\`)`);
      if (colon !== 0x3a) this.#unexpected(colon, "was expecting a colon to separate field name and value");
      out.set(name, this.#value(this.#next(this.#between)));
    }
    return out;
  }
  #array(): Node[] {
    const out: Node[] = [];
    this.#open("Array");
    for (let c = this.#entry(true); c !== null; c = this.#entry(false)) {
      if (c === 0x7d) this.#unexpected(c, "expected a value");
      out.push(this.#value(c));
    }
    return out;
  }
  #value(c: number): Node {
    switch (String.fromCharCode(c)) {
      case '"': return this.#string(false);
      case "{": return this.#object();
      case "[": return this.#array();
      case "t": return this.#word("true", 1, true);
      case "f": return this.#word("false", 1, false);
      case "n": return this.#word("null", 1, null);
      case "}": case "]": if (this.#scope.what === "root") { this.#at--; this.#entry(true); } break;
      case "N": this.#notStandard("NaN", 1); break;
      case "I": this.#notStandard("Infinity", 1); break;
      case "+": return this.#badNumber(this.#read(" in a Number value"), false);
      case "-": case "0": case "1": case "2": case "3": case "4": case "5": case "6": case "7": case "8": case "9": return this.#number(c);
    }
    if (NAME_START.test(String.fromCharCode(c))) this.#badWord(String.fromCharCode(c));
    this.#unexpected(c, "expected a valid value " + LISTED);
  }

  #string(name: boolean): string {
    const field = " in field name";
    let out = "";
    for (;;) {
      const c = this.#read(name ? field : ": was expecting closing quote for a string value");
      if (c === 0x22) return out;
      if (c < 0x20) this.#fail(`Illegal unquoted character (${describe(c)}): has to be escaped using backslash to be included in ${name ? "name" : "string value"}`);
      if (c !== 0x5c) { out += String.fromCharCode(c); continue; }
      const s = this.#escaped(), unit = s.charCodeAt(0);
      out += s;
      // Only names: a value keeps half a pair.
      if (!name || unit < 0xd800 || unit > 0xdfff) continue;
      if (unit >= 0xdc00) this.#fail(`Unexpected low surrogate${field}: ${hex(unit)}`);
      const then = this.#read(field);
      if (then !== 0x5c) this.#fail(`Broken surrogate pair${field}: expected '\\' to start low surrogate, got ${hex(then)}`);
      const low = this.#escaped(), l = low.charCodeAt(0);
      if (l < 0xdc00 || l > 0xdfff) this.#fail(`Broken surrogate pair${field}: expected low surrogate, got 0x${l.toString(16).toUpperCase().padStart(4, "0")}`);
      out += low;
    }
  }
  #escaped(): string {
    const where = " in character escape sequence", c = this.#read(where), s = String.fromCharCode(c), known = Object.hasOwn(ESCAPES, s) ? ESCAPES[s] : undefined;
    if (known !== undefined) return known;
    if (s !== "u") this.#fail("Unrecognized character escape " + describe(c));
    let digits = "";
    while (digits.length < 4) {
      const d = this.#read(where), t = String.fromCharCode(d);
      if (!/^[0-9a-f]$/i.test(t)) this.#unexpected(d, "expected a hex-digit for character escape sequence");
      digits += t;
    }
    return String.fromCharCode(parseInt(digits, 16));
  }

  /** The rest of a word of which `have` characters are read. */
  #word<T>(word: string, have: number, value: T): T {
    for (let i = have; i < word.length; i++, this.#at++) if (this.#text[this.#at] !== word[i]) this.#badWord(word.slice(0, i));
    if (NAME_PART.test(this.#text[this.#at] ?? "") && this.#text[this.#at]! >= "0") this.#badWord(word);
    return value;
  }
  #badWord(start: string): never {
    let s = start;
    for (; NAME_PART.test(this.#text[this.#at] ?? ""); this.#at++) {
      s += this.#text[this.#at];
      if (s.length >= MAX_TOKEN) { s += "..."; break; }
    }
    this.#fail(`Unrecognized token '${s}': was expecting ${LISTED}`);
  }
  #notStandard(word: string, have: number): never {
    this.#word(word, have, null);
    this.#fail(`Non-standard token '${word}': enable \`JsonReadFeature.ALLOW_NON_NUMERIC_NUMBERS\` to allow`);
  }
  /** After a sign, a character that starts no number. */
  #badNumber(first: number, negative: boolean): never {
    const sign = negative ? "-" : "+", where = " in numeric value";
    let c = first;
    if (c === 0x49) {
      c = this.#read(" in a Number value");
      if (c === 0x4e) this.#notStandard(sign + "INF", 3);
      if (c === 0x6e) this.#notStandard(sign + "Infinity", 3);
    }
    if (!negative) this.#unexpected(0x2b, "JSON spec does not allow numbers to have plus signs: enable `JsonReadFeature.ALLOW_LEADING_PLUS_SIGN_FOR_NUMBERS` to allow", where);
    this.#unexpected(c, "expected digit (0-9) to follow minus sign, for valid numeric value", where);
  }
  #number(first: number): Node {
    const start = this.#at - 1, isDigit = (i: number): boolean => { const c = this.#text.charCodeAt(i); return c >= 0x30 && c <= 0x39; };
    const digits = (): number => { const from = this.#at; while (isDigit(this.#at)) this.#at++; return this.#at - from; };
    let c = first, length = 1;
    if (c === 0x2d) {
      c = this.#read("No digit following sign");
      if (c === 0x2e) this.#unexpected(c, "expected a valid value " + LISTED);
      if (c < 0x30 || c > 0x39) this.#badNumber(c, true);
    }
    if (c === 0x30 && isDigit(this.#at)) this.#fail("Invalid numeric value: Leading zeroes not allowed");
    length += digits();
    let whole = true;
    if (this.#text[this.#at] === ".") {
      whole = false;
      this.#at++;
      const n = digits();
      if (n === 0) this.#unexpected(this.#at < this.#text.length ? this.#text.charCodeAt(this.#at) : 0x2e, "Decimal point not followed by a digit", " in numeric value");
      length += n;
    }
    if (/^[eE]$/.test(this.#text[this.#at] ?? "")) {
      const missing = "expected a digit for number exponent";
      whole = false;
      this.#at++;
      let sign = this.#read(missing);
      if (sign === 0x2b || sign === 0x2d) sign = this.#read(missing);
      this.#at--;
      const n = digits();
      if (n === 0) this.#unexpected(sign, "Exponent indicator not followed by a digit", " in numeric value");
      length += n;
    }
    const after = this.#text.charCodeAt(this.#at);
    if (this.#scope.what === "root" && this.#at < this.#text.length && !/^[ \t\r\n]$/.test(this.#text[this.#at]!)) this.#unexpected(after, "Expected space separating root-level values");
    if (length > MAX_DIGITS) this.#fail(`Number value length (${length}) exceeds the maximum allowed (${MAX_DIGITS}, from \`StreamReadConstraints.getMaxNumberLength()\`)`);
    const text = this.#text.slice(start, this.#at);
    return whole ? BigInt(text) : Number(text);
  }
}
