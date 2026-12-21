package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/** Spec 124 AC-02: diffs count lines as git does; a final newline ends the last line instead of adding an empty one. */
class DiffsTest {

    @Test
    void aNewOneLineFileIsOneLine() {
        assertEquals("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+new\n", Diffs.unified("g.txt", null, "new\n"));
        assertEquals("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n", Diffs.unified("g.txt", null, "a\nb\n"));
    }

    @Test
    void aRemovedFileCountsItsLines() {
        assertEquals("--- a/g.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n", Diffs.unified("g.txt", "a\nb\n", null));
    }

    @Test
    void aChangedLineIsOneLineEachWay() {
        assertEquals(
                "--- a/g.txt\n+++ b/g.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n", Diffs.unified("g.txt", "a\nb\n", "a\nc\n"));
    }

    @Test
    void aMissingFinalNewlineIsMarkedAsGitDoes() {
        String nl = "\\ No newline at end of file";
        assertEquals(
                "--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+new\n" + nl + "\n", Diffs.unified("g.txt", null, "new"));
        assertEquals("--- a/g.txt\n+++ b/g.txt\n@@ -1 +1 @@\n-a\n" + nl + "\n+a\n", Diffs.unified("g.txt", "a", "a\n"));
        assertEquals("--- a/g.txt\n+++ b/g.txt\n@@ -1 +1 @@\n-a\n+a\n" + nl + "\n", Diffs.unified("g.txt", "a\n", "a"));
    }

    @Test
    void emptyAndUnchangedFiles() {
        assertEquals("", Diffs.unified("g.txt", "a\n", "a\n"));
        assertEquals("--- /dev/null\n+++ b/g.txt\n", Diffs.unified("g.txt", null, ""), "a new empty file still shows");
        assertEquals("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+\n", Diffs.unified("g.txt", null, "\n"));
    }

    // Spec 169: rewriting a large file pinned a CPU for minutes in the Myers diff (O((N+M)·D) with every line changed),
    // so the write's step never ended. A large changed middle is now one hunk; a small change in a large file stays
    // exact.
    @Test
    void aRewrittenLargeFileDiffsQuickly() {
        StringBuilder before = new StringBuilder();
        StringBuilder after = new StringBuilder();
        for (int i = 0; i < 330_000; i++) {
            before.append("original line ").append(i).append(" of the huge file\n");
            after.append("changed line ").append(i).append(" of the huge file\n");
        }
        String d = assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(10), () -> Diffs.unified("huge.txt", before.toString(), after.toString()));
        assertTrue(
                d.startsWith(
                        "--- a/huge.txt\n+++ b/huge.txt\n@@ -1,330000 +1,330000 @@\n-original line 0 of the huge file\n"),
                d.substring(0, 200));
        assertTrue(d.endsWith(" more diff lines]\n"));
        assertEquals(Diffs.MAX_LINES + 1, d.split("\n").length, "the review's first lines and the count of the rest");
    }

    @Test
    void aSmallChangeInALargeFileStaysExact() {
        StringBuilder before = new StringBuilder();
        for (int i = 0; i < 200_000; i++) {
            before.append("line ").append(i).append("\n");
        }
        String after = before.toString().replace("line 100000\n", "line one hundred thousand\n");
        String d = assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(10), () -> Diffs.unified("big.txt", before.toString(), after));
        assertEquals(
                "--- a/big.txt\n+++ b/big.txt\n@@ -99998,7 +99998,7 @@\n line 99997\n line 99998\n line 99999\n-line 100000\n"
                        + "+line one hundred thousand\n line 100001\n line 100002\n line 100003\n",
                d);
    }

    @Test
    void aLargeMiddleThatGrowsOrShrinksIsOneHunk() {
        StringBuilder many = new StringBuilder();
        for (int i = 0; i < 50_000; i++) {
            many.append("x").append(i).append("\n");
        }
        String d = assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(10), () -> Diffs.unified("g.txt", "a\nz\n", "a\n" + many + "z\n"));
        assertTrue(d.startsWith("--- a/g.txt\n+++ b/g.txt\n@@ -1,2 +1,50002 @@\n a\n+x0\n"), d.substring(0, 120));
        String r = assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(10), () -> Diffs.unified("g.txt", "a\n" + many + "z\n", "a\nb\nz\n"));
        assertTrue(r.startsWith("--- a/g.txt\n+++ b/g.txt\n@@ -1,50002 +1,3 @@\n a\n-x0\n"), r.substring(0, 120));
    }

    // Spec 169: a new 9.5 MB file of one line put the whole line in the diff, so file.changed, the approval and the
    // session log each held 9.5 MB. A diff line is cut at MAX_LINE_CHARS.
    @Test
    void aLongLineIsCut() {
        String line = "0123456789abcdef".repeat(622_592);
        String d = Diffs.unified("big.txt", null, line);
        assertTrue(d.length() < Diffs.MAX_LINE_CHARS + 200, "the diff is " + d.length() + " characters");
        String nl = "\\ No newline at end of file";
        assertEquals(
                "--- /dev/null\n+++ b/big.txt\n@@ -0,0 +1 @@\n+" + line.substring(0, Diffs.MAX_LINE_CHARS) + "… ["
                        + (line.length() - Diffs.MAX_LINE_CHARS) + " more characters]\n" + nl + "\n",
                d);
        String changed = Diffs.unified("big.txt", "a\n" + line + "\n", "a\n" + line + "x\n");
        assertTrue(
                changed.length() < 2 * Diffs.MAX_LINE_CHARS + 300, "the diff is " + changed.length() + " characters");
    }
}
