package dev.jharness.cli;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.function.IntConsumer;
import java.util.function.IntSupplier;

import org.jline.terminal.Attributes;
import org.jline.terminal.Cursor;
import org.jline.terminal.MouseEvent;
import org.jline.terminal.Size;
import org.jline.terminal.Terminal;
import org.jline.utils.ColorPalette;
import org.jline.utils.Curses;
import org.jline.utils.InfoCmp;
import org.jline.utils.NonBlockingReader;

/**
 * Spec 103, AC-10: a terminal that stops reading (a paused SSH session, a stopped tmux client, a full pipe) never
 * stalls the agent. Everything written to the terminal goes into a buffer that one {@code jharness-terminal} thread
 * writes out, in order, so only that thread waits for the terminal. Reading, size, signals and attributes go straight
 * to the real terminal.
 *
 * <p>If the terminal stays stalled until the buffer holds {@link #DEFAULT_LIMIT} bytes, further writes are dropped
 * whole. When the terminal reads again, one notice says how much was not shown; the session log has every event.
 */
final class BufferedTerminal implements Terminal {

    static final int DEFAULT_LIMIT = 8 << 20;
    private static final Duration CLOSE_WAIT = Duration.ofSeconds(2);

    private final Terminal real;
    private final Output output;
    private final PrintWriter writer;

    BufferedTerminal(Terminal real) {
        this(real, DEFAULT_LIMIT);
    }

    BufferedTerminal(Terminal real, int limit) {
        this.real = real;
        this.output = new Output(real.output(), limit);
        Charset cs = real.outputEncoding() != null ? real.outputEncoding() : StandardCharsets.UTF_8;
        this.writer = new PrintWriter(new OutputStreamWriter(output, cs), false);
    }

    /** Bytes written but not yet taken by the terminal. */
    long pending() {
        return output.pending();
    }

    /** Bytes dropped because the buffer was full, since the last notice. */
    long dropped() {
        return output.dropped();
    }

    // --- Output: through the buffer ---

    @Override
    public PrintWriter writer() {
        return writer;
    }

    @Override
    public OutputStream output() {
        return output;
    }

    @Override
    public void flush() {
        writer.flush();
    }

    @Override
    public boolean puts(InfoCmp.Capability capability, Object... params) {
        String s = real.getStringCapability(capability);
        if (s == null) {
            return false;
        }
        Curses.tputs(writer, s, params);
        return true;
    }

    @Override
    public void close() throws IOException {
        writer.flush();
        output.close();
        real.close();
    }

    // --- Everything else: the real terminal ---

    @Override
    public String getName() {
        return real.getName();
    }

    @Override
    public SignalHandler handle(Signal signal, SignalHandler handler) {
        return real.handle(signal, handler);
    }

    @Override
    public void raise(Signal signal) {
        real.raise(signal);
    }

    @Override
    public NonBlockingReader reader() {
        return real.reader();
    }

    @Override
    public Charset encoding() {
        return real.encoding();
    }

    @Override
    public Charset inputEncoding() {
        return real.inputEncoding();
    }

    @Override
    public Charset outputEncoding() {
        return real.outputEncoding();
    }

    @Override
    public InputStream input() {
        return real.input();
    }

    @Override
    public boolean canPauseResume() {
        return real.canPauseResume();
    }

    @Override
    public void pause() {
        real.pause();
    }

    @Override
    public void pause(boolean wait) throws InterruptedException {
        real.pause(wait);
    }

    @Override
    public void resume() {
        real.resume();
    }

    @Override
    public boolean paused() {
        return real.paused();
    }

    @Override
    public Attributes enterRawMode() {
        return real.enterRawMode();
    }

    @Override
    public boolean echo() {
        return real.echo();
    }

    @Override
    public boolean echo(boolean echo) {
        return real.echo(echo);
    }

    @Override
    public Attributes getAttributes() {
        return real.getAttributes();
    }

    @Override
    public void setAttributes(Attributes attr) {
        real.setAttributes(attr);
    }

    @Override
    public Size getSize() {
        return real.getSize();
    }

    @Override
    public void setSize(Size size) {
        real.setSize(size);
    }

    @Override
    public Size getBufferSize() {
        return real.getBufferSize();
    }

    @Override
    public String getType() {
        return real.getType();
    }

    @Override
    public boolean getBooleanCapability(InfoCmp.Capability capability) {
        return real.getBooleanCapability(capability);
    }

    @Override
    public Integer getNumericCapability(InfoCmp.Capability capability) {
        return real.getNumericCapability(capability);
    }

    @Override
    public String getStringCapability(InfoCmp.Capability capability) {
        return real.getStringCapability(capability);
    }

    @Override
    public Cursor getCursorPosition(IntConsumer discarded) {
        // The query is written by the real terminal; what was buffered goes first, or the answer would describe an old screen.
        writer.flush();
        output.awaitEmpty(CLOSE_WAIT);
        return real.getCursorPosition(discarded);
    }

    @Override
    public boolean hasMouseSupport() {
        return real.hasMouseSupport();
    }

    @Override
    public boolean trackMouse(MouseTracking tracking) {
        writer.flush();
        output.awaitEmpty(CLOSE_WAIT);
        return real.trackMouse(tracking);
    }

    @Override
    public MouseTracking getCurrentMouseTracking() {
        return real.getCurrentMouseTracking();
    }

    @Override
    public MouseEvent readMouseEvent() {
        return real.readMouseEvent();
    }

    @Override
    public MouseEvent readMouseEvent(IntSupplier reader) {
        return real.readMouseEvent(reader);
    }

    @Override
    public MouseEvent readMouseEvent(String prefix) {
        return real.readMouseEvent(prefix);
    }

    @Override
    public MouseEvent readMouseEvent(IntSupplier reader, String prefix) {
        return real.readMouseEvent(reader, prefix);
    }

    @Override
    public boolean hasFocusSupport() {
        return real.hasFocusSupport();
    }

    @Override
    public boolean trackFocus(boolean tracking) {
        writer.flush();
        output.awaitEmpty(CLOSE_WAIT);
        return real.trackFocus(tracking);
    }

    @Override
    public ColorPalette getPalette() {
        return real.getPalette();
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
            while ((size > 0 || writing) && !closed) {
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
                    skipped = chunks.isEmpty() && batch.length == 0 ? dropped : 0;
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
