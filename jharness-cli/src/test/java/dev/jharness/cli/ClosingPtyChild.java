package dev.jharness.cli;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.List;

import org.jline.terminal.Terminal;
import org.jline.utils.AttributedString;
import org.jline.utils.Status;

/**
 * Spec 186 (release test round 3 F-02): runs under a pty. Builds the terminal the way {@code Main} does and shows a status
 * row as the TUI does. Then the terminal closes, as JLine's shutdown hook closes it when the window goes (SIGHUP); Main
 * closes it again, and the TUI, still ending, clears its status and prints a last line. Records {@code closed} in the file named by
 * {@code args[0]}, or what those threw.
 */
public final class ClosingPtyChild {

    private ClosingPtyChild() {}

    public static void main(String[] args) throws Exception {
        Path result = Path.of(args[0]);
        Terminal t = BufferedTerminal.system();
        record(result, "terminal " + t.getClass().getName() + " size " + t.getSize() + " csr " + (t.getStringCapability(org.jline.utils.InfoCmp.Capability.change_scroll_region) != null));
        // The test's pty has no size; the status draws only on a terminal that has one.
        t.setSize(org.jline.terminal.Size.of(80, 24));
        Status s = Status.getStatus(t);
        s.update(List.of(new AttributedString("status row")));
        t.flush();
        try {
            // The shutdown hook's close, then Main's own, then the TUI's last writes.
            t.close();
            t.close();
            s.close();
            t.writer().println("Stopping the main agent's turn.");
            t.flush();
            record(result, "closed");
        } catch (RuntimeException e) {
            record(result, "failed " + e);
        }
        Runtime.getRuntime().halt(0);
    }

    private static void record(Path result, String line) {
        try {
            Files.writeString(result, line + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }
}
