import { describe, expect, test } from "bun:test";
import { broken, EVERY_LINE, folded, kinds, MAX_LINE_CHARS, MAX_LINES, rowsIn, UNCUT, unified, unifying } from "../../src/host/diffs.ts";
import { atOnce } from "../../src/events/slices.ts";
import { fair, longestWait } from "../support/holds.ts";

const NL = "\\ No newline at end of file";
const lines = (n: number, line: (i: number) => string): string => Array.from({ length: n }, (_, i) => line(i) + "\n").join("");
// Spec 124 AC-02: diffs count lines as git does; a final newline ends the last line instead of adding an empty one.
describe("DiffsTest", () => {
  test("aNewOneLineFileIsOneLine", async () => {
    expect(await unified("g.txt", null, "new\n")).toBe("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+new\n");
    expect(await unified("g.txt", null, "a\nb\n")).toBe("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n");
  });
  test("aRemovedFileCountsItsLines", async () => {
    expect(await unified("g.txt", "a\nb\n", null)).toBe("--- a/g.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n");
  });
  test("aChangedLineIsOneLineEachWay", async () => {
    expect(await unified("g.txt", "a\nb\n", "a\nc\n")).toBe("--- a/g.txt\n+++ b/g.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
  });
  test("aMissingFinalNewlineIsMarkedAsGitDoes", async () => {
    expect(await unified("g.txt", null, "new")).toBe(`--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+new\n${NL}\n`);
    expect(await unified("g.txt", "a", "a\n")).toBe(`--- a/g.txt\n+++ b/g.txt\n@@ -1 +1 @@\n-a\n${NL}\n+a\n`);
    expect(await unified("g.txt", "a\n", "a")).toBe(`--- a/g.txt\n+++ b/g.txt\n@@ -1 +1 @@\n-a\n+a\n${NL}\n`);
  });
  test("emptyAndUnchangedFiles", async () => {
    expect(await unified("g.txt", "a\n", "a\n")).toBe("");
    expect(await unified("g.txt", null, "")).toBe("--- /dev/null\n+++ b/g.txt\n");
    expect(await unified("g.txt", null, "\n")).toBe("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+\n");
  });

  // Spec 169: rewriting a large file pinned a CPU for minutes in the Myers diff, so the write's step never ended. A large changed
  // middle is now one hunk; a small change in a large file stays exact.
  test("aRewrittenLargeFileDiffsQuickly", async () => {
    const before = lines(330_000, i => `original line ${i} of the huge file`), after = lines(330_000, i => `changed line ${i} of the huge file`), start = performance.now();
    const d = await unified("huge.txt", before, after);
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(d).toStartWith("--- a/huge.txt\n+++ b/huge.txt\n@@ -1,330000 +1,330000 @@\n-original line 0 of the huge file\n");
    expect(d).toEndWith(" more diff lines]\n");
    expect(d.trimEnd().split("\n").length).toBe(MAX_LINES + 1);
  });
  test("aSmallChangeInALargeFileStaysExact", async () => {
    const before = lines(200_000, i => "line " + i);
    expect(await unified("big.txt", before, before.replace("line 100000\n", "line one hundred thousand\n"))).toBe(
      "--- a/big.txt\n+++ b/big.txt\n@@ -99998,7 +99998,7 @@\n line 99997\n line 99998\n line 99999\n-line 100000\n+line one hundred thousand\n line 100001\n line 100002\n line 100003\n");
  });
  test("aLargeMiddleThatGrowsOrShrinksIsOneHunk", async () => {
    const many = lines(50_000, i => "x" + i);
    expect(await unified("g.txt", "a\nz\n", `a\n${many}z\n`)).toStartWith("--- a/g.txt\n+++ b/g.txt\n@@ -1,2 +1,50002 @@\n a\n+x0\n");
    expect(await unified("g.txt", `a\n${many}z\n`, "a\nb\nz\n")).toStartWith("--- a/g.txt\n+++ b/g.txt\n@@ -1,50002 +1,3 @@\n a\n-x0\n");
  });
  // Spec 169: a new 9.5 MB file of one line put the whole line in the diff, so file.changed, the approval and the log each held it.
  test("aLongLineIsCut", async () => {
    const line = "0123456789abcdef".repeat(622_592);
    expect(await unified("big.txt", null, line)).toBe(
      `--- /dev/null\n+++ b/big.txt\n@@ -0,0 +1 @@\n+${line.slice(0, MAX_LINE_CHARS)}… [${line.length - MAX_LINE_CHARS} more characters]\n${NL}\n`);
    expect((await unified("big.txt", `a\n${line}\n`, `a\n${line}x\n`)).length).toBeLessThan(2 * MAX_LINE_CHARS + 300);
  });
});

describe("unified", () => {
  // The same lines in many places, so that the search keeps many paths: about the most work a diff can be.
  const few = (seed: number, kinds: number): string => { let s = seed; return lines(5000, () => "l" + ((s = Math.imul(s, 1103515245) + 12345 | 0) >>> 16) % kinds); };
  const worst: [string, string, string][] = [
    ["two kinds of lines", few(1, 2), few(2, 2)], ["thirty kinds of lines", few(1, 30), few(2, 30)],
    ["nothing in common", lines(5000, i => "a" + i), lines(5000, i => "b" + i)], ["the other way round", lines(5000, i => "a" + i), lines(5000, i => "a" + (4999 - i))],
    ["forty megabytes", lines(1_000_000, i => "a line of some length, here " + i), lines(1_000_000, i => "a line of some length, here " + (i % 997 === 0 ? -i : i))],
  ];
  // The limit is about 20 ms; other tests and the garbage collector take some of the time too.
  test.each(worst)("leaves the thread free: %s", async (_, a, b) => {
    const { longest, took } = await longestWait(() => unified("f", a, b));
    expect(longest).toBeLessThan(fair(took));
  }, 60_000);
  test("in slices or at once, the text is the same", async () => {
    for (const [, a, b] of worst.slice(0, 2)) expect(await unified("f", a, b)).toBe(atOnce(unifying("f", a, b)));
  });
});

describe("how a diff is shown (spec 268)", () => {
  const of = (diff: string): string[] => { const all = diff.split("\n"), k = kinds(all); return all.slice(0, -1).map((l, i) => `${k[i]}|${l}`); };
  test("a line is known by its place, however it looks", async () => {
    const code = "a\n++x.y, evil(); // b/other.js\n-- z\n@@ -1 +1 @@\n[3 more diff lines]\n", one = await unified("f", "a\n-- old\n", code), two = await unified("g", null, "q\n");
    expect(of(one + two)).toEqual(["file|--- a/f", "file|+++ b/f", "hunk|@@ -1,2 +1,5 @@", "| a", "removed|--- old", "added|+++x.y, evil(); // b/other.js", "added|+-- z", "added|+@@ -1 +1 @@",
      "added|+[3 more diff lines]", "file|--- /dev/null", "file|+++ b/g", "hunk|@@ -0,0 +1 @@", "added|+q"]);
  });
  test("also after blank lines that were folded, and after a part that was cut", async () => {
    const blank = "\n".repeat(40), d = folded(await unified("f", `a\n${blank}b\n`, `a\n${blank}\n\n\n\n++ c\n`, undefined, EVERY_LINE) + await unified("g", "x\n", "y\n"));
    expect(of(d)).toEqual(["file|--- a/f", "file|+++ b/f", "hunk|@@ -1,42 +1,46 @@", "| a", "|[… 40 blank lines unchanged …]", "removed|-b", "added|[… 4 blank lines added …]", "added|+++ c", "file|--- a/g", "file|+++ b/g", "hunk|@@ -1 +1 @@", "removed|-x", "added|+y"]);
    const cut = await unified("f", null, lines(300, i => "-- " + i)) + await unified("g", "x\n", "y\n");
    expect(of(cut).slice(-7)).toEqual(["added|+-- 196", "|[103 more diff lines]", "file|--- a/g", "file|+++ b/g", "hunk|@@ -1 +1 @@", "removed|-x", "added|+y"]);
    expect(of("@@ -1,9 +1,9 @@\n a\n[… 70 characters not shown …]\n--- a/f\n"), "nobody knows how many lines were left out").toEqual(["hunk|@@ -1,9 +1,9 @@", "| a", "|[… 70 characters not shown …]", "removed|--- a/f"]);
  });
  test("three blank lines stay, and a file's own line never looks like one for more", async () => {
    const d = await unified("f", null, "a\n\n\n\nb\n[… 9 blank lines added …]\n \t\n\n  \n\n", undefined, UNCUT);
    expect(folded(d)).toBe("--- /dev/null\n+++ b/f\n@@ -0,0 +1,10 @@\n+a\n+\n+\n+\n+b\n+[… 9 blank lines added …]\n[… 4 blank lines added …]\n");
  });
  test("blank lines that come and blank lines that go are two runs", () =>
    expect(folded("@@ -1,7 +1,6 @@\n-\n-\n-\n-\n+\n+\n+\n x\n \n \n")).toBe("@@ -1,7 +1,6 @@\n[… 4 blank lines removed …]\n+\n+\n+\n x\n \n \n"));
  test("a diff with every line has the unchanged ones, also of a file without a change", async () => {
    expect(await unified("f", "a\nb\n", "a\nb\n", undefined, EVERY_LINE)).toBe("--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n b\n");
    expect(await unified("f", "", "", undefined, EVERY_LINE)).toBe("");
  });
  test("a long line is broken into rows that say so", () => {
    expect(broken("+" + "x".repeat(25), 11)).toEqual(["+xxxxxxxxx", ">xxxxxxxxx", ">xxxxxxx"]);
    expect(broken("+12345678", 11)).toEqual(["+12345678"]);
    expect(broken("+\ta\tb", 21), "tabs as spaces up to the next stop").toEqual(["+       a       b"]);
    expect(broken("+1234567\t\tx", 13), "one that doesn't fit goes on in the next row").toEqual(["+1234567", ">       ", ">       x"]);
    expect(broken("+가가가가가", 11)).toEqual(["+가가가가", ">가"]);
    for (const c of ["x", "\t", "가", "é", "😀", " "]) for (const wide of [11, 80, 81]) for (const r of broken("+" + c.repeat(500), wide))
      expect([...r].reduce((n, x) => n + (x.codePointAt(0)! < 0x1100 ? 1 : 2), 0)).toBeLessThan(wide);
    expect(rowsIn(`+a\n+${"x".repeat(100)}\n`, 80)).toBe(3);
  });
});
