package dev.jharness.testing;

import dev.jharness.events.HostClock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.locks.LockSupport;
import java.util.function.BooleanSupplier;

/**
 * Spec 183 (D-219): a simulated {@link HostClock}. Its time stands still until the test moves it, so a timed wait in the
 * code under test (a sleep, a wait on a lock, a join) ends at the step the test chose, never because a busy machine took
 * long. Every thread waiting on it is <em>parked</em>; the test sees which ones ({@link #isParked}), moves time by a
 * given amount ({@link #advance}) or to the next deadline, waking one waiter at a time ({@link #advanceToNext}), and runs
 * threads until a condition holds, moving time only when all of them are parked ({@link #runUntil}). Shared from
 * {@code jharness-events}' test jar.
 *
 * <p>Waiters with the same deadline wake in the order they started waiting. A wait ends early when its lock is notified,
 * or its thread interrupted, as a real one does.
 */
public final class SimClock implements HostClock {

    /** The wall clock it starts at: 2026-01-01T00:00:00Z, so every run reads the same times. */
    public static final long START_MILLIS = 1_767_225_600_000L;
    /** The monotonic time it starts at; any value works, as only differences count. */
    private static final long START_NANOS = 1_000_000_000_000L;
    /** How long {@link #runUntil} lets a run take in real time before it fails. */
    private static final Duration LIMIT = Duration.ofSeconds(30);

    private final Object state = new Object();
    /** Guarded by {@link #state}; written only under it, read without it. */
    private volatile long now = START_NANOS;

    private long order;
    private final List<Waiter> waiters = new ArrayList<>();

    /** One thread waiting on the clock. */
    private static final class Waiter {
        final Thread thread = Thread.currentThread();
        /** The lock it waits on; null for a sleep or a join, which wait on the waiter itself. */
        final Object lock;
        /** The thread it joins, or null. */
        final Thread joins;

        final long deadline;
        final long seq;
        volatile boolean released;

        Waiter(Object lock, Thread joins, long deadline, long seq) {
            this.lock = lock;
            this.joins = joins;
            this.deadline = deadline;
            this.seq = seq;
        }

        /** Whether it still waits for the clock: not released, and not a join whose thread ended. */
        boolean waiting() {
            return !released && (joins == null || joins.isAlive());
        }
    }

    @Override
    public long nanoTime() {
        return now;
    }

    @Override
    public long millis() {
        return START_MILLIS + (now - START_NANOS) / 1_000_000L;
    }

    /** The simulated time passed since the clock started. */
    public Duration elapsed() {
        return Duration.ofNanos(now - START_NANOS);
    }

    @Override
    public void sleep(long ms) throws InterruptedException {
        if (ms <= 0) {
            return;
        }
        Waiter w = park(null, null, ms * 1_000_000L);
        try {
            synchronized (w) {
                while (!w.released) {
                    w.wait();
                }
            }
        } finally {
            unpark(w);
        }
    }

    @Override
    @SuppressWarnings("WaitNotInLoop") // waitOn may wake early by contract; its callers loop on their own deadline
    public void waitOn(Object lock, long nanos) throws InterruptedException {
        if (nanos <= 0) {
            return;
        }
        // The caller holds the lock from here into wait(), so a release (which notifies under the lock) can't be
        // missed.
        Waiter w = park(lock, null, nanos);
        try {
            if (!w.released) {
                lock.wait();
            }
        } finally {
            unpark(w);
        }
    }

    @Override
    public void join(Thread thread, long ms) throws InterruptedException {
        if (!thread.isAlive()) {
            return;
        }
        Waiter w = park(null, thread, Math.max(1, ms) * 1_000_000L);
        try {
            synchronized (w) {
                // The thread's end has no notify to wait for; a short real poll sees it.
                while (!w.released && thread.isAlive()) {
                    w.wait(1);
                }
            }
        } finally {
            unpark(w);
        }
    }

    private Waiter park(Object lock, Thread joins, long nanos) {
        synchronized (state) {
            Waiter w = new Waiter(lock, joins, now + nanos, order++);
            waiters.add(w);
            return w;
        }
    }

    private void unpark(Waiter w) {
        synchronized (state) {
            waiters.remove(w);
        }
    }

    private static void release(Waiter w) {
        w.released = true;
        Object m = w.lock != null ? w.lock : w;
        synchronized (m) {
            m.notifyAll();
        }
    }

    /** Moves time by {@code d}, waking every waiter whose deadline it reaches, earliest first. */
    public void advance(Duration d) {
        if (d.isNegative()) {
            throw new IllegalArgumentException("time only moves forward: " + d);
        }
        List<Waiter> due = new ArrayList<>();
        synchronized (state) {
            now += d.toNanos();
            for (Waiter w : waiters) {
                if (w.waiting() && w.deadline <= now) {
                    due.add(w);
                }
            }
        }
        due.sort(Comparator.comparingLong((Waiter w) -> w.deadline).thenComparingLong(w -> w.seq));
        due.forEach(SimClock::release);
    }

