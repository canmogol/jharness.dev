// The JSON of servers nobody vouches for: MCP servers and language servers. A message keeps its numbers' text and its names' order, as
// the model and the servers themselves get parts of it back; it is read, and cleaned of the server's secrets, in slices.
import { trim } from "../config/units.ts";
import { Num, parsing, type Exact } from "../events/json.ts";
import { CHUNK, chunkEnd, STEP } from "../events/slices.ts";
import { MASK, MIN_SECRET, redact, StreamRedactor } from "./streamredactor.ts";

/** A value, or undefined where there is none. */
export type Json = Exact | undefined;

// ---- Fields, read as the original's JSON library reads them: one that is missing or of another kind has a default ----

/** A field some levels down. */
export function at(v: Json, ...path: string[]): Json {
  for (const p of path) v = v instanceof Map ? v.get(p) : undefined;
  return v;
}
export const has = (v: Json, name: string): boolean => v instanceof Map && v.has(name);
/** The items of a list or the values of an object; none for anything else. */
export const items = (v: Json): Iterable<Exact> => Array.isArray(v) ? v : v instanceof Map ? v.values() : [];
/** Text, or a number or a boolean as text; "" for a list or an object. Without `otherwise` a null is "null". */
export function asText(v: Json, otherwise?: string): string {
  if (v === undefined) return otherwise ?? "";
  if (v === null) return otherwise ?? "null";
  return typeof v === "string" ? v : v instanceof Num ? v.text.replaceAll('"', "") : typeof v === "boolean" ? String(v) : "";
}
const INT_MIN = -(2 ** 31), INT_MAX = 2 ** 31 - 1;
/** The most digits of a whole number that is looked at; the original reads no longer one. */
const MAX_DIGITS = 1000;
const whole = (v: Num): bigint => v.text.length > MAX_DIGITS ? 0n : BigInt(v.text);
const decimal = (v: Num): number => Number(asText(v));
/** A number without its fraction, as Java's int, also from a text such as 12 or 1e3; `otherwise` for anything else. */
export function asInt(v: Json, otherwise = 0): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Num) return v.integral ? Number(BigInt.asIntN(32, whole(v))) : Math.trunc(Math.min(Math.max(decimal(v), INT_MIN), INT_MAX)) + 0;
  if (typeof v !== "string") return otherwise;
  const t = trim(v.length > MAX_DIGITS ? "" : v), n = Number(t);
  if (/^[+-]?[0-9]+$/.test(t)) return n >= INT_MIN && n <= INT_MAX ? n + 0 : otherwise;
  return /^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)(e[+-]?[0-9]+)?$/i.test(t) ? Math.trunc(Math.min(Math.max(n, INT_MIN), INT_MAX)) + 0 : otherwise;
}
/** A boolean, a whole number that isn't 0, or the text true or false. */
export const asBool = (v: Json, otherwise = false): boolean => typeof v === "boolean" ? v : v instanceof Num ? v.integral ? decimal(v) !== 0 : otherwise
  : typeof v === "string" && ["true", "false"].includes(trim(v.slice(0, MAX_DIGITS))) ? trim(v) === "true" : otherwise;
/** Whether it was written as a whole number that fits Java's int. */
export const isInt = (v: Json): v is Num => v instanceof Num && v.integral && v.text.length < 12 && Number(v.text) >= INT_MIN && Number(v.text) <= INT_MAX;
/** The number of the request that a message answers, or null. */
export function answers(id: Json): number | null {
  if (!(id instanceof Num)) return null;
  const n = Math.trunc(decimal(id));
  return Number.isSafeInteger(n) ? n : null;
}

// ---- Reading and cleaning ----

/** UTF-8 as text, with pauses; what isn't valid becomes U+FFFD. */
export function* decoding(bytes: Uint8Array): Generator<void, string> {
  const d = new TextDecoder("utf-8", { ignoreBOM: true });
  if (bytes.length <= CHUNK) return d.decode(bytes);
  const parts: string[] = [];
  for (let from = 0; from < bytes.length; from += CHUNK) {
    parts.push(d.decode(bytes.subarray(from, from + CHUNK), { stream: true }));
    yield;
  }
  return parts.join("") + d.decode();
}
/** The first JSON value of a message, with pauses; throws a JsonError. */
export function* reading(bytes: Uint8Array): Generator<void, Exact> { return yield* parsing(yield* decoding(bytes)); }

