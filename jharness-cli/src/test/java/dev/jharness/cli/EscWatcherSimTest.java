package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.testing.SimClock;
import dev.jharness.testing.Tries;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.SplittableRandom;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.Test;

/**
 * Spec 183 (D-219): the Esc watcher on a simulated clock. Keys arrive at simulated times, and every read's timeout is
 * one too, so whether a byte came within {@link EscWatcher#DRAIN_MS} of an Esc (an arrow, not an Esc) is decided by the
 * script alone. Seeded scripts are compared with a model of the watcher; the same script gives the same run every time;
 * the bounds that real time can't test (a pause against a key held down) are checked to the millisecond.
 */
class EscWatcherSimTest {

    private static final long D = EscWatcher.DRAIN_MS;

    /** Keys typed together at {@code at} ms after the start. */
    record Arrival(long at, String keys) {
        @Override
        public String toString() {
            return "+" + at + " " + Tries.show(keys);
        }
    }

    /** What the watcher did: when each Esc acted (ms after the start) and the keys it kept. */
    record Outcome(List<Long> escs, String kept) {}

    /**
     * The watcher as a model: it reads each key when it arrives; after an Esc it waits {@code D} ms for the next byte,
     * which makes it a sequence ({@code ESC [} up to a final byte, each byte within {@code D} ms of the one before;
     * {@code ESC O} and one more; else {@code ESC} and one byte); with none, the Esc acts at that time. A byte that
     * arrives exactly as a wait ends comes after it.
     */
    static Outcome model(List<Arrival> script) {
        List<Long> times = new ArrayList<>();
        StringBuilder chars = new StringBuilder();
        for (Arrival a : script) {
            for (int k = 0; k < a.keys().length(); k++) {
                times.add(a.at());
                chars.append(a.keys().charAt(k));
            }
        }
        int n = chars.length();
        int i = 0;
        long t = 0;
        List<Long> escs = new ArrayList<>();
        StringBuilder kept = new StringBuilder();
        while (i < n) {
            t = Math.max(t, times.get(i));
            char c = chars.charAt(i++);
            if (c != 27) {
                if (EscWatcher.keep(c)) {
                    kept.append(c);
                }
                continue;
            }
            if (i < n && times.get(i) < t + D) {
                t = Math.max(t, times.get(i));
                char next = chars.charAt(i++);
                if (next == '[') {
                    // At most 32 bytes after "ESC [": a longer run ends the sequence there, and its next bytes are
                    // keys.
                    for (int k = 0; k < 32; k++) {
                        if (i < n && times.get(i) < t + D) {
                            t = Math.max(t, times.get(i));
                            char x = chars.charAt(i++);
                            if (x >= 0x40 && x <= 0x7e) {
                                break;
                            }
                        } else {
                            t += D;
                            break;
                        }
                    }
                } else if (next == 'O') {
                    if (i < n && times.get(i) < t + D) {
                        t = Math.max(t, times.get(i));
                        i++;
                    } else {
                        t += D;
                    }
                }
            } else {
                t += D;
                escs.add(t);
            }
        }
        return new Outcome(escs, kept.toString());
    }

    /** Runs the real watcher on the script, on a simulated clock, then closes it once every key was read. */
    static Outcome run(List<Arrival> script) throws InterruptedException {
        SimClock clock = new SimClock();
        SimReader in = new SimReader(clock);
        List<Long> escs = Collections.synchronizedList(new ArrayList<>());
        BlockingQueue<String> handed = new ArrayBlockingQueue<>(2);
        EscWatcher w = new EscWatcher(in, () -> escs.add(clock.elapsed().toMillis()), handed::add, false, clock);
        Thread reading = w.thread();
        BooleanSupplier quiet = in::settled;
        long last = 0;
        for (Arrival a : script) {
            clock.stepTo(Duration.ofMillis(a.at()), quiet, reading);
            in.type(a.keys());
            last = a.at();
        }
        // Long enough for every wait after the last key (32 reads of a sequence at most) to end.
        clock.stepTo(Duration.ofMillis(last + 40 * D), quiet, reading);
        Thread closing = Thread.ofPlatform().name("esc-sim-close").start(w::close);
        clock.runUntil("the watcher to stop", () -> !closing.isAlive() && !reading.isAlive(), quiet, reading, closing);
        closing.join();
        String kept = handed.poll();
        assertNull(handed.poll(), "handed once");
        return new Outcome(List.copyOf(escs), kept == null ? "" : kept);
    }

