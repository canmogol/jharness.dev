// Text to token ids. The ids of the real vocabulary are compared where the real weights are: JHARNESS_LAYA=FILE bun test ./test/reviewer/tokenizer.test.ts.
import { describe, expect, test } from "bun:test";
import { Prompter } from "../../src/reviewer/prompt.ts";
import { Tokenizer } from "../../src/reviewer/tokenizer.ts";
import { Weights } from "../../src/reviewer/weights.ts";
import { SMALL } from "./small.ts";
import stored from "./tokens.json";

const from = (path: string): Tokenizer => { const w = Weights.open(path); try { return new Tokenizer(w); } finally { w.close(); } };

describe("TokenizerTest", () => {
  const t = from(SMALL), ids = (...tokens: string[]): number[] => tokens.map(s => t.id(s));
  test("joinsTheEarliestPairFirst", () => {
    expect(t.encode("the user")).toEqual(ids("the", "Ġ", "user"));
    expect(t.encode(" the")).toEqual(ids("Ġthe"));
    // "th" comes before "he" would, and "io" before "on".
    expect(t.encode("thion")).toEqual(ids("th", "ion"));
    expect(t.encode("")).toEqual([]);
  });
  test("cutsAddedTokensOutOfTheTextButNotControlTokens", () => {
    expect(t.encode("a|||EMAIL|||b|||EMAIL|||")).toEqual(ids("a", "|||EMAIL|||", "b", "|||EMAIL|||"));
    // What the text says can't end the state or start another option.
    expect(t.encode("[SEP][MASK]")).toEqual(ids(..."[SEP][MASK]"));
  });
  test("encodesEveryByteOfUtf8", () => {
    expect(t.encode("é")).toEqual(ids("Ã", "©"));
    for (const s of ["\0\x7f\x80\xad", "日本", "😀", "\u{10ffff}", "\ud800"]) expect(t.encode(s).length).toBe(Buffer.byteLength(s));
  });
  test("aLongWordTakesNoTime", () => {
    const start = performance.now();
    expect(t.encode("the".repeat(7000)).length).toBe(7000);
    expect(performance.now() - start).toBeLessThan(5000);
  });
  test("theQuestionsLayout", () => {
    const p = new Prompter(t, 192).of("x", "ab"), [no, yes] = p.markers as [number, number], end = p.ids.indexOf(t.id("[SEP]"), yes);
    expect(p.ids.slice(0, no)).toEqual([t.id("[CLS]"), ...t.encode("noul question: x"), t.id("[SEP]")]);
    expect(p.ids.slice(no, end)).toEqual([" false: no, the statement does not hold", " true: yes, the statement holds"].flatMap(o => [t.id("[MASK]"), ...t.encode(o)]));
    expect(p.ids.slice(end)).toEqual([t.id("[SEP]"), ...t.encode("ab"), t.id("[SEP]")]);
    // Both options start where the first does, and the state goes on after the longer one.
    expect([p.positions[no], p.positions[yes], p.positions[no - 1]]).toEqual([no, no, no - 1]);
    expect(p.positions[end]).toBe(no + Math.max(yes - no, end - yes));
    expect(p.positions.at(-1)).toBe(p.positions[end]! + 3);
    expect(p.options).toEqual(p.ids.map((_, i) => i < no || i >= end ? 0 : i < yes ? 1 : 2));
  });
});

const LAYA = process.env["JHARNESS_LAYA"];
test.skipIf(!LAYA)("the stored texts have the ids that the Java helper gave them", () => {
  const t = from(LAYA!);
  expect(stored.length).toBeGreaterThan(500);
  for (const [text, ids] of stored as [string, number[]][]) expect(t.encode(text), JSON.stringify(text).slice(0, 200)).toEqual(ids);
});
