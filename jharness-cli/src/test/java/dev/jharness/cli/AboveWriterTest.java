package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.StringWriter;
import org.junit.jupiter.api.Test;

/** Spec 067: while one thread shows a question, the others' output waits, and comes after it in one piece. */
class AboveWriterTest {

    @Test
    void otherThreadsWaitWhileAQuestionIsShown() throws Exception {
        StringWriter screen = new StringWriter();
        AboveWriter w = new AboveWriter(screen, null);
        w.hold();
        Thread other = Thread.ofPlatform().start(() -> {
            try {
                w.write("main turn line\n");
                w.write("partial");
                w.flush();
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        });
        other.join();
        w.write("Allow writeFile: write a.txt?\n[y] once  [a] always  [n] no: ");
        w.flush();
        assertEquals(
                "Allow writeFile: write a.txt?\n[y] once  [a] always  [n] no: ",
                screen.toString(),
                "nothing in between");
        w.write("y\n");
        w.release();
        assertEquals(
                "Allow writeFile: write a.txt?\n[y] once  [a] always  [n] no: y\nmain turn line\npartial",
                screen.toString());
        w.write("after\n");
        assertTrue(screen.toString().endsWith("after\n"), "released: " + screen);
    }

    /**
     * Spec 078, AC-02: at a turn's end every thread's partial line is ended, not only the caller's; before, another thread's
     * partial line stayed behind and was later written onto the input line.
     */
    @Test
    void aTurnsEndEndsEveryThreadsPartialLine() throws Exception {
        var out = new java.io.ByteArrayOutputStream();
        var t = new org.jline.terminal.impl.DumbTerminal(
                "test",
                "dumb",
                new java.io.ByteArrayInputStream(new byte[0]),
                out,
                java.nio.charset.StandardCharsets.UTF_8);
        var reader = org.jline.reader.LineReaderBuilder.builder().terminal(t).build();
        StringWriter screen = new StringWriter();
        AboveWriter w = new AboveWriter(screen, reader);
        w.above(true);
        Thread other = Thread.ofPlatform().start(() -> {
            try {
                w.write("Once sub-4 reports, I can");
                w.flush();
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        });
        other.join();
        w.write("main's own partial");
        w.endLines();
        t.flush();
        String above = out.toString(java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(
                above.contains("Once sub-4 reports, I can"), "the other thread's line went above the prompt: " + above);
        assertTrue(above.contains("main's own partial"), above);
        w.above(false);
        w.write("> ");
        w.flush();
        assertEquals("> ", screen.toString(), "nothing left behind lands on the input line");
    }

    /** Spec 112, AC-01: the rule goes out once, just before the first text after the sent message. */
    @Test
    void theRuleGoesBeforeTheFirstTextOnly() throws Exception {
        StringWriter screen = new StringWriter();
        AboveWriter w = new AboveWriter(screen, null);
        w.ruleBeforeNext("----");
        assertEquals("", screen.toString(), "nothing shows until text comes");
        w.write("The answer");
        w.write(" is here.\n");
        w.write("More.\n");
        w.flush();
        assertEquals("----" + System.lineSeparator() + "The answer is here.\nMore.\n", screen.toString());
        assertFalse(w.ruleWaits());
    }

    /** Spec 112, AC-01: above the prompt, the rule is the first line printed above it. */
    @Test
    void aboveThePromptTheRuleIsTheFirstLine() throws Exception {
        var out = new java.io.ByteArrayOutputStream();
        var t = new org.jline.terminal.impl.DumbTerminal(
                "test",
                "dumb",
                new java.io.ByteArrayInputStream(new byte[0]),
                out,
                java.nio.charset.StandardCharsets.UTF_8);
        var reader = org.jline.reader.LineReaderBuilder.builder().terminal(t).build();
        AboveWriter w = new AboveWriter(new StringWriter(), reader);
        w.above(true);
        w.ruleBeforeNext("----");
        w.write("partial");
        assertTrue(w.ruleWaits(), "a partial line doesn't take the rule yet");
        w.write(" reply\nsecond\n");
        t.flush();
        String above = out.toString(java.nio.charset.StandardCharsets.UTF_8);
        int rule = above.indexOf("----");
        assertTrue(
                rule >= 0
                        && rule < above.indexOf("partial reply")
                        && above.indexOf("partial reply") < above.indexOf("second"),
                above);
        assertEquals(above.lastIndexOf("----"), rule, "once: " + above);
    }

    /** Spec 112, AC-02: a dropped rule never shows, and a new one replaces a waiting one. */
    @Test
    void aDroppedRuleNeverShows() throws Exception {
        StringWriter screen = new StringWriter();
        AboveWriter w = new AboveWriter(screen, null);
        w.ruleBeforeNext("old");
        w.ruleBeforeNext("new");
        w.write("x\n");
        assertEquals("new" + System.lineSeparator() + "x\n", screen.toString());
        w.ruleBeforeNext("----");
        w.dropRule();
        w.write("y\n");
        assertEquals("new" + System.lineSeparator() + "x\ny\n", screen.toString());
    }
}
