package dev.jharness.cli;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;
import org.jline.terminal.Attributes;
import org.jline.terminal.Size;
import org.jline.terminal.Sized;
import org.jline.terminal.Terminal;
import org.jline.terminal.TerminalBuilder;
import org.jline.terminal.impl.AbstractUnixSysTerminal;
import org.jline.terminal.impl.DumbTerminal;
import org.jline.utils.NonBlockingReader;

/**
 * Spec 103, AC-10: a terminal that stops reading (a paused SSH session, a stopped tmux client, a full pipe) never
 * stalls the agent. Everything written to the terminal goes into a buffer ({@link Output}) that one
 * {@code jharness-terminal} thread writes out, in order, so only that thread waits for the terminal.
 *
 * <p>Spec 125: since JLine 4.7.1 the system terminal is a flattened {@code AbstractUnixSysTerminal} (on Linux and
 * macOS, the FFM provider's {@code FfmUnixSysTerminal}) with no pty to put the buffer in. {@link Sys} is a JLine
 * system terminal of the same kind whose {@code writer()} and {@code output()} are the buffer, so the status line,
 * redraws and cursor queries all write through it in order. Input, size, signals and attributes are the real
 * terminal's.
 *
 * <p>If the terminal stays stalled until the buffer holds {@link #DEFAULT_LIMIT} bytes, further writes are dropped
 * whole. When the terminal reads again, one notice says how much was not shown; the session log has every event.
 */
final class BufferedTerminal {

    static final int DEFAULT_LIMIT = 8 << 20;
    private static final Duration CLOSE_WAIT = Duration.ofSeconds(2);

    private BufferedTerminal() {}

    /** The system terminal JHarness runs in, with its output buffered. */
    static Terminal system() throws IOException {
        // The buffered terminal registers the native signal handlers itself; the real one only reads and sets the tty.
        // JLine's builder probes the terminal for grapheme clusters (and with it the terminal's modes) and turns the
        // mode on; that state lives in the terminal object, so it is done here for the one the TUI uses, before any
        // reader runs, and not for the real one.
        Terminal real = TerminalBuilder.builder()
                .system(true)
                .provider("ffm")
                .nativeSignals(false)
                .graphemeCluster(false)
                .build();
        Terminal t = around(real);
        if (buffered(t) && t.supportsGraphemeClusterMode()) {
            t.setGraphemeClusterMode(true, false);
        }
        return t;
    }

    /**
     * The same terminal as {@code sys}, with its output buffered. A dumb terminal (not a tty) is returned as it is.
     * Any other kind means JLine changed what it builds: tests (run with assertions on) fail, and the binary says so
     * on stderr and runs unbuffered rather than not at all. Build {@code sys} without native signals, as
     * {@link #system()} does: the wrapper registers them.
     */
    static Terminal around(Terminal sys) throws IOException {
        if (sys instanceof AbstractUnixSysTerminal real) {
            return new Sys(real, DEFAULT_LIMIT);
        }
        if (sys instanceof DumbTerminal) {
            return sys;
        }
        String problem = "jharness: can't buffer a " + sys.getClass().getName()
                + "; a terminal that stops reading will stall the agent";
        if (BufferedTerminal.class.desiredAssertionStatus()) {
            throw new IllegalStateException(problem);
        }
        System.err.println(problem);
        return sys;
    }

    /** True when {@code t} writes through the buffer. */
    static boolean buffered(Terminal t) {
        return t instanceof Sys;
    }

    /**
     * A JLine system terminal over the real one: output goes to an {@link Output}; attributes, size, input and the
     * reader are the real terminal's, and signals raised there (software signals, read from the input) reach the
     * handlers set here. The streams this class's JLine base opens on the tty itself are never used.
     */
    static final class Sys extends AbstractUnixSysTerminal {
        private static final String FFM_TERMINAL = "org.jline.terminal.impl.ffm.FfmUnixSysTerminal";
        private final AbstractUnixSysTerminal real;
        private final Output out;
        private final PrintWriter writer;

        Sys(AbstractUnixSysTerminal real, int limit) throws IOException {
            super(
                    real.getProvider(),
                    real.getSystemStream(),
                    real.getName(),
                    real.getType(),
                    real.encoding(),
                    real.inputEncoding(),
                    real.outputEncoding(),
                    true,
                    SignalHandler.SIG_DFL,
                    real.getAttributes());
            this.real = real;
            // The real terminal's own stream, under the buffer: from now on only the drain thread writes to it.
            this.out = new Output(real.output(), limit);
            this.writer = new PrintWriter(new OutputStreamWriter(out, outputEncoding()));
        }

        @Override
        protected Attributes doGetAttributes() {
            return real.getAttributes();
        }

        @Override
        protected void doSetAttributes(Attributes attr) {
            try {
                real.setAttributes(attr);
            } catch (IllegalStateException e) {
                // The real terminal closed first (JLine's shutdown hooks run in any order) and restored the tty itself.
            }
        }

        @Override
        protected Size doGetSize() {
            return real.getSize();
        }

        @Override
        protected void doSetSize(Sized size) {
            real.setSize(size);
        }