    /**
     * Moves time to the earliest deadline of a waiting thread (not back, if it has passed) and wakes that one waiter only,
     * so two waits that end at the same time still end one after the other, in the order they started.
     *
     * @return false when no thread waits
     */
    public boolean advanceToNext() {
        Waiter next = null;
        synchronized (state) {
            for (Waiter w : waiters) {
                if (w.waiting()
                        && (next == null
                                || w.deadline < next.deadline
                                || (w.deadline == next.deadline && w.seq < next.seq))) {
                    next = w;
                }
            }
            if (next == null) {
                return false;
            }
            now = Math.max(now, next.deadline);
        }
        release(next);
        return true;
    }

    /**
     * Moves time to {@code at} after the start, one deadline at a time: each waiter whose deadline comes first wakes
     * alone, and the threads settle ({@link #awaitQuiet}) before the next. A wait that ends exactly at {@code at} ends
     * before whatever the test does next at that time.
     */
    public void stepTo(Duration at, BooleanSupplier quiet, Thread... threads) {
        long target = START_NANOS + at.toNanos();
        if (target < now) {
            throw new IllegalArgumentException(
                    "time only moves forward: +" + at.toMillis() + " ms is before " + describe());
        }
        awaitQuiet(quiet, threads);
        while (nextDeadline() <= target) {
            advanceToNext();
            awaitQuiet(quiet, threads);
        }
        advance(Duration.ofNanos(Math.max(0, target - now)));
    }

    /** The earliest deadline of a waiting thread, or {@link Long#MAX_VALUE}. */
    private long nextDeadline() {
        synchronized (state) {
            return waiters.stream()
                    .filter(Waiter::waiting)
                    .mapToLong(w -> w.deadline)
                    .min()
                    .orElse(Long.MAX_VALUE);
        }
    }

    /** Whether {@code t} waits on the clock now. */
    public boolean isParked(Thread t) {
        synchronized (state) {
            for (Waiter w : waiters) {
                if (w.thread == t && w.waiting()) {
                    return true;
                }
            }
            return false;
        }
    }

    /** How many waits are on the clock now. */
    public int parked() {
        synchronized (state) {
            return (int) waiters.stream().filter(Waiter::waiting).count();
        }
    }

    /** What waits on the clock now, for a failure message: thread names and how long until each deadline. */
    public String describe() {
        synchronized (state) {
            StringBuilder b = new StringBuilder("at +" + elapsed().toMillis() + " ms:");
            for (Waiter w : waiters) {
                if (w.waiting()) {
                    b.append(' ')
                            .append(w.thread.getName())
                            .append(" (in ")
                            .append((w.deadline - now) / 1_000_000L)
                            .append(" ms)");
                }
            }
            return b.toString();
        }
    }

    /** Waits (in real time) until every thread given has ended or waits on the clock, and {@code quiet} holds. */
    public void awaitQuiet(BooleanSupplier quiet, Thread... threads) {
        long end = System.nanoTime() + LIMIT.toNanos();
        while (!settled(quiet, threads)) {
            if (System.nanoTime() > end) {
                throw new AssertionError("timed out after " + LIMIT.toSeconds()
                        + " s waiting for the threads to wait on the simulated clock, " + describe());
            }
            // A real pause between polls of the other threads (a few microseconds, so thousands of steps stay fast).
            LockSupport.parkNanos(20_000L);
        }
    }

    /**
     * Runs the threads until {@code done} holds: whenever every one of them has ended or waits on the clock and
     * {@code quiet} holds (nothing is on its way to them, such as a key typed but not read yet), time moves to the next
     * deadline and that waiter alone wakes. Fails if every thread ended or nothing waits and {@code done} is still false,
     * or after 30 s of real time.
     */
    public void runUntil(String what, BooleanSupplier done, BooleanSupplier quiet, Thread... threads) {
        long end = System.nanoTime() + LIMIT.toNanos();
        while (!done.getAsBoolean()) {
            if (System.nanoTime() > end) {
                throw new AssertionError(
                        "timed out after " + LIMIT.toSeconds() + " s waiting for " + what + ", " + describe());
            }
            if (settled(quiet, threads) && !done.getAsBoolean() && !advanceToNext()) {
                throw new AssertionError(
                        "nothing waits on the simulated clock, and still no " + what + ", " + describe());
            }
            LockSupport.parkNanos(20_000L);
        }
    }

    /**
     * {@code quiet} first, then the threads: a thread still listed as waiting may have been woken by what made the test's
     * condition false (a key typed), and seen waiting before its wake ran; once {@code quiet} holds, a thread that waits
     * started that wait after it.
     */
    private boolean settled(BooleanSupplier quiet, Thread... threads) {
        if (!quiet.getAsBoolean()) {
            return false;
        }
        for (Thread t : threads) {
            if (t.isAlive() && !isParked(t)) {
                return false;
            }
        }
        return true;
    }
}
