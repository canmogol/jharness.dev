package dev.jharness.llm;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.time.Duration;
import java.util.concurrent.locks.LockSupport;

/**
 * Spec 163: closes a response body that sends nothing for {@code limit}, so a stream that stalls after its headers ends the
 * call instead of hanging the turn. The request timeout only covers the wait for the headers.
 */
final class IdleWatch extends FilterInputStream {

    private final long limitNanos;
    private volatile long last = System.nanoTime();
    private volatile boolean done;
    private volatile boolean fired;
    private final Thread watcher;

    IdleWatch(InputStream in, Duration limit) {
        super(in);
        limitNanos = limit.toNanos();
        watcher = Thread.ofVirtual().name("jharness-model-idle").start(this::watch);
    }

    private void watch() {
        while (!done) {
            long left = last + limitNanos - System.nanoTime();
            if (left <= 0) {
                fired = true;
                try {
                    in.close();
                } catch (IOException ignored) {
                    // Closing ends the blocked read.
                }
                return;
            }
            LockSupport.parkNanos(this, left);
        }
    }

    /** @return true if the stream was closed because it sent nothing for the limit */
    boolean fired() {
        return fired;
    }

    @Override
    public int read() throws IOException {
        int b = super.read();
        last = System.nanoTime();
        return b;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
        int n = super.read(b, off, len);
        last = System.nanoTime();
        return n;
    }

    @Override
    public void close() throws IOException {
        done = true;
        LockSupport.unpark(watcher);
        super.close();
    }
}
