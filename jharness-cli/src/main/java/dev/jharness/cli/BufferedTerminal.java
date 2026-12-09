package dev.jharness.cli;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;

import org.jline.terminal.Attributes;
import org.jline.terminal.Size;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.AbstractPosixTerminal;
import org.jline.terminal.impl.PosixSysTerminal;
import org.jline.terminal.spi.Pty;
import org.jline.terminal.spi.SystemStream;
import org.jline.terminal.spi.TerminalProvider;

/**
 * Spec 103, AC-10: a terminal that stops reading (a paused SSH session, a stopped tmux client, a full pipe) never
 * stalls the agent. Everything written to the terminal goes into a buffer ({@link Output}) that one
 * {@code jharness-terminal} thread writes out, in order, so only that thread waits for the terminal.
 *
 * <p>The buffer sits under JLine's own system terminal, in the pty's output, so the terminal stays a JLine
 * {@code PosixSysTerminal}: the status line, redraws and cursor queries all write through it in order. Input, size,
 * signals and attributes are the real pty's.
 *
 * <p>If the terminal stays stalled until the buffer holds {@link #DEFAULT_LIMIT} bytes, further writes are dropped
 * whole. When the terminal reads again, one notice says how much was not shown; the session log has every event.
 */
final class BufferedTerminal {

    static final int DEFAULT_LIMIT = 8 << 20;
    private static final Duration CLOSE_WAIT = Duration.ofSeconds(2);

    private BufferedTerminal() {}

    /** The system terminal JHarness runs in, as {@code Main} builds it, with its output buffered. */
    static Terminal system() throws IOException {
        return around(org.jline.terminal.TerminalBuilder.builder().system(true).provider("ffm").build());
    }

    /**
     * The same terminal as {@code sys}, with its output buffered: a new JLine terminal over {@code sys}'s pty, so
     * {@code Status} and everything else JLine offers still work. {@code sys} is only used for its pty; closing the
     * returned terminal closes the pty. A terminal that isn't a POSIX system terminal (not a tty, or a dumb terminal)
     * is returned as it is.
     */
    static Terminal around(Terminal sys) throws IOException {
        if (!(sys instanceof AbstractPosixTerminal p) || !(sys instanceof PosixSysTerminal)) {
            return sys;
        }
        Pty pty = p.getPty();
        return new PosixSysTerminal(sys.getName(), sys.getType(), new Buffered(pty, DEFAULT_LIMIT), sys.encoding(), sys.inputEncoding(),
                sys.outputEncoding(), true, Terminal.SignalHandler.SIG_DFL);
    }

    /** The real pty, with its terminal-side output going through an {@link Output}. */
    static final class Buffered implements Pty {
        private final Pty real;
        private final int limit;
        private Output output;

        Buffered(Pty real, int limit) {
            this.real = real;
            this.limit = limit;
        }

        @Override
        public synchronized OutputStream getSlaveOutput() throws IOException {
            if (output == null) {
                output = new Output(real.getSlaveOutput(), limit);
            }
            return output;
        }

        @Override
        public InputStream getMasterInput() throws IOException {
            return real.getMasterInput();
        }

        @Override
        public OutputStream getMasterOutput() throws IOException {
            return real.getMasterOutput();
        }

        @Override
        public InputStream getSlaveInput() throws IOException {
            return real.getSlaveInput();
        }

        @Override
        public Attributes getAttr() throws IOException {
            return real.getAttr();
        }

        @Override
        public void setAttr(Attributes attr) throws IOException {
            real.setAttr(attr);
        }

        @Override
        public Size getSize() throws IOException {
            return real.getSize();
        }

        @Override
        public void setSize(org.jline.terminal.Sized size) throws IOException {
            real.setSize(size);
        }

        @Override
        public SystemStream getSystemStream() {
            return real.getSystemStream();
        }

        @Override
        public TerminalProvider getProvider() {
            return real.getProvider();
        }

        @Override
        public void close() throws IOException {
            Output o;
            synchronized (this) {
                o = output;
            }
            if (o != null) {
                o.close();
            }
            real.close();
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
            this.drainer = Thread.ofPlatform().name("jharness-terminal").daemon(true).start(this::drain);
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
                    + " bytes of output were not shown (jharness log shows every event)\r\n").getBytes(StandardCharsets.UTF_8);
        }
    }
}
