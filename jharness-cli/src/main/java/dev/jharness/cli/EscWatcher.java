package dev.jharness.cli;

import dev.jharness.events.HostClock;
import java.io.IOException;
import java.util.function.Consumer;
import org.jline.utils.NonBlockingReader;

/**
 * Watches the terminal for Esc while a turn runs (US-2.5). Paused while an approval question reads
 * the terminal, so the two never compete for keystrokes.
 *
 * <p>Spec 154 (D-190): it reads every key typed while it runs, so it keeps the ones that aren't Esc and hands them, in
 * the order typed, to {@code typed} when it ends, taking the keys still waiting first; the TUI puts them in its next
 * prompt as text to edit, never sent. Before, it dropped them: keys typed as a question took the prompt, or right after
 * its answer, were lost. Pausing first takes what is already typed, so the question reads only keys typed after it
 * started asking.
 *
 * <p>Spec 183 (D-219): its timed waits (a pause's bound, its idle poll, how long close waits) read a {@link HostClock}, the
 * real one in the product; its reads' timeouts are the reader's own. A test passes a simulated clock and a reader timed by
 * it, so whether a byte came "right behind" an Esc is decided by the test's steps and not by a busy machine.
 */
final class EscWatcher implements AutoCloseable {

    /** The most keys kept (a paste into a watched turn); more are dropped. */
    static final int KEEP_MAX = 64 * 1024;
    /** How long a pause or an escape sequence waits for keys already on their way. */
    static final long DRAIN_MS = 10;
    /** How long a pause takes keys at most, so a key held down can't hold the question back. */
    static final long DRAIN_MAX_NS = 200_000_000L;

    private final NonBlockingReader reader;
    private final Runnable onEsc;
    private final Consumer<String> typed;
    /** The keys read and kept; guarded by itself. */
    private final StringBuilder kept = new StringBuilder();

    private final Thread thread;
    private volatile boolean running = true;
    private volatile boolean paused;
    private volatile boolean idle;

    /** Spec 181: whether an Esc read while it stops (after {@link #close}) still runs {@code onEsc}. */
    private final boolean escWhileStopping;

    private final HostClock clock;

    EscWatcher(NonBlockingReader reader, Runnable onEsc, Consumer<String> typed) {
        this(reader, onEsc, typed, false);
    }

    EscWatcher(NonBlockingReader reader, Runnable onEsc, Consumer<String> typed, boolean escWhileStopping) {
        this(reader, onEsc, typed, escWhileStopping, HostClock.SYSTEM);
    }

    /**
     * @param escWhileStopping whether an Esc read after {@link #close}, before the prompt reads again, still runs
     *     {@code onEsc} (spec 181: an Esc right after an answer stops the main turn)
     * @param clock the clock its waits read (spec 183); {@link HostClock#SYSTEM} but in tests
     */
    EscWatcher(
            NonBlockingReader reader,
            Runnable onEsc,
            Consumer<String> typed,
            boolean escWhileStopping,
            HostClock clock) {
        this.reader = reader;
        this.clock = clock;
        this.onEsc = onEsc;
        this.typed = typed;
        this.escWhileStopping = escWhileStopping;
        this.thread = Thread.ofPlatform().daemon().name("esc-watcher").start(this::loop);
    }

    private void loop() {
        try {
            while (running) {
                if (paused) {
                    if (!idle) {
                        // What was typed before the pause belongs to the prompt, not to the question that reads next.
                        drain();
                        idle = true;
                    }
                    sleep();
                    continue;
                }
                idle = false;
                int c = reader.read(100);
                if (c == NonBlockingReader.EOF) {
                    return;
                }
                take(c);
            }
            // Stopped: keys typed before the prompt comes back are typed ahead too, so none of them reaches the prompt
            // as a key it acts on (an Enter that would send).
            drain();
        } catch (IOException e) {
            // The terminal is gone; what was kept still goes to the prompt.
        } finally {
            idle = true;
            String k = takeKept();
            if (!k.isEmpty()) {
                typed.accept(k);
            }
        }
    }

    /** Reads the keys already typed, bounded in time. */
    private void drain() throws IOException {
        long end = clock.nanoTime() + DRAIN_MAX_NS;
        while (clock.nanoTime() < end) {
            int c = reader.read(DRAIN_MS);
            if (c < 0) {
                return;
            }
            take(c);
        }
    }

    private void take(int c) throws IOException {
        if (c < 0) {
            return;
        }
        if (c == 27) {
            // Spec 181 review R-1: only a lone Esc acts. One with a byte right behind it is an arrow, a function key or
            // an
            // Alt key, which doesn't stop a turn at the prompt either.
            if (!skipSequence() && !paused && (running || escWhileStopping)) {
                onEsc.run();
            }
            return;
        }
        if (keep(c)) {
            synchronized (kept) {
                if (kept.length() < KEEP_MAX) {
                    kept.append((char) c);
                }
            }
        }
    }

    /**
     * The rest of a key sequence that starts with Esc (an arrow, a function key, an Alt key), so its letters don't end up
     * in the prompt as text: {@code ESC [} up to its final byte, {@code ESC O} and one more, or {@code ESC} and one byte.
     *
     * @return whether a byte came right after the Esc, so it was a sequence and not a lone Esc
     */
    private boolean skipSequence() throws IOException {
        int n = reader.peek(DRAIN_MS);
        if (n < 0) {
            return false;
        }
        reader.read(DRAIN_MS);
        if (n == '[') {
            for (int i = 0; i < 32; i++) {
                int c = reader.read(DRAIN_MS);
                if (c < 0 || (c >= 0x40 && c <= 0x7e)) {
                    return true;
                }
            }
        } else if (n == 'O') {
            reader.read(DRAIN_MS);
        }
        return true;
    }

    /** Text, Enter, Tab and Backspace are kept; other control keys (Ctrl-D among them) are not typed into a prompt later. */
    static boolean keep(int c) {
        return c >= 0x20 || c == '\r' || c == '\n' || c == '\t' || c == 0x08;
    }

    private String takeKept() {
        synchronized (kept) {
            String k = kept.toString();
            kept.setLength(0);
            return k;
        }
    }

    private void sleep() {
        try {
            clock.sleep(20);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /** Stops reading once it took the keys already typed, and waits (bounded) until it is not inside a read. */
    void pause() {
        paused = true;
        long end = clock.nanoTime() + 500_000_000L + DRAIN_MAX_NS;
        while (!idle && thread.isAlive() && clock.nanoTime() < end) {
            sleep();
        }
    }

    /** Tests (spec 183): the thread that reads, to see when it waits on a simulated clock. */
    Thread thread() {
        return thread;
    }

    void resume() {
        // Not idle until it pauses again, so a quick second pause waits for it.
        idle = false;
        paused = false;
    }

    /** Stops it; the keys it kept go to {@code typed} as its thread ends, which this waits for (bounded). */
    @Override
    public void close() {
        running = false;
        try {
            clock.join(thread, 500);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
