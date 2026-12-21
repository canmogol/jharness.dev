package dev.jharness.events;

import java.util.concurrent.TimeUnit;

/**
 * Spec 183 (D-219): the time the host's timed waits read: the Esc watcher's drain and peek bounds, a model request's retry
 * back-off, the waiting line's seconds and a plugin's display gap. The product always runs on {@link #SYSTEM}; a test
 * passes a simulated clock ({@code dev.jharness.testing.SimClock}) whose time moves only when the test moves it, so a
 * wait ends at the step the test chose and not when a busy machine gets to it.
 *
 * <p>Every wait through it can wake early (a notify, an interrupt, a simulated step), so callers loop on their own
 * deadline, read from {@link #nanoTime}.
 */
public interface HostClock {

    /** The real clock: {@link System#nanoTime}, {@link System#currentTimeMillis}, {@link Thread#sleep} and {@link Object#wait}. */
    HostClock SYSTEM = new SystemClock();

    /** A monotonic time in nanoseconds, for deadlines; as {@link System#nanoTime}. */
    long nanoTime();

    /** The wall clock in milliseconds since the epoch; as {@link System#currentTimeMillis}. */
    long millis();

    /** Sleeps {@code ms} milliseconds; nothing when {@code ms <= 0}. */
    void sleep(long ms) throws InterruptedException;

    /**
     * Waits on {@code lock}, which the caller holds, until it is notified or {@code nanos} pass; nothing when {@code nanos
     * <= 0}. It may wake early.
     */
    void waitOn(Object lock, long nanos) throws InterruptedException;

    /** Waits at most {@code ms} milliseconds for {@code thread} to end; as {@link Thread#join(long)}. */
    void join(Thread thread, long ms) throws InterruptedException;

    /** The real clock. */
    final class SystemClock implements HostClock {

        private SystemClock() {}

        @Override
        public long nanoTime() {
            return System.nanoTime();
        }

        @Override
        public long millis() {
            return System.currentTimeMillis();
        }

        @Override
        public void sleep(long ms) throws InterruptedException {
            if (ms > 0) {
                Thread.sleep(ms);
            }
        }

        @Override
        public void waitOn(Object lock, long nanos) throws InterruptedException {
            TimeUnit.NANOSECONDS.timedWait(lock, nanos);
        }

        @Override
        public void join(Thread thread, long ms) throws InterruptedException {
            thread.join(ms);
        }

        @Override
        public String toString() {
            return "HostClock.SYSTEM";
        }
    }
}
