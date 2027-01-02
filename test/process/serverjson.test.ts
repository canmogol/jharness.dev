import { describe, expect, test } from "bun:test";
import { parseExact, plain } from "../../src/events/json.ts";
import { atOnce, CHUNK, STEP } from "../../src/events/slices.ts";
import { answers, asBool, asInt, asText, cleaning, decoding, finding, isInt, said, type Json } from "../../src/process/serverjson.ts";

/** A field as a server wrote it; undefined when it sent none. */
const sent = (text: string | undefined): Json => text === undefined ? undefined : parseExact(text);
/** What the work gives, and how often it let the prompt have its turn. */
function pauses<T>(work: Generator<void, T>): { value: T; n: number } {
  for (let n = 0; ; n++) { const step = work.next(); if (step.done) return { value: step.value, n }; }
}

// Servers send fields that are missing, null or of another kind. What the user and the model then see is the default, never a half-read value.
describe("a field of a server's message", () => {
  test("as text", () => {
    for (const [field, alone, otherwise] of [[undefined, "", "-"], ["null", "null", "-"], ['"a"', "a", "a"], ['""', "", ""], ["true", "true", "true"], ["false", "false", "false"], ["12", "12", "12"],
      ["1.50", "1.5", "1.5"], ["1e400", "Infinity", "Infinity"], ["[1]", "", ""], ['{"a":1}', "", ""]] as const)
      expect([asText(sent(field)), asText(sent(field), "-")], field).toEqual([alone, otherwise]);
  });

  test("as a number: without its fraction, never beyond 32 bits", () => {
    const least = -(2 ** 31), most = 2 ** 31 - 1;
    for (const [field, n] of [[undefined, 7], ["null", 7], ["[1]", 7], ["true", 1], ["false", 0], ["12", 12], ["1.9", 1], ["-1.9", -1], ["-0.5", 0], ["1e99", most], ["-1e99", least], ["2147483647.5", most],
      [String(most), most], [String(least), least],
      // In a text too, as some servers quote what should be a number.
      ['"12"', 12], ['" +12 "', 12], ['"-0"', 0], ['"1.9"', 1], ['"-.5"', 0], ['"5."', 5], ['"1e3"', 1000], ['"1e99"', most], ['"-1e99"', least], [`"${most}"`, most], [`"${least}"`, least],
      // A whole number that doesn't fit isn't another one.
      [`"${most + 1}"`, 7], [`"${least - 1}"`, 7], ['""', 7], ['"x"', 7], ['"1x"', 7], ['"0x10"', 7], ['"Infinity"', 7], ['"NaN"', 7]] as const)
      expect(asInt(sent(field), 7), field).toBe(n);
  });

  test("as a number: one of over 1,000 digits isn't worked out", () => {
    const digits = (n: number): string => "1" + "0".repeat(n - 2) + "7", zeros = (n: number): string => "12".padStart(n, "0");
    // What 32 bits keep of it, as with any long one.
    expect([asInt(sent(digits(1000))), asInt(sent(digits(1001)))]).toEqual([7, 0]);
    expect([asInt(zeros(1000), 3), asInt(zeros(1001), 3)]).toEqual([12, 3]);
  });

  test("as yes or no", () => {
    for (const [field, yes, otherwise] of [["true", true, true], ["false", false, false], ["1", true, true], ["-3", true, true], ["0", false, false], ['"true"', true, true], ['" true "', true, true], ['"false"', false, false],
      // Nothing that means yes or no.
      [undefined, false, true], ["null", false, true], ["0.5", false, true], ['"yes"', false, true], ['"1"', false, true], ["[true]", false, true]] as const)
      expect([asBool(sent(field)), asBool(sent(field), true)], field).toEqual([yes, otherwise]);
  });

  test("as a line, a column or a version: only a whole number of 32 bits is one", () => {
    for (const [field, is] of [["0", true], ["2147483647", true], ["-2147483648", true], ["2147483648", false], ["-2147483649", false], ["21474836470", false], ["1.0", false], ['"1"', false], [undefined, false]] as const)
      expect(isInt(sent(field)), field).toBe(is);
  });

  test("as the request that it answers: only a number is one of ours", () => {
    for (const [id, n] of [["7", 7], ["7.0", 7], ['"7"', null], ["true", null], ["null", null], [undefined, null], ["[7]", null], ["1e400", null], ["9007199254740993", null]] as const)
      expect(answers(sent(id)), id).toBe(n);
  });
});

