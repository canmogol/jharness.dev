package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.jline.utils.AttributedString;
import org.jline.utils.Status;
import org.junit.jupiter.api.Test;

class TuiReaderTest {

    private static String run(boolean throughReader) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                new ByteArrayInputStream("a\rb\r".getBytes(StandardCharsets.UTF_8)),
                out,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(80, 24));
        TuiReader r = new TuiReader(t, "test", Map.of());
        Status status = Status.getStatus(t, true);
        r.whenNotReading(() -> status.update(List.of(new AttributedString("status"))));
        assertEquals("a", r.readLine("FIRST\n> "));
        // Between two reads the status area grows by the waiting line, as when a turn starts.
        Runnable grow = () -> status.update(List.of(new AttributedString("waiting"), new AttributedString("status")));
        if (throughReader) {
            assertTrue(r.whenNotReading(grow));
        } else {
            grow.run();
        }
        t.flush();
        int from = out.size();
        assertEquals("b", r.readLine("SECOND\n> "));
        t.close();
        byte[] all = out.toByteArray();
        return new String(all, from, all.length - from, StandardCharsets.UTF_8);
    }

    /**
     * Spec 121 review: rows drawn between two reads go through {@link TuiReader#whenNotReading}, so the next prompt starts
     * from their size. Drawn past it, JLine takes the new size for a scroll at the prompt's first draw: a carriage return
     * and a whole new display, which leaves a copy of the two-line prompt's thin line.
     */
    @Test
    void rowsDrawnBetweenReadsAreThePromptsStartingPoint() throws Exception {
        String fixed = run(true);
        String stale = run(false);
        assertTrue(
                stale.substring(0, stale.indexOf("SECOND")).contains("\r"),
                "without it JLine starts over with a carriage return: "
                        + stale.replace("\u001b", "ESC").replace("\r", "CR"));
        assertFalse(
                fixed.substring(0, fixed.indexOf("SECOND")).contains("\r"),
                "the prompt is drawn once, from where the cursor is: "
                        + fixed.replace("\u001b", "ESC").replace("\r", "CR"));
    }

    /** While the prompt reads, {@link TuiReader#whenNotReading} draws nothing and says so, so the caller uses the widget. */
    @Test
    void whenNotReadingRefusesWhileReading() throws Exception {
        var in = new java.io.PipedOutputStream();
        var pin = new java.io.PipedInputStream(in);
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                pin,
                new ByteArrayOutputStream(),
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(80, 24));
        TuiReader r = new TuiReader(t, "test", Map.of());
        String[] got = new String[1];
        Thread reader = Thread.ofPlatform().start(() -> got[0] = r.readLine("> "));
        dev.jharness.testing.Await.until("the prompt reads", r::isReading);
        boolean[] ran = {false};
        assertFalse(r.whenNotReading(() -> ran[0] = true));
        assertFalse(ran[0]);
        in.write("x\r".getBytes(StandardCharsets.UTF_8));
        in.flush();
        reader.join(10_000);
        assertEquals("x", got[0]);
        assertTrue(r.whenNotReading(() -> ran[0] = true));
        assertTrue(ran[0]);
        t.close();
    }
}