        /**
         * Reads go to the real terminal's input, which JLine's FFM terminal reads with {@code poll(2)}, so its timeouts
         * hold. JLine asks this when it probes the terminal's modes (synchronized output, grapheme clusters): with it,
         * the probe runs on the caller's thread as it does on the real terminal, not on a side thread with a hard
         * deadline. The real terminal can't be asked ({@code hasPollSupport} is protected), so the FFM terminal is
         * named; spec 125's pty test checks it.
         */
        @Override
        protected boolean hasPollSupport() {
            return FFM_TERMINAL.equals(real.getClass().getName());
        }

        @Override
        public SignalHandler handle(Signal signal, SignalHandler handler) {
            SignalHandler prev = super.handle(signal, handler);
            real.handle(signal, handler);
            return prev;
        }

        @Override
        public NonBlockingReader reader() {
            checkClosed();
            return real.reader();
        }

        @Override
        public InputStream input() {
            checkClosed();
            return real.input();
        }

        /**
         * Spec 186 (release test round 3 F-02): no {@code checkClosed} here. When the window closes, JLine's shutdown hook
         * closes this terminal while the TUI is still ending; its last writes (the status rows' clearing in a second
         * close, a line above the prompt) then reached a closed terminal and became crash reports. They go to the
         * closed buffer, which drops them.
         */
        @Override
        public PrintWriter writer() {
            return writer;
        }

        @Override
        public OutputStream output() {
            checkClosed();
            return out;
        }

        Output buffer() {
            return out;
        }

        @Override
        protected void doClose() throws IOException {
            if (closed) {
                // Spec 186: closed already (the shutdown hook, then Main): the status rows were cleared then.
                return;
            }
            try {
                super.doClose();
            } finally {
                try {
                    writer.flush();
                    out.close();
                } finally {
                    real.close();
                }
            }
        }
    }

    /** The buffer and the thread that empties it into the real terminal. */
    static final class Output extends OutputStream {

        private final OutputStream real;
        private final int limit;
        private final ArrayDeque<byte[]> chunks = new ArrayDeque<>();
        private final Thread drainer;
        private long size;
        private long dropped;
        private boolean writing;
        private boolean closed;

        Output(OutputStream real, int limit) {
            this.real = real;
            this.limit = limit;
            this.drainer =
                    Thread.ofPlatform().name("jharness-terminal").daemon(true).start(this::drain);
        }

        @Override
        public void write(int b) {
            write(new byte[] {(byte) b}, 0, 1);
        }

        @Override
        public synchronized void write(byte[] b, int off, int len) {
            if (len == 0 || closed) {
                return;
            }
            if (dropped > 0 || size + len > limit) {
                // Whole writes are dropped, and nothing after a drop is kept until the notice, so the screen never
                // shows a later write next to a gap it doesn't mention.
                dropped += len;
                return;
            }
            byte[] copy = new byte[len];
            System.arraycopy(b, off, copy, 0, len);
            chunks.addLast(copy);
            size += len;
            notifyAll();
        }

        @Override
        public void flush() {
            // The drain thread flushes the real terminal after each batch.
        }

        synchronized long pending() {
            return size;
        }

        synchronized long dropped() {
            return dropped;
        }

        /** Waits, up to {@code limit}, until the terminal has taken everything written so far. */
        synchronized boolean awaitEmpty(Duration limit) {
            long end = System.nanoTime() + limit.toNanos();
            while ((size > 0 || writing || dropped > 0) && !closed) {
                long left = end - System.nanoTime();
                if (left <= 0) {
                    return false;
                }
                try {
                    wait(Math.max(1, left / 1_000_000));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
            return true;
        }

        /** Gives the terminal up to two seconds to take what is buffered, then stops; later writes are ignored. */
        @Override
        public void close() {
            awaitEmpty(CLOSE_WAIT);
            synchronized (this) {
                closed = true;
                notifyAll();
            }
            drainer.interrupt();
        }

        private void drain() {
            while (true) {
                byte[][] batch;
                long skipped;
                synchronized (this) {
                    while (chunks.isEmpty() && dropped == 0 && !closed) {
                        try {
                            wait();
                        } catch (InterruptedException e) {
                            return;
                        }
                    }
                    if (closed) {
                        return;
                    }
                    batch = chunks.toArray(new byte[0][]);
                    chunks.clear();
                    skipped = batch.length == 0 ? dropped : 0;
                    writing = true;
                }
                long written = 0;
                try {
                    for (byte[] c : batch) {
                        real.write(c);
                        written += c.length;
                    }
                    if (skipped > 0) {
                        real.write(notice(skipped));
                    }
                    real.flush();
                } catch (IOException e) {
                    // The terminal is gone; there is nobody to tell.
                }
                synchronized (this) {
                    size -= written;
                    if (skipped > 0) {
                        dropped -= skipped;
                    }
                    writing = false;
                    notifyAll();
                }
            }
        }

        static byte[] notice(long skipped) {
            return ("\u001b[0m\r\n▸ the terminal stopped reading; " + skipped
                            + " bytes of output were not shown (jharness log shows every event)\r\n")
                    .getBytes(StandardCharsets.UTF_8);
        }
    }
}
