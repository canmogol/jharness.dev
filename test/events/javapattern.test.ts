import { describe, expect, test } from "bun:test";
import { JavaPattern, PatternError, Unsupported } from "../../src/events/javapattern.ts";
import { atOnce, inSlices, pacer } from "../../src/events/slices.ts";

const found = (p: string, s: string, ignoreCase = false): string => {
  const j = new JavaPattern(p, { ignoreCase });
  return j.matches(s) ? "whole" : atOnce(j.finding(s)) ? "part" : "none";
};
// compare/process pattern asks java.util.regex the same, on random patterns.
describe("patterns of java.util.regex", () => {
  test("mean what they mean there", () => {
    for (const [p, s, says] of [["a|ab", "ab", "whole"], ["a$", "a\n", "part"], ["a\\z", "a\n", "none"], [".", "\u0085", "none"], ["(?s).", "\u2028", "whole"],
      ["\\w+", "é", "none"], ["(?=.{2,3}$)[a-z]+", "abcd", "part"], ["(?=.{2,3}$)[a-z]+", "abc", "whole"],
      ["(?!x)\\w{2,}", "xy", "none"], ["\\Qa.b\\E", "a.b", "whole"], ["[^a]", "\n", "whole"], ["a{0}", "", "whole"], ["(a|b){2,3}", "abab", "part"],
        ["\\bfoo\\b", "a foo.", "part"], ["😀?", "😀", "whole"], [".", "😀", "whole"]] as const) expect(found(p, s), `${p} on ${JSON.stringify(s)}`).toBe(says);
    expect([found("É", "é", true), found("k", "\u212a", true), found("ß", "SS", true), found("[a-z]i", "İİ", true)]).toEqual(["whole", "whole", "none", "whole"]);
  });
  // Of a character and its cases, whichever of them stands in the pattern.
  test("where case is ignored all forms of a letter are one", () => {
    for (const all of ["\u00b5\u03bc\u039c", "\u03c2\u03c3\u03a3", "Kk\u212a", "\u00c5\u00e5\u212b", "s\u017fS", "\u01c4\u01c5\u01c6", "\u03d1\u03b8\u0398\u03f4", "iI\u0130\u0131"]) for (const a of all) for (const b of all)
      expect([found(a, b, true), found(`[${a}]`, b, true), found(`x${a}`, "x" + b, true), found(`(?iu:${a})`, b)], `${a} ${b}`).toEqual(Array(4).fill("whole"));
    expect([found("\u00df", "\u1e9e", true), found("a\u00df", "a\u1e9e", true)]).toEqual(["none", "whole"]); // as Java has it
  });
  test("a mistake has Java's words, and what isn't taken its name", () => {
    for (const [p, says] of [["(", "Unclosed group"], ["*a", "Dangling meta character '*'"], ["[a", "Unclosed character class"],
      ["a{2,1}", "Illegal repetition range"]] as const) {
      expect(() => new JavaPattern(p), p).toThrow(PatternError);
      expect(() => new JavaPattern(p), p).toThrow(says);
    }
    for (const [p, says] of [["(a)\\1", "\\1"], ["a*+", "a possessive repeat"], ["(?>a)", "an atomic group"], ["(?<=a)b", "looking back"], ["[a&&b]", "&&"],
      ["(ab){9000}", "2000 steps"], ["(".repeat(501) + ")".repeat(501), "more than 500 groups in each other"]] as const) {
      expect(() => new JavaPattern(p), p).toThrow(Unsupported);
      expect(() => new JavaPattern(p), p).toThrow(says);
    }
  });
  test("what is kept for a text has a limit", () => {
    const over = (p: string, text: string): string => { try { atOnce(new JavaPattern(p).finding(text)); return "answered"; } catch (e) { return e instanceof Unsupported ? e.message : String(e); } };
    expect(over("(?=b)".repeat(300) + "b", "a".repeat(1 << 20))).toBe("300 parts that look ahead on a line of 1048576 characters");
    expect(over("(?=b)".repeat(3) + "b", "a".repeat(1 << 20))).toBe("answered");
    expect(over("(?:" + Array(9).fill("a[ab]{1,500000}").join("c|") + "c)", "ab".repeat(1 << 19))).toBe("counted repeats that can begin at more than 2097152 places of a line");
  });
  test("time grows with the text alone", async () => {
    for (const p of ["(a+)+b", "(a|a)*b", "(?=(a*)*b)a", "(.*)*x"]) {
      const t0 = performance.now();
      expect(await inSlices(new JavaPattern(p).finding("a".repeat(200_000))), p).toBeFalse();
      expect(performance.now() - t0, p).toBeLessThan(5000);
    }
  });
});
test("work that waits for other things gives the others a turn", async () => {
  const turn = pacer();
  let turns = 0, others = 0;
  const beat = setInterval(() => { others++; }, 1);
  for (const end = performance.now() + 100; performance.now() < end;) { const w = turn(); if (w) { turns++; await w; } }
  clearInterval(beat);
  expect(turns).toBeGreaterThan(2);
  expect(others).toBeGreaterThan(2);
});