    /** A script from a seed: text, control keys, lone Escs and Esc sequences, some split around the {@code D} ms window. */
    static List<Arrival> script(long seed) {
        SplittableRandom r = new SplittableRandom(seed);
        long[] gaps = {0, 1, D / 2, D - 1, D, D + 1, 5 * D, 15 * D};
        // "[2@" ends on the lowest final byte; the last runs past the 32 bytes a sequence may take, so its tail is
        // text.
        String[] rests = {"[A", "[1;5C", "OB", "b", "[200~", "[2@", "[" + "1;".repeat(20) + "m"};
        List<Arrival> out = new ArrayList<>();
        long t = 0;
        int tokens = 1 + r.nextInt(24);
        for (int k = 0; k < tokens; k++) {
            t += gaps[r.nextInt(gaps.length)];
            switch (r.nextInt(6)) {
                case 0, 1 -> out.add(new Arrival(t, String.valueOf((char) ('a' + r.nextInt(26)))));
                case 2 -> out.add(new Arrival(t, String.valueOf("\r\u0004\u007f\t".charAt(r.nextInt(4)))));
                case 3 -> out.add(new Arrival(t, "\u001b"));
                default -> {
                    String rest = rests[r.nextInt(rests.length)];
                    switch (r.nextInt(3)) {
                        case 0 -> out.add(new Arrival(t, "\u001b" + rest));
                        case 1 -> {
                            out.add(new Arrival(t, "\u001b"));
                            t += gaps[r.nextInt(gaps.length)];
                            out.add(new Arrival(t, rest));
                        }
                        default -> {
                            out.add(new Arrival(t, "\u001b"));
                            for (int c = 0; c < rest.length(); c++) {
                                t += gaps[r.nextInt(gaps.length)];
                                out.add(new Arrival(t, String.valueOf(rest.charAt(c))));
                            }
                        }
                    }
                }
            }
        }
        return out;
    }

    /** AC-03: seeded scripts against the model; {@code -Djharness.sim.seed=S} reruns one, {@code jharness.sim.runs} sets how many. */
    @Test
    void seededScriptsMatchTheModel() throws Exception {
        Long only = Long.getLong("jharness.sim.seed");
        int runs = Integer.getInteger("jharness.sim.runs", 200);
        SplittableRandom seeds = new SplittableRandom(Tries.seed() ^ 183);
        for (int k = 0; k < (only != null ? 1 : runs); k++) {
            long seed = only != null ? only : seeds.nextLong();
            List<Arrival> s = script(seed);
            Outcome want = model(s);
            Outcome got = run(s);
            assertEquals(want, got, "seed " + seed + " (rerun with -Djharness.sim.seed=" + seed + "), script " + s);
        }
    }

    /** AC-03: the same script runs the same way every time, to the simulated millisecond. */
    @Test
    void theSameScriptRunsTheSameWayEveryTime() throws Exception {
        List<Arrival> s = script(Tries.seed());
        Outcome first = run(s);
        for (int k = 0; k < 20; k++) {
            assertEquals(first, run(s), "run " + (k + 2) + " of " + s);
        }
    }

    /** AC-03: the window is exactly {@code D} ms: a byte {@code D - 1} ms after an Esc makes an arrow, at {@code D} ms it doesn't. */
    @Test
    void aByteRightBehindAnEscIsASequenceUpToTheWindowExactly() throws Exception {
        Outcome arrow = run(List.of(new Arrival(0, "\u001b"), new Arrival(D - 1, "[A")));
        assertEquals(new Outcome(List.of(), ""), arrow, "an arrow whose bytes came within the window");
        Outcome late = run(List.of(new Arrival(0, "\u001b"), new Arrival(D, "[A")));
        assertEquals(new Outcome(List.of(D), "[A"), late, "a lone Esc, then text");
    }

