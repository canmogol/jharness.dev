package dev.jharness.cli;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import org.jline.terminal.Terminal;

/**
 * Spec 125: runs under a pty whose reader has stopped reading. Builds the terminal the way {@code Main} does, writes
 * 2 MiB to it from another thread, as the agent's events do, and records in the file named by {@code args[0]} the
 * terminal's class and how long the writes took. Nothing reads the pty, so without a buffer the writes never return.
 * Then it waits for the terminal to take everything (the test starts reading) and records {@code drained}.
 */
public final class StalledPtyChild {

    private StalledPtyChild() {}

    public static void main(String[] args) throws Exception {
        Path result = Path.of(args[0]);
        Terminal t = BufferedTerminal.system();
        record(result, "terminal " + t.getClass().getName());
        if (t instanceof BufferedTerminal.Sys sys) {
            // JLine probes the terminal's modes synchronously only with poll(2) reads; a resize redraw depends on it.
            record(result, "poll " + sys.hasPollSupport());
        }
        Thread agent = Thread.ofPlatform().name("agent").start(() -> {
            long t0 = System.nanoTime();
            String fill = "x".repeat(1000);
            for (int i = 0; i < 2048; i++) {
                t.writer().print(String.format("line %04d %s%n", i, fill));
                t.flush();
            }
            record(result, "wrote " + (System.nanoTime() - t0) / 1_000_000);
        });
        agent.join(30_000);
        if (BufferedTerminal.buffered(t)
                && ((BufferedTerminal.Sys) t).buffer().awaitEmpty(java.time.Duration.ofSeconds(30))) {
            record(result, "drained");
        }
        t.close();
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
