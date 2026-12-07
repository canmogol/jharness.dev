package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.Await;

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

    @Test
    void writesReturnWhileTheTerminalIsStalledAndArriveInOrderAfter() throws Exception {
        Stalled s = new Stalled();
        try (BufferedTerminal.Output o = new BufferedTerminal.Output(s, BufferedTerminal.DEFAULT_LIMIT); Terminal t = dumb(o)) {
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
        try (BufferedTerminal.Output o = new BufferedTerminal.Output(s, 100); Terminal t = dumb(o)) {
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
                Session session = Session.open(tmp.resolve("home"), ws, Settings.defaults(), Session.Access.gate(PermissionGate.allowAll()),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of("```js\napi.writeFile('a.txt', 'x'.repeat(10))\n```", "Done."), bus, turns))) {
            try {
                Tui tui = new Tui(t, null, java.util.Map.of());
                session.bus().subscribe(tui::onEvent);
                TurnResult r = java.util.concurrent.CompletableFuture.supplyAsync(() -> session.loop().turn("go", d -> {}))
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