/** The digits of a double without an exponent, as BigDecimal.toPlainString has them. */
function plainDigits(text: string): string {
  const [, sign = "", first = "", rest = "", e = "0"] = /^(-?)(\d+)\.(\d+)(?:E(-?\d+))?$/.exec(text) ?? [], exp = Number(e), digits = first + rest;
  const point = first.length + exp;
  if (point >= digits.length) return sign + digits.replace(/^0+(?=.)/, "") + "0".repeat(point - digits.length);
  return point > 0 ? `${sign}${digits.slice(0, point)}.${digits.slice(point)}` : `${sign}0.${"0".repeat(-point)}${digits}`;
}
/** A number that is a secret of digits, however it is written, becomes the redacted text. */
function cleanNumber(n: Num, secrets: readonly string[]): Exact {
  const text = asText(n), shown = redact(text, secrets);
  if (shown !== text) return shown;
  // 1e400 reads as Infinity, which has no plain digits.
  if (n.integral || text.endsWith("Infinity")) return n;
  const plain = plainDigits(text), hidden = redact(plain, secrets), digits = plain.replace(".", "");
  return hidden !== plain ? hidden : redact(digits, secrets) !== digits ? MASK : n;
}
/**
 * What a server sent without the secrets it was given: no result, error or list of tools shows them, before any of it reaches events,
 * the log or the model (spec 193).
 */
export function* cleaning(v: Exact, secrets: readonly string[]): Generator<void, Exact> {
  const live = secrets.filter(s => s.length >= MIN_SECRET);
  if (live.length === 0) return v;
  let steps = 0, size = 0;
  const due = (n: number): boolean => {
    if ((size += n) < CHUNK && ++steps < STEP) return false;
    size = steps = 0;
    return true;
  };
  const small = (s: string): string => live.some(x => s.includes(x)) ? redact(s, live) : s;
  function* long(s: string): Generator<void, string> {
    const r = new StreamRedactor(live), parts: string[] = [];
    for (let from = 0, to; from < s.length; from = to) {
      to = chunkEnd(s, from);
      parts.push(r.feed(s.slice(from, to)));
      yield;
    }
    return parts.join("") + r.finish();
  }
  const text = (s: string): Generator<void, string> | string => s.length <= CHUNK ? small(s) : long(s);
  function* of(x: Exact): Generator<void, Exact> {
    if (typeof x === "string") { const t = text(x); return typeof t === "string" ? t : yield* t; }
    if (x instanceof Num) return cleanNumber(x, live);
    if (typeof x !== "object" || x === null) return x;
    const list: Exact[] = [], map = new Map<string, Exact>(), isList = Array.isArray(x);
    for (const [k, y] of x.entries()) {
      if (due(typeof y === "string" ? y.length : 0)) yield;
      const z = typeof y === "string" && y.length <= CHUNK ? small(y) : typeof y === "boolean" || y === null ? y : yield* of(y);
      if (isList) list.push(z);
      else { const name = text(k as string); map.set(typeof name === "string" ? name : yield* name, z); }
    }
    return isList ? list : map;
  }
  return yield* of(v);
}

/** Whether a list, which may have millions of entries, has one that `is` says yes to; with pauses. */
export function* finding(list: Iterable<Exact>, is: (x: Exact) => boolean): Generator<void, Json> {
  let steps = 0;
  for (const x of list) { if (is(x)) return x; if (++steps % STEP === 0) yield; }
  return undefined;
}
/** The longest text of a server's that goes whole into an error. */
const MAX_SAID = 64 * 1024;
/** An error's text, cut when a server made it that long: it goes into the log and to the model. */
export const said = (s: string): string => s.length > MAX_SAID ? s.slice(0, chunkEnd(s, 0)) + "…" : s;
/** A copy of a short part of a message: a slice would keep the whole message in memory. */
export const own = (s: string): string => JSON.parse(JSON.stringify(s)) as string;
