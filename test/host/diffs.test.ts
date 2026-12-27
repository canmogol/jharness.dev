import { describe, expect, test } from "bun:test";
import { MAX_LINE_CHARS, MAX_LINES, unified, unifying } from "../../src/host/diffs.ts";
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
