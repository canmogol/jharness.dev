package dev.jharness.cli;

import java.io.InterruptedIOException;

import org.jline.utils.NonBlockingReader;

import dev.jharness.testing.SimClock;

/**
 * Spec 183: a terminal's keys timed by a {@link SimClock}. A read with a timeout waits on the simulated clock, so it
 * expires only when the test moves time past it; {@link #type} hands keys to a waiting read at once.
 */
final class SimReader extends NonBlockingReader {

    private final SimClock clock;
    private final StringBuilder buffer = new StringBuilder();
    private boolean ended;
    /** Reads waiting for a key now. */
    private int waiting;

    SimReader(SimClock clock) {
        this.clock = clock;
    }

    /** Keys typed now, all at once. */
    synchronized void type(String keys) {
        buffer.append(keys);
        notifyAll();
    }

    /** The end of input: a read waiting returns EOF. */
    synchronized void end() {
        ended = true;
        notifyAll();
    }

    /** The keys typed and not read yet. */
    synchronized String left() {
        return buffer.toString();
    }

    /** Takes the keys typed and not read yet, as a question reading the terminal would. */
    synchronized String takeAll() {
        String s = buffer.toString();
        buffer.setLength(0);
        return s;
    }

    /**
     * Whether no read is about to take a key: nothing is typed, or no read waits (the watcher paused). A read that waits
     * with keys typed is woken but hasn't run yet.
     */
    synchronized boolean settled() {
        return buffer.isEmpty() || waiting == 0;
    }

    @Override
    public synchronized int available() {
        return buffer.length();
    }

    @Override
    protected synchronized int read(long timeout, boolean isPeek) throws InterruptedIOException {
        long end = timeout > 0 ? clock.nanoTime() + timeout * 1_000_000L : Long.MAX_VALUE;
        try {
            while (buffer.isEmpty() && !ended) {
                if (timeout <= 0) {
                    wait();
                    continue;
                }
                long left = end - clock.nanoTime();
                if (left <= 0) {
                    return READ_EXPIRED;
                }
                waiting++;
                try {
                    clock.waitOn(this, left);
                } finally {
                    waiting--;
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new InterruptedIOException();
        }
        if (buffer.isEmpty()) {
            return EOF;
        }
        char c = buffer.charAt(0);
        if (!isPeek) {
            buffer.deleteCharAt(0);
        }
        return c;
    }

    @Override
    public synchronized int readBuffered(char[] b, int off, int len, long timeout) throws InterruptedIOException {
        int c = read(timeout, false);
        if (c < 0) {
            return c;
        }
        b[off] = (char) c;
        int n = 1;
        while (n < len && !buffer.isEmpty()) {
            b[off + n++] = buffer.charAt(0);
            buffer.deleteCharAt(0);
        }
        return n;
    }
}
