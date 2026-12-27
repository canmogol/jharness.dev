// Asks this port's own regular expressions and java.util.regex the same random questions: whether a pattern is one, and what it matches. A pattern that
// the port refuses by name isn't compared, and counted. compare/process/run.sh runs both sides and compares them.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atOnce } from "../../src/events/slices.ts";
import { JavaPattern, PatternError, Unsupported } from "../../src/events/javapattern.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(out, { recursive: true });
const times = <T>(n: number, f: () => T): T[] => Array.from({ length: n }, f), chance = (one: number): boolean => g.below(one) === 0;
const questions: unknown[] = [], what: string[] = [], answers: unknown[] = [];
/** Patterns that count a group, which may be empty: java.util.regex then misses some matches, as its loop stops at an empty turn. */
const mayMiss: number[] = [];
const count = { valid: 0, invalid: 0, texts: 0, matched: 0, found: 0 }, refused = new Map<string, number>();

const CHARS = ["a", "a", "b", "b", "c", "A", "B", "0", "1", "-", ".", "/", "@", "_", " ", "\n", "\r", "\r\n", "\u0085", "\u2028", "\t", "é", "É", "ß", "ſ", "K",
  "İ", "ı", "😀", "\u0301", "^", "$", "\\", "]", "[", "{", "}", ",", "\u00a0", "\0", "\x7f", "Ω", "ω", "ǅ", "ǆ", "Ǆ", "µ", "μ", "Μ", "ς", "σ", "Σ", "\u212a",
    "k", "\u212b", "å", "Å", "S", "s", "i", "I", "ϑ", "θ", "ϴ", "ẞ", "ᾳ", "ᾼ", "ΐ"];
const MEMBERS = ["a", "b", "a-c", "A-Z", "0-9", "_", ".", "-", "+-9", "\\]", "\\[", "\\\\", "\\-", "^", "$", "\\w", "\\d", "\\s", "\\S", "é", "à-ÿ", "\\t",
  "\\n", "\\x61", "\\u0062", "😀", "\\p{L}", "\\p{Alnum}", "\\h", " ", ",", "&", "\\Q-a\\E", "Ω", "K", "µ", "ς", "Σ", "ſ", "ı", "İ", "ǅ", "ϑ", "\u212b", "k-t",
    "α-ω", "Α-Ω", "\u0100-\u017f", "i", "s"];
const ATOMS = ["\\.", "\\d", "\\w", "\\W", "\\s", "\\S", "\\D", "\\h", "\\v", "\\V", "\\t", "\\n", "\\r", "\\x41", "\\x{1F600}", "\\u00e9", "\\0101", "\\cA",
  "\\e", "\\\\", "\\$", "\\/", "\\@", "\\_", ".", ".", "^", "$", "\\A", "\\z", "\\Z", "\\b", "\\B", "\\p{Lu}", "\\pL", "\\P{L}", "\\p{Punct}",
  "\\p{IsAlphabetic}", "\\Qa.b\\E", "]", "}", ","];
const ODD = ["*", "+", "?", "{", "{2", "{2,1}", "{,3}", "(", ")", "[", "[]", "[^]", "[b-a]", "[a-\\d]", "[\\w-a]", "[a[b]]", "[a&&b]", "\\", "\\1", "\\k<x>",
  "\\R", "\\y", "\\x", "\\xg", "\\u12", "\\c", "\\p", "\\p{", "\\p{}", "\\0", "\\08", "(?", "(?>a)", "(?<=a)", "(?<!b)", "(?<n>a)", "(?<n>", "(?<1>a)",
  "(?#c)", "(?x)", "(?m)", "(?-i)", "a++", "a?+", "a{1,2}+", "a{99999999999}", "\\Q", "\\E", "a**", "a{2}{3}", "\\x{110000}", "\\x{}", "[\\b]", "\\G", "\\X",
    "\\N{DIGIT ONE}", "(?P<x>a)", "&&", "{a}"];
