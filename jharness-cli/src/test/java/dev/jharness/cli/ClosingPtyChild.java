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
 * closes it again, and the TUI, still ending, clears its status and prints a last line. Records {@code quiet} in the file named by
 * {@code args[0]}, or what those threw.
 */
public final class ClosingPtyChild {

    private ClosingPtyChild() {}

    public static void main(String[] args) throws Exception {
        Path result = Path.of(args[0]);
        // A hung step shows up in the test's failure: after 10 s every thread's stack goes to the file.
        Thread.ofPlatform().daemon(true).name("closing-watchdog").start(() -> {
            try {
                Thread.sleep(10_000); // real time: the test waits 30 s for this child
            } catch (InterruptedException e) {
                return;
            }
            StringBuilder b = new StringBuilder("hung:");
            Thread.getAllStackTraces().forEach((th, st) -> {
                b.append("\n").append(th.getName());
                for (StackTraceElement e : st) {
                    b.append("\n  at ").append(e);
                }
            });
            record(result, b.toString());
        });
        Terminal t = BufferedTerminal.system();
        record(
                result,
                "terminal " + t.getClass().getName() + " size " + t.getSize() + " csr "
                        + (t.getStringCapability(org.jline.utils.InfoCmp.Capability.change_scroll_region) != null));
        // The test sizes the pty (80 by 24) before this starts; the status draws only on a terminal that has a size.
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
            record(result, "quiet");
        } catch (RuntimeException e) {
            record(result, "failed " + e);
        }
        Runtime.getRuntime().halt(0);
    }

    private static void record(Path result, String line) {
        try {
            Files.writeString(
                    result, line + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }
}
