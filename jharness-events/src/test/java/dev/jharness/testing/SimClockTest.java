package dev.jharness.testing;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;

import org.junit.jupiter.api.Test;

import dev.jharness.events.HostClock;

/** Spec 183 (D-219), AC-01: the simulated clock moves only when the test moves it, and wakes waiters in a set order. */
class SimClockTest {

    @Test
    void timeStandsStillUntilMoved() {
        SimClock c = new SimClock();
        long t0 = c.nanoTime();
        assertEquals(SimClock.START_MILLIS, c.millis());
        assertEquals(t0, c.nanoTime());
        c.advance(Duration.ofMillis(1500));
        assertEquals(t0 + 1_500_000_000L, c.nanoTime());
        assertEquals(SimClock.START_MILLIS + 1500, c.millis());
        assertEquals(Duration.ofMillis(1500), c.elapsed());
        assertThrows(IllegalArgumentException.class, () -> c.advance(Duration.ofMillis(-1)));
    }

    @Test
    void aSleepEndsOnlyWhenTimeReachesIt() throws Exception {
        SimClock c = new SimClock();
        CountDownLatch woke = new CountDownLatch(1);
        Thread t = Thread.ofPlatform().name("sim-sleeper").start(() -> {
            try {
                c.sleep(100);
                woke.countDown();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        c.awaitQuiet(() -> true, t);
        assertEquals(1, c.parked());
        c.advance(Duration.ofMillis(99));
        c.awaitQuiet(() -> true, t);
        assertEquals(1, woke.getCount(), "woke before its time");
        c.advance(Duration.ofMillis(1));
        t.join(10_000);
        assertEquals(0, woke.getCount());
        assertEquals(0, c.parked());
    }

    @Test
    void waitsOnALockEndAtTheirTimeOrOnANotify() throws Exception {
        SimClock c = new SimClock();
        Object lock = new Object();
        boolean[] flag = {false};
        List<String> seen = Collections.synchronizedList(new ArrayList<>());
        Thread t = Thread.ofPlatform().name("sim-waiter").start(() -> {
            try {
                synchronized (lock) {
                    long end = c.nanoTime() + 1_000_000_000L;
                    while (!flag[0] && c.nanoTime() < end) {
                        c.waitOn(lock, end - c.nanoTime());
                    }
                    seen.add(flag[0] ? "notified" : "timed out");
                }
                synchronized (lock) {
                    long end = c.nanoTime() + 1_000_000_000L;
                    while (c.nanoTime() < end) {
                        c.waitOn(lock, end - c.nanoTime());
                    }
                    seen.add("timed out at +" + c.elapsed().toMillis());
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        c.awaitQuiet(() -> true, t);
        synchronized (lock) {
            flag[0] = true;
            lock.notifyAll();
        }
        c.awaitQuiet(() -> seen.size() == 1, t);
        assertEquals(List.of("notified"), seen, "a notify ends the wait with no time passing");
        assertTrue(c.advanceToNext());
        t.join(10_000);
        assertEquals(List.of("notified", "timed out at +1000"), seen);
    }

    /** AC-01: waits that end at the same time wake one at a time, in the order they started; the same every run. */
    @Test
    void equalDeadlinesWakeInTheOrderTheyStarted() throws Exception {
        for (int run = 0; run < 20; run++) {
            SimClock c = new SimClock();
            List<String> order = Collections.synchronizedList(new ArrayList<>());
            List<Thread> ts = new ArrayList<>();
            for (String name : List.of("a", "b", "c")) {
                Thread t = Thread.ofPlatform().name("sim-" + name).start(() -> {
                    try {
                        c.sleep(50);
                        order.add(name);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                });
                // Each starts its wait before the next thread starts.
                c.awaitQuiet(() -> true, t);
                ts.add(t);
            }
            Thread[] all = ts.toArray(Thread[]::new);
            c.runUntil("the three to wake", () -> order.size() == 3, () -> true, all);
            assertEquals(List.of("a", "b", "c"), order, "run " + run);
            assertEquals(Duration.ofMillis(50), c.elapsed());
        }
    }

    @Test
    void stepToEndsEveryWaitDueOnTheWayThenSetsTheTime() throws Exception {
        SimClock c = new SimClock();
        List<Long> woke = Collections.synchronizedList(new ArrayList<>());
        Thread t = Thread.ofPlatform().name("sim-ticker").start(() -> {
            try {
                for (int i = 0; i < 3; i++) {
                    c.sleep(30);
                    woke.add(c.elapsed().toMillis());
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        c.stepTo(Duration.ofMillis(75), () -> true, t);
        assertEquals(List.of(30L, 60L), woke);
        assertEquals(Duration.ofMillis(75), c.elapsed());
        assertThrows(IllegalArgumentException.class, () -> c.stepTo(Duration.ofMillis(10), () -> true, t));
        c.stepTo(Duration.ofMillis(90), () -> true, t);
        t.join(10_000);
        assertEquals(List.of(30L, 60L, 90L), woke);
    }

    @Test
    void aJoinEndsWhenTheThreadEndsOrAtItsTime() throws Exception {
        SimClock c = new SimClock();
        CountDownLatch release = new CountDownLatch(1);
        Thread worker = Thread.ofPlatform().name("sim-worker").start(() -> {
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        boolean[] joined = {false};
        Thread joiner = Thread.ofPlatform().name("sim-joiner").start(() -> {
            try {
                c.join(worker, 500);
                joined[0] = true;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        c.awaitQuiet(() -> true, joiner);
        release.countDown();
        joiner.join(10_000);
        assertTrue(joined[0]);
        assertEquals(Duration.ZERO, c.elapsed(), "the thread's end ended the join, not time");
        Thread stuck = Thread.ofPlatform().name("sim-stuck").start(() -> {
            try {
                new CountDownLatch(1).await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        Thread joiner2 = Thread.ofPlatform().name("sim-joiner-2").start(() -> {
            try {
                c.join(stuck, 500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        c.runUntil("the join to time out", () -> !joiner2.isAlive(), () -> true, joiner2);
        assertEquals(Duration.ofMillis(500), c.elapsed());
        stuck.interrupt();
    }

    @Test
    void anInterruptEndsAWait() throws Exception {
        SimClock c = new SimClock();
        boolean[] interrupted = {false};
        Thread t = Thread.ofPlatform().name("sim-interrupted").start(() -> {
            try {
                c.sleep(60_000);
            } catch (InterruptedException e) {
                interrupted[0] = true;
            }
        });
        c.awaitQuiet(() -> true, t);
        t.interrupt();
        t.join(10_000);
        assertTrue(interrupted[0]);
        assertEquals(0, c.parked());
    }

    @Test
    void runUntilFailsWhenNothingWaitsAndTheConditionNeverHolds() {
        SimClock c = new SimClock();
        AssertionError e = assertThrows(AssertionError.class, () -> c.runUntil("a miracle", () -> false, () -> true));
        assertTrue(e.getMessage().contains("nothing waits"), e.getMessage());
    }

    /** The real clock is the real one: no wait for zero, and its times move. */
    @Test
    void theSystemClockIsTheRealOne() throws Exception {
        HostClock s = HostClock.SYSTEM;
        long t0 = s.nanoTime();
        s.sleep(0);
        Object lock = new Object();
        synchronized (lock) {
            s.waitOn(lock, 0);
            s.waitOn(lock, 1_000_000L);
        }
        assertTrue(s.nanoTime() > t0);
        assertTrue(Math.abs(s.millis() - System.currentTimeMillis()) < 60_000);
        Thread done = Thread.ofPlatform().start(() -> {});
        s.join(done, 10_000);
        assertFalse(done.isAlive());
    }
}
