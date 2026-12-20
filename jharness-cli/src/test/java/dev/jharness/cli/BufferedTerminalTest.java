package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.Await;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 103, AC-10: a terminal that stops reading doesn't stall the agent. */
class BufferedTerminalTest {

    @TempDir
    Path tmp;

    /** Output that blocks every write until released, like a paused SSH session. */
    static final class Stalled extends OutputStream {
        final CountDownLatch open = new CountDownLatch(1);
        final ByteArrayOutputStream got = new ByteArrayOutputStream();

        @Override
        public void write(int b) throws IOException {
            write(new byte[] {(byte) b}, 0, 1);
        }

        @Override
        public void write(byte[] b, int off, int len) throws IOException {
            try {
                open.await();
            } catch (InterruptedException e) {
                throw new IOException(e);
            }
            synchronized (got) {
                got.write(b, off, len);
            }
        }

        String text() {
            synchronized (got) {
                return got.toString(StandardCharsets.UTF_8);
            }
        }
    }

    /** A JLine terminal whose output goes through the buffer, as the real one's pty output does. */
    static Terminal dumb(OutputStream out) throws IOException {
        return new DumbTerminal("test", "dumb", new ByteArrayInputStream(new byte[0]), out, StandardCharsets.UTF_8);
    }

    /**
     * Spec 125: the terminal {@code Main} builds, on a real pty that nobody reads, takes the agent's writes without
     * waiting. Since JLine 4.7.1 the system terminal stopped being a {@code PosixSysTerminal}, {@code around} left it
     * unbuffered, and these writes hung.
     */
    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs({
        org.junit.jupiter.api.condition.OS.LINUX,
        org.junit.jupiter.api.condition.OS.MAC
    })
    void theSystemTerminalOnAStalledPtyDoesNotStallTheAgent() throws Exception {
        Path result = tmp.resolve("result.txt");
        String jvm = ProcessHandle.current().info().command().orElseThrow();
        // python3's pty module gives the child a real pty and copies its output to a pipe this test never reads, so
        // once the pipe and the pty fill, the terminal has stopped reading, like a paused SSH session.
        ProcessBuilder pb = new ProcessBuilder(
                "python3",
                "-I",
                "-c",
                "import pty, sys; pty.spawn(sys.argv[1:])",
                jvm,
                "--enable-native-access=ALL-UNNAMED",
                "-cp",
                System.getProperty("java.class.path"),
                StalledPtyChild.class.getName(),
                result.toString());
        pb.environment().put("TERM", "xterm-256color");
        pb.redirectErrorStream(true);
        Process p = pb.start();
        try {
            Await.until(
                    "the child to build its terminal",
                    Duration.ofSeconds(30),
                    () -> read(result).contains("terminal "));
            assertTrue(!read(result).contains("DumbTerminal"), "the child got no system terminal: " + read(result));
            Await.until(
                    "the agent's writes to return while the terminal reads nothing, on "
                            + read(result).strip(),
                    Duration.ofSeconds(20),
                    () -> read(result).contains("wrote "));
            String wrote = read(result)
                    .lines()
                    .filter(l -> l.startsWith("wrote "))
                    .findFirst()
                    .orElseThrow();
            assertTrue(Long.parseLong(wrote.substring(6)) < 5_000, wrote);
            assertTrue(
                    read(result).contains("poll true"),
                    "the buffered terminal doesn't report the real one's poll(2) reads: " + read(result));
            // The terminal reads again: every line arrives, in order, through the real tty.
            ByteArrayOutputStream seen = new ByteArrayOutputStream();
            Thread.ofPlatform().daemon(true).name("pty-reader").start(() -> {
                byte[] buf = new byte[65536];
                try (var in = p.getInputStream()) {
                    for (int n; (n = in.read(buf)) > 0; ) {
                        synchronized (seen) {
                            seen.write(buf, 0, n);
                        }
                    }
                } catch (IOException e) {
                    // the child is gone
                }
            });
            Await.until(
                    "the buffer to drain into the pty",
                    Duration.ofSeconds(30),
                    () -> read(result).contains("drained"));
            // "drained" means the bytes are in the pty; python still copies them to the pipe this thread reads.
            Await.until("the last line through the pty", Duration.ofSeconds(30), () -> {
                synchronized (seen) {
                    return seen.toString(StandardCharsets.UTF_8).contains("line 2047 ");
                }
            });
            String text;
            synchronized (seen) {
                text = seen.toString(StandardCharsets.UTF_8);
            }
            int last = -1;
            for (int i = 0; i < 2048; i++) {
                int at = text.indexOf(String.format("line %04d ", i));
                assertTrue(at > last, "line " + i + " missing or out of order");
                last = at;
            }
        } finally {
            p.descendants().forEach(ProcessHandle::destroyForcibly);
            p.destroyForcibly();
        }
    }

