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
 */
public final class StalledPtyChild {

    private StalledPtyChild() {}

    public static void main(String[] args) throws Exception {
        Path result = Path.of(args[0]);
        Terminal t = BufferedTerminal.system();
        record(result, "terminal " + t.getClass().getName());
        Thread agent = Thread.ofPlatform().name("agent").start(() -> {
            long t0 = System.nanoTime();
            String line = "x".repeat(1023) + "\n";
            for (int i = 0; i < 2048; i++) {
                t.writer().print(line);
                t.flush();
            }
            record(result, "wrote " + (System.nanoTime() - t0) / 1_000_000);
        });
        agent.join(30_000);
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