const repeat = (): string => g.of(["*", "+", "?", "{2}", "{0}", "{1,2}", "{0,3}", "{2,}", "{0,}", "{1,1}", "{3,7}"]) + (chance(5) ? "?" : "");
function pattern(depth: number): string {
  let s = "";
  for (let n = 1 + g.below(4); n > 0; n--) {
    const kind = g.below(20);
    if (kind < 7) s += g.of(["a", "b", "c", "A", "0", "-", "/", "@", "é", "ß", "K", "😀", " ", "ω", "µ", "μ", "ς", "Σ", "ſ", "s", "i", "I", "ı", "İ", "ǅ", "ϑ",
      "θ", "\u212a", "\u212b", "å"]);
    else if (kind < 11) s += `[${chance(4) ? "^" : ""}${times(1 + g.below(4), () => g.of(MEMBERS)).join("")}]`;
    else if (kind < 14) s += g.of(ATOMS);
    else if (kind < 19 && depth > 0) s += g.of(["(", "(", "(?:", "(?=", "(?!", "(?i:", "(?s:", "(?<x>", "(?iu:"])
      + times(1 + g.below(3), () => chance(8) ? "" : pattern(depth - 1)).join("|") + ")";
    else if (kind === 19 && chance(3)) s += g.of(ODD);
    else if (chance(6)) s += g.of(["(?i)", "(?s)", "(?-s)", "(?i-s)"]);
    if (chance(3)) s += repeat();
  }
  return s;
}
/** The patterns in use, whose texts are near misses. */
const SHIPPED: [string, string[]][] = readdirSync(new URL("../../examples/.jharness/tools", import.meta.url).pathname).flatMap(f => {
  const fields = (JSON.parse(readFileSync(new URL("../../examples/.jharness/tools/" + f, import.meta.url), "utf8")) as { fields?: Record<string,
    { pattern?: string }> }).fields ?? {};
  return Object.values(fields).flatMap(x => x.pattern === undefined ? []
    : [[x.pattern, ["zod", "@types/node", "a.tgz", "x.tgz.b", "^3", ">=1.2, <2", ">=1 || 2", "latest", "1.0.200", "==2.32.3", "./...", "./internal/store",
    "example.com/m/api/...", "a/b", ":app", ":libs:core", "dev,!ci", "1C", "32", "33",
    "com.x.*Test#m", "requirements.txt", "tests/test_api.py::test_get", "tests/a.py::T::t[1, 2]", "parse and not slow", "^TestParse$", "TestStore/empty",
      "a".repeat(215), "a".repeat(214), "test:unit", "store::tests::empty", "\n", "a\n"]]] as [string, string[]][]);
});
const NEAR = ["a", "b", "1", ".", "/", "@", "-", ":", " ", ",", "^", "=", "\n", "*", "A", "x".repeat(60), ".tgz", "é"];
function mutated(s: string): string {
  for (let n = g.below(3); n > 0; n--) { const i = g.below(s.length + 1); s = s.slice(0, i) + (chance(3) ? "" : g.of(NEAR)) + s.slice(i + g.below(2)); }
  return s;
}

function ask(p: string, ignoreCase: boolean, texts: string[]): void {
  let a: unknown;
  try {
    const j = new JavaPattern(p, { ignoreCase, most: 100_000 });
    a = texts.map(t => j.matches(t) ? "M" : atOnce(j.finding(t)) ? "f" : "-").join("");
    count.valid++;
    count.texts += texts.length;
    count.matched += (a as string).replace(/[^M]/g, "").length;
    count.found += (a as string).replace(/[^f]/g, "").length;
  } catch (e) {
    if (e instanceof Unsupported) return void refused.set(e.message, (refused.get(e.message) ?? 0) + 1);
    if (!(e instanceof PatternError)) throw e;
    count.invalid++;
    a = [e.message];
  }
  if (/\)\{[2-9]/.test(p)) mayMiss.push(answers.length);
  what.push(JSON.stringify({ p, ignoreCase, texts: texts.map(t => t.slice(0, 80)) }).slice(0, 900));
  questions.push({ pattern: p, ignoreCase, texts });
  answers.push(a);
}
for (let i = 0; i < 60_000 * k; i++) ask(pattern(3), chance(6), times(12, () => times(g.below(7), () => g.of(CHARS)).join("")));
for (let i = 0; i < 4000 * k; i++) { const [p, texts] = g.of(SHIPPED); ask(p, false, times(20, () => mutated(g.of(texts)))); }
for (let i = 0; i < 6000 * k; i++) ask(times(1 + g.below(4), () => g.of(chance(2) ? ODD : ATOMS)).join(""), false, ["", "a", "b"]);

writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), answers.map(a => JSON.stringify(a)).join("\n") + "\n");
writeFileSync(join(out, "what"), what.join("\n") + "\n");
writeFileSync(join(out, "misses.json"), JSON.stringify(mayMiss));
console.log(`${count.valid} patterns on ${count.texts} texts (${count.matched} match, ${count.found} have a match), ${count.invalid} that aren't patterns; not asked: ${
  [...refused].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${n} ${m}`).join(", ")}`);