    /**
     * Spec 186: python3 runs the command on a pty of 80 by 24, sized before the command starts (on macOS a process can't
     * size its own pty), and copies what it shows to its output.
     */
    private static final String SIZED_PTY = String.join(
            "\n",
            "import fcntl, os, pty, struct, sys, termios",
            "pid, fd = pty.fork()",
            "if pid == 0:",
            "    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))",
            "    os.execvp(sys.argv[1], sys.argv[1:])",
            "while True:",
            "    try:",
            "        b = os.read(fd, 65536)",
            "    except OSError:",
            "        break",
            "    if not b:",
            "        break",
            "    os.write(1, b)",
            "os.waitpid(pid, 0)");

    /**
     * Spec 186 (release test round 3 F-02): closing the terminal with the status rows still open, as when the window
     * closed and the TUI couldn't clear them, is quiet. JLine's close clears the status through {@code writer()}, which
     * refused once the terminal was marked closed ("Terminal has been closed"), and that became a crash report.
     */
    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs({
        org.junit.jupiter.api.condition.OS.LINUX,
        org.junit.jupiter.api.condition.OS.MAC
    })
    void closingWithTheStatusOpenIsQuiet() throws Exception {
        Path result = tmp.resolve("closing.txt");
        String jvm = ProcessHandle.current().info().command().orElseThrow();
        ProcessBuilder pb = new ProcessBuilder(
                "python3",
                "-I",
                "-c",
                SIZED_PTY,
                jvm,
                "--enable-native-access=ALL-UNNAMED",
                "-cp",
                System.getProperty("java.class.path"),
                ClosingPtyChild.class.getName(),
                result.toString());
        pb.environment().put("TERM", "xterm-256color");
        pb.redirectErrorStream(true);
        Path output = tmp.resolve("closing-output.txt");
        pb.redirectOutput(output.toFile());
        Process p = pb.start();
        try {
            try {
                Await.until(
                        "the child to close its terminal",
                        Duration.ofSeconds(30),
                        () -> read(result).contains("\nquiet") || read(result).contains("\nfailed"));
            } catch (AssertionError e) {
                String out = new String(java.nio.file.Files.readAllBytes(output), StandardCharsets.UTF_8);
                throw new AssertionError(
                        e.getMessage() + "; the child wrote: " + read(result).strip() + "; its terminal showed: "
                                + out.substring(Math.max(0, out.length() - 3000)),
                        e);
            }
            assertTrue(!read(result).contains("DumbTerminal"), "the child got no system terminal: " + read(result));
            assertTrue(read(result).contains("\nquiet") && !read(result).contains("\nfailed"), read(result));
        } finally {
            p.descendants().forEach(ProcessHandle::destroyForcibly);
            p.destroyForcibly();
        }
    }

    /** Spec 125: a terminal kind {@code around} doesn't know fails here instead of running unbuffered unnoticed. */
    @Test
    void anUnknownKindOfTerminalFailsLoudly() throws Exception {
        try (Terminal dumb = dumb(OutputStream.nullOutputStream())) {
            org.junit.jupiter.api.Assertions.assertSame(
                    dumb, BufferedTerminal.around(dumb), "a dumb terminal stays as it is");
        }
        try (Terminal other = new ExternalTerminal(
                "test",
                "xterm-256color",
                new ByteArrayInputStream(new byte[0]),
                OutputStream.nullOutputStream(),
                StandardCharsets.UTF_8)) {
            IllegalStateException e = org.junit.jupiter.api.Assertions.assertThrows(
                    IllegalStateException.class, () -> BufferedTerminal.around(other));
            assertTrue(e.getMessage().contains(ExternalTerminal.class.getName()), e.getMessage());
        }
    }

