package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.jline.utils.AttributedString;
import org.jline.utils.InfoCmp;
import org.jline.utils.Status;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 151 (D-187): the status area's rows, played onto a {@link Vt} screen, are the rows last drawn, whatever came
 * before: the area growing under an unchanged row, a cleared screen, and any mix of updates.
 */
class StatusAreaTest {

    static final int COLS = 40;
    static final int ROWS = 12;
    final ByteArrayOutputStream out = new ByteArrayOutputStream();
    Terminal terminal;

    @AfterEach
    void close() throws Exception {
        if (terminal != null) {
            terminal.close();
        }
    }

    private Status status() throws Exception {
        terminal = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                new ByteArrayInputStream(new byte[0]),
                out,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                new org.jline.terminal.Attributes(),
                org.jline.terminal.Size.of(COLS, ROWS));
        for (int i = 0; i < ROWS + 3; i++) {
            terminal.writer().println("output " + i);
        }
        terminal.flush();
        return Status.getStatus(terminal);
    }

    private List<String> screen() {
        terminal.flush();
        return Vt.play(COLS, ROWS, out.toByteArray());
    }

    private static List<AttributedString> rows(String... text) {
        return java.util.Arrays.stream(text).map(AttributedString::new).toList();
    }

    /** The bottom rows of the screen, as many as {@code lines}. */
    private List<String> bottom(int n) {
        List<String> s = screen();
        return s.subList(ROWS - n, ROWS);
    }

    /** What D-187 works around: JLine's Status alone leaves the unchanged top row blank when a row comes under it. */
    @Test
    void jlineAloneLeavesTheUnchangedRowBlankWhenTheAreaGrows() throws Exception {
        Status s = status();
        s.update(rows("alpha · alpha ready", "status"));
        s.update(rows("alpha · alpha ready", "bravo · bravo ready", "status"));
        assertEquals(
                List.of("", "bravo · bravo ready", "status"),
                bottom(3),
                "if JLine draws this row now, StatusArea's first update may no longer be needed");
    }

    @Test
    void aRowComingUnderAnUnchangedOneLeavesNoBlankRow() throws Exception {
        StatusArea a = new StatusArea(status());
        a.update(rows("status"));
        a.update(rows("alpha · alpha ready", "status"));
        a.update(rows("alpha · alpha ready", "bravo · bravo ready", "status"));
        assertEquals(List.of("alpha · alpha ready", "bravo · bravo ready", "status"), bottom(3));
        // The waiting line comes under both plugin rows as a turn starts, and goes again.
        a.update(rows("alpha · alpha ready", "bravo · bravo ready", "⠋ waiting", "status"));
        assertEquals(List.of("alpha · alpha ready", "bravo · bravo ready", "⠋ waiting", "status"), bottom(4));
        // Shrinking clears the row given back.
        a.update(rows("alpha · runs 1", "bravo · bravo ready", "status"));
        assertEquals(List.of("", "alpha · runs 1", "bravo · bravo ready", "status"), bottom(4));
    }

    @Test
    void rowsDrawnBeforeTheScreenIsClearedAreDrawnAgain() throws Exception {
        Status s = status();
        StatusArea a = new StatusArea(s);
        a.update(rows("alpha · alpha ready", "status"));
        terminal.puts(InfoCmp.Capability.clear_screen);
        a.cleared();
        a.update(rows("alpha · alpha ready", "status"));
        assertEquals(List.of("alpha · alpha ready", "status"), bottom(2));
        // Without StatusArea the same rows after a clear wrote nothing.
        terminal.puts(InfoCmp.Capability.clear_screen);
        s.update(rows("alpha · alpha ready", "status"));
        assertEquals(List.of("", ""), bottom(2));
    }

    /** Any order of rows coming, changing and going: after each update the screen's bottom rows are the rows drawn. */
    @Test
    void anyMixOfUpdatesShowsTheLastRows() throws Exception {
        StatusArea a = new StatusArea(status());
        Random r = new Random(151);
        List<String> pool = List.of(
                "alpha · alpha ready",
                "alpha · runs 1",
                "bravo · bravo ready",
                "+2 more · /plugins",
                "⠋ waiting",
                "⠙ waiting",
                "1 question waiting");
        for (int step = 0; step < 400; step++) {
            List<String> want = new ArrayList<>();
            int n = r.nextInt(5);
            for (int i = 0; i < n; i++) {
                want.add(pool.get(r.nextInt(pool.size())));
            }
            want.add("status " + r.nextInt(3));
            if (r.nextInt(25) == 0) {
                terminal.puts(InfoCmp.Capability.clear_screen);
                a.cleared();
            }
            a.update(want.stream().map(AttributedString::new).toList());
            assertEquals(want, bottom(want.size()), "step " + step);
        }
    }
}
