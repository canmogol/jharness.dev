package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

/** Spec 087 AC-04: a download's progress. */
class ProgressTest {

    private static String run(boolean terminal) {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        Progress p = new Progress(new PrintStream(b, true, StandardCharsets.UTF_8), terminal, 449_397_600);
        for (long n = 0; n <= 449_397_600; n += 65_536) {
            p.update(n);
        }
        p.update(449_397_600);
        p.done();
        return b.toString(StandardCharsets.UTF_8);
    }

    @Test
    void onATerminalOneLineIsRedrawn() {
        String s = run(true);
        assertTrue(s.startsWith("\r  0 of 449 MB (0%)\r  1 of 449 MB (0%)\r"), s.substring(0, 80));
        assertTrue(s.endsWith("\r  449 of 449 MB (100%)" + System.lineSeparator()), s.substring(s.length() - 80));
        assertEquals(1, s.chars().filter(c -> c == '\n').count(), "one line, ended once");
        long redraws = s.chars().filter(c -> c == '\r').count();
        assertTrue(redraws >= 450 && redraws <= 551, "redrawn once per MB or percent, not per chunk: " + redraws);
    }

    @Test
    void elsewhereALineEachTenth() {
        assertEquals(
                String.join(
                                System.lineSeparator(),
                                "  0 of 449 MB (0%)",
                                "  44 of 449 MB (10%)",
                                "  89 of 449 MB (20%)",
                                "  134 of 449 MB (30%)",
                                "  179 of 449 MB (40%)",
                                "  224 of 449 MB (50%)",
                                "  269 of 449 MB (60%)",
                                "  314 of 449 MB (70%)",
                                "  359 of 449 MB (80%)",
                                "  404 of 449 MB (90%)",
                                "  449 of 449 MB (100%)")
                        + System.lineSeparator(),
                run(false));
    }

    @Test
    void doneEndsOnlyADrawnLine() {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        Progress p = new Progress(new PrintStream(b, true, StandardCharsets.UTF_8), true, 10);
        p.done();
        assertEquals(
                "", b.toString(StandardCharsets.UTF_8), "a download that failed before its first byte prints nothing");
    }
}