    /**
     * AC-03: a pause takes the keys already typed for at most {@code DRAIN_MAX_NS}, so a key held down can't hold the
     * question back; the keys after that stay for the question.
     */
    @Test
    void aPauseAgainstAKeyHeldDownEndsAtItsBound() throws Exception {
        SimClock clock = new SimClock();
        SimReader in = new SimReader(clock);
        BlockingQueue<String> handed = new ArrayBlockingQueue<>(2);
        EscWatcher w = new EscWatcher(in, () -> fail("no Esc was typed"), handed::add, false, clock);
        Thread reading = w.thread();
        BooleanSupplier quiet = in::settled;
        long[] returned = {-1};
        Thread asking = null;
        int typed = 0;
        for (long t = 0; t <= 1000; t += D / 2) {
            clock.stepTo(Duration.ofMillis(t), quiet, threads(reading, asking));
            if (t == 50) {
                asking = Thread.ofPlatform().name("esc-sim-question").start(() -> {
                    w.pause();
                    returned[0] = clock.elapsed().toMillis();
                });
                clock.awaitQuiet(quiet, reading, asking);
            }
            if (returned[0] >= 0) {
                break;
            }
            in.type("x");
            typed++;
        }
        long bound = EscWatcher.DRAIN_MAX_NS / 1_000_000L;
        assertTrue(
                returned[0] >= 50 + bound && returned[0] <= 50 + bound + 2 * 20 + D,
                "the pause returned at +" + returned[0] + " ms");
        String question = in.takeAll();
        assertFalse(question.isEmpty(), "the keys typed after the drain's bound are the question's");
        w.resume();
        Thread closing = Thread.ofPlatform().name("esc-sim-close").start(w::close);
        clock.runUntil("the watcher to stop", () -> !closing.isAlive() && !reading.isAlive(), quiet, reading, closing);
        String kept = handed.poll();
        assertNotNull(kept);
        assertEquals(
                typed, kept.length() + question.length(), "every key went to the drain or stayed for the question");
    }

    /**
     * Spec 181's open question Q-1, pinned down: a lone Esc among the keys a pause drains (typed just as a question comes
     * up) doesn't act; the text before it is kept for the next prompt.
     */
    @Test
    void anEscTheDrainTakesDoesNotAct() throws Exception {
        SimClock clock = new SimClock();
        SimReader in = new SimReader(clock);
        List<Long> escs = Collections.synchronizedList(new ArrayList<>());
        BlockingQueue<String> handed = new ArrayBlockingQueue<>(2);
        EscWatcher w = new EscWatcher(in, () -> escs.add(clock.elapsed().toMillis()), handed::add, false, clock);
        Thread reading = w.thread();
        clock.awaitQuiet(in::settled, reading);
        Thread asking = Thread.ofPlatform().name("esc-sim-question").start(w::pause);
        // pause() set the flag and polls for the watcher to go idle; the watcher still waits in its read.
        clock.awaitQuiet(in::settled, reading, asking);
        in.type("a\u001b");
        clock.runUntil("the pause to return", () -> !asking.isAlive(), in::settled, reading, asking);
        in.type("b");
        assertEquals("b", in.takeAll(), "a key typed after the pause is the question's");
        w.resume();
        Thread closing = Thread.ofPlatform().name("esc-sim-close").start(w::close);
        clock.runUntil(
                "the watcher to stop", () -> !closing.isAlive() && !reading.isAlive(), in::settled, reading, closing);
        assertEquals(List.of(), escs, "the drained Esc acted");
        assertEquals("a", handed.poll(), "the text before the Esc is kept");
    }

    private static Thread[] threads(Thread... ts) {
        return java.util.Arrays.stream(ts).filter(java.util.Objects::nonNull).toArray(Thread[]::new);
    }

    /** AC-03: an Esc typed after close, before the drain ends, acts only for a watcher that stops the turn while it stops. */
    @Test
    void anEscWhileStoppingActsOnlyWhenAsked() throws Exception {
        for (boolean whileStopping : new boolean[] {false, true}) {
            SimClock clock = new SimClock();
            SimReader in = new SimReader(clock);
            List<Long> escs = Collections.synchronizedList(new ArrayList<>());
            BlockingQueue<String> handed = new ArrayBlockingQueue<>(2);
            EscWatcher w =
                    new EscWatcher(in, () -> escs.add(clock.elapsed().toMillis()), handed::add, whileStopping, clock);
            Thread reading = w.thread();
            in.type("ok");
            clock.awaitQuiet(in::settled, reading);
            Thread closing = Thread.ofPlatform().name("esc-sim-close").start(w::close);
            // close() set the flag and waits for the reading thread, which still waits in its read.
            clock.awaitQuiet(() -> true, reading, closing);
            in.type("\u001b");
            clock.runUntil(
                    "the watcher to stop",
                    () -> !closing.isAlive() && !reading.isAlive(),
                    in::settled,
                    reading,
                    closing);
            assertEquals(whileStopping ? List.of(D) : List.of(), escs, "escWhileStopping " + whileStopping);
            assertEquals("ok", handed.poll());
        }
    }
}
