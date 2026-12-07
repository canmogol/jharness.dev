package dev.jharness.testing;

import java.time.Duration;
import java.util.function.BooleanSupplier;

/**
 * Spec 103, AC-09: a test that waits for something polls for it with a deadline instead of sleeping a guessed time.
 * A fast machine passes at once; a slow one gets the whole limit; a failure says what never happened. Shared from
 * {@code jharness-events}' test jar, below every module that needs it.
 */
public final class Await {

    private static final long POLL_MS = 10;

    private Await() {}

    /** Waits until {@code ok} holds, polling every 10 ms; fails naming {@code what} after {@code limit}. */
    public static void until(String what, Duration limit, BooleanSupplier ok) {
        long end = System.nanoTime() + limit.toNanos();
        while (!ok.getAsBoolean()) {
            if (System.nanoTime() > end) {
                throw new AssertionError("timed out after " + limit.toMillis() + " ms waiting for " + what);
            }
            try {
                Thread.sleep(POLL_MS); // real time: the poll interval itself
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError("interrupted waiting for " + what, e);
            }
        }
    }

    /** {@link #until} with a 20-second limit, long enough for a loaded CI runner. */
    public static void until(String what, BooleanSupplier ok) {
        until(what, Duration.ofSeconds(20), ok);
    }
}
