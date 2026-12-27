// A checker for the part of JSON Schema that contracts/ uses (spec 168). A keyword it doesn't know is an error, so that a contract
// can't say something nothing checks.
import { isObject, write, type Fields } from "../../src/events/json.ts";

const KNOWN: ReadonlySet<string> = new Set(["$ref", "type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "oneOf", "allOf", "not",
  "minimum", "maximum", "minLength", "minItems", "pattern", "patternProperties", "format", "description", "title", "examples", "default", "$comment", "$schema",
  "definitions", "$defs", "deprecated"]);
const cut = (s: string): string => s.length > 300 ? s.slice(0, 300) + "…" : s;
const kind = (v: unknown): string => v === null ? "null" : Array.isArray(v) ? "an array" : typeof v === "object" ? "an object" : Number.isInteger(v) ? "an integer" : `a ${typeof v}`;

function typeFits(type: unknown, v: unknown): boolean {
  if (Array.isArray(type)) return type.some(t => typeFits(t, v));
  switch (type) {
    case "object": return isObject(v);
    case "array": return Array.isArray(v);
    case "string": case "boolean": case "number": return typeof v === type;
    case "null": return v === null;
    case "integer": return Number.isInteger(v);
    default: throw new RangeError("unknown type " + write(type));
  }
}

export class JsonSchema {
  /** A schema document; $refs are resolved inside it. */
  constructor(readonly document: unknown) {}

  /** The errors of `value` against the schema at `pointer` (such as /definitions/Tool); none when it fits. */
  errors(pointer: string, value: unknown): string[] {
    const out: string[] = [];
    this.#check(this.#resolve(pointer), value, "$", out);
    return out;
  }
  fits(pointer: string, value: unknown): boolean { return this.errors(pointer, value).length === 0; }
  /** Throws an error naming `what` and everything that is wrong. */
  require(pointer: string, value: unknown, what: string): void {
    const e = this.errors(pointer, value);
    if (e.length > 0) throw new Error(`${what} doesn't match ${pointer}: ${e.join("; ")} in ${cut(write(value))}`);
  }

  #resolve(pointer: string): unknown {
    let n = this.document;
    for (const name of pointer.replace(/^#/, "").split("/").slice(1).map(p => p.replaceAll("~1", "/").replaceAll("~0", "~"))) {
      if (typeof n !== "object" || n === null || !Object.hasOwn(n, name)) throw new RangeError("no schema at " + pointer);
      n = (n as Fields)[name];
    }
    return n;
  }
  #check(schema: unknown, v: unknown, at: string, out: string[]): void {
    if (typeof schema === "boolean") { if (!schema) out.push(at + ": nothing is allowed here"); return; }
    const s = schema as Fields, options = (k: string): unknown[] => s[k] as unknown[], n = (k: string): number => s[k] as number;
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new RangeError(`the schema uses ${k}, which this checker doesn't know, at ${at}`);
    if ("$ref" in s) this.#check(this.#resolve(s["$ref"] as string), v, at, out);
    if ("type" in s && !typeFits(s["type"], v)) { out.push(`${at}: ${kind(v)}, not ${write(s["type"])}`); return; }
    if ("const" in s && !Bun.deepEquals(s["const"], v)) out.push(`${at}: ${cut(write(v))}, not ${write(s["const"])}`);
    if ("enum" in s && !options("enum").some(e => Bun.deepEquals(e, v))) out.push(`${at}: ${cut(write(v))} is not one of ${write(s["enum"])}`);
    if (typeof v === "number") {
      if ("minimum" in s && v < n("minimum")) out.push(`${at}: ${v} < ${n("minimum")}`);
      if ("maximum" in s && v > n("maximum")) out.push(`${at}: ${v} > ${n("maximum")}`);
    }
    if (typeof v === "string") {
      if ("minLength" in s && v.length < n("minLength")) out.push(`${at}: shorter than ${n("minLength")}`);
      if ("pattern" in s && !new RegExp(s["pattern"] as string).test(v)) out.push(`${at}: ${cut(v)} doesn't match ${s["pattern"]}`);
    }
    if (Array.isArray(v)) {
      if ("minItems" in s && v.length < n("minItems")) out.push(`${at}: fewer than ${n("minItems")} items`);
      if ("items" in s) v.forEach((x, i) => this.#check(s["items"], x, `${at}[${i}]`, out));
    }
    if (isObject(v)) this.#object(s, v, at, out);
    if ("allOf" in s) for (const o of options("allOf")) this.#check(o, v, at, out);
    if ("anyOf" in s && this.#count(options("anyOf"), v, at) === 0) out.push(`${at}: fits none of anyOf${this.#closest(options("anyOf"), v, at)}`);
    if ("oneOf" in s) {
      const c = this.#count(options("oneOf"), v, at);
      if (c !== 1) out.push(`${at}: fits ${c} of oneOf, not exactly one${c === 0 ? this.#closest(options("oneOf"), v, at) : ""}`);
    }
    if ("not" in s && this.#sub(s["not"], v, at).length === 0) out.push(at + ": fits a schema it must not");
  }
  #object(s: Fields, v: Fields, at: string, out: string[]): void {
    for (const r of (s["required"] ?? []) as string[]) if (!Object.hasOwn(v, r)) out.push(`${at}: no "${r}"`);
    const props = (s["properties"] ?? {}) as Fields, patterns = Object.entries((s["patternProperties"] ?? {}) as Fields);
    for (const [k, x] of Object.entries(v)) {
      const where = `${at}.${k}`, matching = patterns.filter(([p]) => new RegExp(p).test(k)).map(([, sub]) => sub);
      if (Object.hasOwn(props, k)) matching.unshift(props[k]);
      for (const sub of matching) this.#check(sub, x, where, out);
      const extra = s["additionalProperties"];
      if (matching.length > 0) continue;
      if (extra === false) out.push(`${at}: "${k}" is not allowed`);
      else if (isObject(extra)) this.#check(extra, x, where, out);
    }
  }
  #sub(schema: unknown, v: unknown, at: string): string[] {
    const out: string[] = [];
    this.#check(schema, v, at, out);
    return out;
  }
  #count(options: unknown[], v: unknown, at: string): number { return options.filter(o => this.#sub(o, v, at).length === 0).length; }
  /** The errors of the option with the fewest, so a failed anyOf says what was closest. */
  #closest(options: unknown[], v: unknown, at: string): string {
    const best = options.map(o => this.#sub(o, v, at)).reduce((a, b) => b.length < a.length ? b : a);
    return best.length === 0 ? "" : ` (closest: ${best.join("; ")})`;
  }
}