    private static String read(Path p) {
        try {
            return java.nio.file.Files.exists(p) ? java.nio.file.Files.readString(p) : "";
        } catch (IOException e) {
            return "";
        }
    }

    @Test
    void writesReturnWhileTheTerminalIsStalledAndArriveInOrderAfter() throws Exception {
        Stalled s = new Stalled();
        try (BufferedTerminal.Output o = new BufferedTerminal.Output(s, BufferedTerminal.DEFAULT_LIMIT);
                Terminal t = dumb(o)) {
            long t0 = System.nanoTime();
            for (int i = 0; i < 1000; i++) {
                t.writer().println("line " + i);
                t.flush();
            }
            assertTrue(System.nanoTime() - t0 < TimeUnit.SECONDS.toNanos(2), "writing waited for the stalled terminal");
            assertEquals("", s.text());
            s.open.countDown();
            Await.until("every line on the terminal", () -> s.text().contains("line 999\n"));
            List<String> lines = s.text().lines().toList();
            assertEquals(1000, lines.size());
            for (int i = 0; i < 1000; i++) {
                assertEquals("line " + i, lines.get(i));
            }
        }
    }

    @Test
    void aFullBufferDropsWholeWritesAndSaysSoOnce() throws Exception {
        Stalled s = new Stalled();
        try (BufferedTerminal.Output o = new BufferedTerminal.Output(s, 100);
                Terminal t = dumb(o)) {
            t.writer().print("kept 1\n");
            t.flush();
            Await.until("the drain thread to hold the first write", () -> o.pending() > 0);
            for (int i = 0; i < 50; i++) {
                t.writer().print("filler " + i + "\n");
                t.flush();
            }
            assertTrue(o.dropped() > 0, "nothing was dropped");
            s.open.countDown();
            Await.until("the notice", () -> s.text().contains("the terminal stopped reading"));
            t.writer().print("after\n");
            t.flush();
            Await.until("a write after the notice", () -> s.text().contains("after\n"));
            String out = s.text();
            assertTrue(out.startsWith("kept 1\n"), out);
            assertEquals(1, out.split("the terminal stopped reading", -1).length - 1, out);
            assertTrue(out.indexOf("after\n") > out.indexOf("stopped reading"), out);
            assertTrue(out.contains("jharness log shows every event"), out);
        }
    }

    @Test
    void aTurnFinishesWhileTheTerminalIsStalled() throws Exception {
        Stalled s = new Stalled();
        Path ws = java.nio.file.Files.createDirectories(tmp.resolve("ws"));
        try (BufferedTerminal.Output o = new BufferedTerminal.Output(s, BufferedTerminal.DEFAULT_LIMIT);
                Terminal t = dumb(o);
                Session session = Session.open(
                        tmp.resolve("home"),
                        ws,
                        Settings.defaults(),
                        Session.Access.gate(PermissionGate.allowAll()),
                        (bus, turns) -> ReplayProvider.ofReplies(
                                List.of("```js\napi.writeFile('a.txt', 'x'.repeat(10))\n```", "Done."), bus, turns))) {
            try {
                Tui tui = new Tui(t, null, java.util.Map.of());
                session.bus().subscribe(tui::onEvent);
                TurnResult r = java.util.concurrent.CompletableFuture.supplyAsync(
                                () -> session.loop().turn("go", d -> {}))
                        .get(20, TimeUnit.SECONDS);
                assertEquals("done", r.stopReason(), "the turn finished while the terminal read nothing");
                assertEquals("", s.text());
                s.open.countDown();
                Await.until("the turn's output on the terminal", () -> s.text().contains("a.txt"));
            } finally {
                // Closing the session prints too; a stalled terminal would hang the cleanup of a failed test.
                s.open.countDown();
            }
        }
    }
}
