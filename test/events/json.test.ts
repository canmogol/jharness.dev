// Jackson's ways, which 0.0.4's files and messages have; compare/events asks Jackson itself.
import { describe, expect, test } from "bun:test";
import { double, parse, parseExact, parseObject, plain, utf8, write, writing } from "../../src/events/json.ts";
import { Gen } from "../support/gen.ts";
import { atOnce, CHUNK } from "../../src/events/slices.ts";

describe("Json", () => {
  test("control characters are written with capitals, after any number of backslashes", () => {
    const short: Record<string, string> = { "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r", '"': '\\"', "\\": "\\\\" }, parts = ["\\", "u001b", "\x1b", "\x0b", "\x1a", "\0", "a", '"', "\n", "\x1f", "😀", "u001"];
    const plainly = (s: string): string => `"${s.replace(/["\\\0-\x1f]/g, c => short[c] ?? "\\u" + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"))}"`, g = new Gen(5);
    for (let i = 0; i < 3000; i++) {
      const s = Array.from({ length: g.below(12) }, () => g.of(parts)).join("");
      expect(write(s)).toBe(plainly(s));
    }
  });
  test("reads the first value and ignores what follows", () => {
    expect(parse('{"a":1} trailing')).toEqual({ a: 1 });
    expect(parse('1 "x"')).toBe(1);
    expect(() => parse("1x")).toThrow("invalid JSON: Unexpected character ('x' (code 120)): Expected space separating root-level values");
    expect(() => parse(" \n")).toThrow("empty JSON");
    expect(() => parseObject("[1]")).toThrow("expected a JSON object");
  });
  test("a text can't use up the stack", () => {
    const deep = (n: number): string => "[".repeat(n) + "]".repeat(n);
    parse(deep(1000));
    for (const n of [1001, 1_000_000]) {
      expect(() => parse(deep(n))).toThrow("invalid JSON: Document nesting depth (1001) exceeds the maximum allowed (1000, ");
      expect(() => parse('{"a":'.repeat(n))).toThrow("nesting depth (1001)");
    }
  });
  test("a name that is __proto__ is only a name", () => {
    for (const v of [parse('{"__proto__":{"x":1}}'), plain(parseExact('{"__proto__":{"x":1}} '))]) {
      expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
      expect(Object.keys(v as object)).toEqual(["__proto__"]);
      expect(write(v)).toBe('{"__proto__":{"x":1}}');
    }
  });
  test("an exact value keeps numbers and the order of names", () =>
    expect(write(parseExact('{"b":1.0,"1":12345678901234567890,"a":1e5,"c":-0,"b":2.50}'))).toBe('{"b":2.5,"1":12345678901234567890,"a":100000.0,"c":0}'));
  test("long names and texts are the same wherever a chunk ends", () => {
    for (const across of ["\\\\", '\\"', "\\n", "\\u00e9", "\\ud83d\\ude00", "😀", "\\\\\\\\\\\"", "plain"])
      for (let before = CHUNK - 14; before <= CHUNK + 1; before++) {
        const s = "x".repeat(before) + across + "y", text = `{"a":"${s}","${s}":["${s}"]}`, want = JSON.parse(text), at = `${across} after ${before}`;
        const got = parseExact(text + " ");
        expect(Bun.deepEquals(plain(got), want), at).toBe(true);
        const parts = atOnce(writing(got));
        expect(parts.join("") === write(want) && parts.every(p => p.isWellFormed()), at).toBe(true);
      }
    expect(() => parseExact(`"${"x".repeat(CHUNK - 3)}\\u12"`)).toThrow("expected a hex-digit");
    expect(() => parseExact(`"${"x".repeat(3 * CHUNK)}`)).toThrow("was expecting closing quote");
  });
  test("doubles and text are written as Java writes them", () => {
    expect([1, 0.1, -0, 1e7, 0.001, 0.0001, 5e-324, 2e23, 123456789.125].map(double)).toEqual(["1.0", "0.1", "-0.0", "1.0E7", "0.001", "1.0E-4", "4.9E-324", "2.0E23", "1.23456789125E8"]);
    expect(write({ a: 1e20, b: 1e21, c: NaN, d: undefined, e: null })).toBe('{"a":100000000000000000000,"b":1.0E21,"c":"NaN","e":null}');
    expect(write("\u001b\n\u007f\u2028/\"\\")).toBe('"\\u001B\\n\u007f\u2028/\\"\\\\"');
    expect(utf8(write("a\ud800b")).toString()).toBe('"a?b"');
    expect(() => write(() => 1)).toThrow(TypeError);
  });
});