describe("what a server sent", () => {
  const clean = (text: string, ...secrets: string[]): unknown => plain(atOnce(cleaning(parseExact(text), secrets)));

  test("a secret of digits doesn't show as a number either, however that is written", () => {
    for (const [secret, number, shown] of [["12345678", "12345678", "***"], ["12345678", "1.2345678e7", "***"], ["12345678", "-12345678.0", "-***"], ["12345678", "1.2345678e9", "***00"],
      ["1234567800", "1.2345678e9", "***"], ["12345678", "12345678.5", "***.5"], ["12345678", "0.000012345678", "0.0000***"], ["0.000012345678", "1.2345678e-5", "***"],
      // Where the point stands in it, nothing of it is left.
      ["12345678", "123.45678", "***"], ["12345678", "1.2345678", "***"],
      // Any other number stays one.
      ["12345678", "1234567", 1234567], ["12345678", "1.5", 1.5], ["12345678", "1e400", Infinity]] as const) expect(clean(number, secret), number).toBe(shown);
  });

  test("a secret of four characters goes too, from names, lists and texts, and the rest stays as it was", () => {
    expect(clean('{"abcd":["abcd",{"k":"x abcd y"},true,null,1],"z":"abc"}', "abcd", "abc")).toEqual({ "***": ["***", { k: "x *** y" }, true, null, 1], z: "abc" });
    for (const whole of ["true", "false", "null", "1", '"abc"', "[]", "{}"]) expect(clean(whole, "abcd"), whole).toEqual(JSON.parse(whole));
  });

  test("a long text or list is read and cleaned with pauses, and comes out whole", () => {
    // Each is three bytes, so a piece ends inside one; the first is a byte order mark, which is a character as any other here.
    const text = "\ufeff" + "€".repeat(CHUNK), read = pauses(decoding(new TextEncoder().encode(text)));
    expect(read.value === text).toBe(true);
    expect(read.n).toBeGreaterThanOrEqual(3);
    expect(atOnce(decoding(new TextEncoder().encode("\ufeffa")))).toBe("\ufeffa");
    // Across the end of a piece, and in many texts that are no piece each.
    const long = "x".repeat(CHUNK - 2) + "abcd" + "y".repeat(CHUNK), one = pauses(cleaning(long, ["abcd"]));
    expect(one.value === long.replace("abcd", "***")).toBe(true);
    expect(one.n).toBeGreaterThanOrEqual(2);
    const many = pauses(cleaning(Array<string>(40).fill("z".repeat(CHUNK / 2)), ["abcd"]));
    expect(many.n, "a pause for each piece of text").toBeGreaterThanOrEqual(19);
    expect(pauses(cleaning(Array<boolean>(STEP * 3).fill(true), ["abcd"])).n, "and for many small values").toBeGreaterThanOrEqual(3);
  });

  test("an entry of a long list is found with pauses, and the first one counts", () => {
    const list = Array.from({ length: STEP * 3 }, (_, i) => `n${i % (STEP * 2)}`);
    const found = (name: string): { value: Json; n: number } => pauses(finding(list, x => x === name));
    expect(found("n0")).toEqual({ value: "n0", n: 0 });
    expect(found(`n${STEP * 2 - 1}`).value).toBe(`n${STEP * 2 - 1}`);
    const none = found("other");
    expect(none.value).toBeUndefined();
    expect(none.n).toBeGreaterThanOrEqual(3);
  });

  test("an error's text goes whole up to 64 K characters, and a longer one says that it is cut", () => {
    const most = "e".repeat(64 * 1024);
    expect(said(most) === most).toBe(true);
    expect(said(most + "e") === most + "…").toBe(true);
    expect(said("e".repeat(64 * 1024 - 1) + "😀") === "e".repeat(64 * 1024 - 1) + "…", "no half character").toBe(true);
  });
});
