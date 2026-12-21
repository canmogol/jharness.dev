package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import org.jline.utils.FastBufferedOutputStream;
import org.junit.jupiter.api.Test;

/**
 * Spec 121 review (the waiting line on macOS): the terminal's output buffer is JLine's {@link FastBufferedOutputStream},
 * as in its system terminals, and JLine's display writes into it directly. A flush from another thread while a draw waits
 * on a slow terminal sends the buffer twice; through {@link LockedWriter} it waits for the draw instead.
 */
class LockedWriterTest {

    /** A terminal that takes its first write only when told to; later writes go through at once. */
    private static final class SlowTerminal extends OutputStream {
        final ByteArrayOutputStream got = new ByteArrayOutputStream();
        final CountDownLatch writing = new CountDownLatch(1);
        final CountDownLatch go = new CountDownLatch(1);
        private boolean first = true;

        @Override
        public void write(int b) {
            write(new byte[] {(byte) b}, 0, 1);
        }

        @Override
        public void write(byte[] b, int off, int len) {
            boolean wait;
            synchronized (this) {
                wait = first;
                first = false;
            }
            if (wait) {
                writing.countDown();
                try {
                    assertTrue(go.await(10, TimeUnit.SECONDS));
                } catch (InterruptedException e) {
                    throw new AssertionError(e);
                }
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

    private static String drawWhileAnotherThreadFlushes(boolean locked) throws Exception {
        SlowTerminal term = new SlowTerminal();
        FastBufferedOutputStream output = new FastBufferedOutputStream(term);
        PrintWriter writer = new PrintWriter(new OutputStreamWriter(output, StandardCharsets.UTF_8));
        ReentrantLock lock = new ReentrantLock();
        // JLine's display: under the reader's lock, the prompt's bytes straight into the output buffer, then a flush.
        Thread draw = Thread.ofPlatform().start(() -> {
            lock.lock();
            try {
                output.write("PROMPT".getBytes(StandardCharsets.UTF_8));
                output.flush();
            } catch (java.io.IOException e) {
                throw new AssertionError(e);
            } finally {
                lock.unlock();
            }
        });
        assertTrue(term.writing.await(10, TimeUnit.SECONDS));
        // A turn's output on another thread flushes the terminal's writer meanwhile.
        Writer other = locked ? new LockedWriter(writer, lock) : writer;
        Thread flush = Thread.ofPlatform().start(() -> {
            try {
                other.flush();
            } catch (java.io.IOException e) {
                throw new AssertionError(e);
            }
        });
        if (locked) {
            dev.jharness.testing.Await.until("the flush waits for the draw", () -> lock.hasQueuedThread(flush));
        } else {
            flush.join(10_000);
        }
        term.go.countDown();
        draw.join(10_000);
        flush.join(10_000);
        return term.text();
    }

    @Test
    void aFlushDuringADrawWaitsForIt() throws Exception {
        assertEquals("PROMPTPROMPT", drawWhileAnotherThreadFlushes(false), "unlocked, the prompt goes out twice");
        assertEquals("PROMPT", drawWhileAnotherThreadFlushes(true), "under the reader's lock it goes out once");
    }

    @Test
    void theTuiWritesUnderTheReadersLock() throws Exception {
        var in = new java.io.PipedOutputStream();
        var pin = new java.io.PipedInputStream(in);
        var t = new org.jline.terminal.impl.ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                pin,
                new ByteArrayOutputStream(),
                StandardCharsets.UTF_8,
                org.jline.terminal.Terminal.SignalHandler.SIG_DFL,
                false,
                new org.jline.terminal.Attributes(),
                org.jline.terminal.Size.of(80, 24));
        TuiReader r = new TuiReader(t, "test", java.util.Map.of());
        assertSame(r.outputLock(), r.outputLock());
        LockedWriter w = new LockedWriter(t.writer(), r.outputLock());
        Thread writer;
        r.outputLock().lock();
        try {
            writer = Thread.ofPlatform().start(() -> {
                try {
                    w.write("x");
                    w.flush();
                } catch (java.io.IOException e) {
                    throw new AssertionError(e);
                }
            });
            dev.jharness.testing.Await.until(
                    "the write waits for the lock", () -> ((ReentrantLock) r.outputLock()).hasQueuedThread(writer));
        } finally {
            r.outputLock().unlock();
        }
        writer.join(10_000);
        assertFalse(writer.isAlive());
        t.close();
        in.close();
    }
}
