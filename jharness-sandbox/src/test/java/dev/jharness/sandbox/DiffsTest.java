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
        assertEquals("--- a/g.txt\n+++ b/g.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n", Diffs.unified("g.txt", "a\nb\n", "a\nc\n"));
    }

    @Test
    void aMissingFinalNewlineIsMarkedAsGitDoes() {
        String nl = "\\ No newline at end of file";
        assertEquals("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+new\n" + nl + "\n", Diffs.unified("g.txt", null, "new"));
        assertEquals("--- a/g.txt\n+++ b/g.txt\n@@ -1 +1 @@\n-a\n" + nl + "\n+a\n", Diffs.unified("g.txt", "a", "a\n"));
        assertEquals("--- a/g.txt\n+++ b/g.txt\n@@ -1 +1 @@\n-a\n+a\n" + nl + "\n", Diffs.unified("g.txt", "a\n", "a"));
    }

    @Test
    void emptyAndUnchangedFiles() {
        assertEquals("", Diffs.unified("g.txt", "a\n", "a\n"));
        assertEquals("--- /dev/null\n+++ b/g.txt\n", Diffs.unified("g.txt", null, ""), "a new empty file still shows");
        assertEquals("--- /dev/null\n+++ b/g.txt\n@@ -0,0 +1 @@\n+\n", Diffs.unified("g.txt", null, "\n"));
    }
}
