package dev.jharness.agent;

import dev.jharness.process.ProcessRunner;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;

/**
 * What a session that is still opening has made so far (spec 228): its log, proxy, temp folder and processes. An opening that
 * fails takes them with it, and {@link #end}, from another thread, breaks it off: it can wait long, for a server that doesn't
 * answer.
 */
public final class Opening {

    /** The opening was broken off by {@link Opening#end}. */
    public static final class Ended extends IOException {
        private static final long serialVersionUID = 1;

        Ended() {
            super("the program is ending");
        }
    }

    private final Deque<AutoCloseable> made = new ArrayDeque<>();
    private ProcessRunner processes;
    private Thread opener;
    private boolean ended;
    private boolean over;

    private final Object closing = new Object();

    /** The calling thread opens the session from here on; {@link #end} interrupts it. */
    synchronized void begin() throws Ended {
        opener = Thread.currentThread();
        check();
    }

    /** {@code c} goes when the opening fails, before what was kept earlier. */
    synchronized void keep(AutoCloseable c) throws Ended {
        made.push(c);
        check();
    }

    /** The runner every process of the opening starts through. */
    synchronized void processes(ProcessRunner r) throws Ended {
        processes = r;
        keep(r::end);
    }

    /** The session is open and closes what it holds itself from here on. */
    synchronized void finish() throws Ended {
        check();
        made.clear();
        opener = null;
        over = true;
    }

    private void check() throws Ended {
        if (ended) {
            throw new Ended();
        }
    }

    synchronized boolean ended() {
        return ended;
    }

    /**
     * Breaks the opening off; nothing once the session is open. To be called again until the opening thread is through: a step
     * that swallows the interrupt goes on to the next one that waits.
     */
    public void end() {
        ProcessRunner r;
        synchronized (this) {
            if (over) {
                return;
            }
            ended = true;
            if (opener != null) {
                opener.interrupt();
            }
            r = processes;
        }
        if (r != null) {
            r.end();
        }
    }

    /** Closes what was made, the newest first, as far as it can; a second caller waits until the first has. */
    public void close() {
        synchronized (closing) {
            List<AutoCloseable> all;
            synchronized (this) {
                if (ended && Thread.currentThread() == opener) {
                    // No more interrupts, and none left over: closing waits for things too.
                    Thread.interrupted();
                }
                opener = null;
                over = true;
                all = List.copyOf(made);
                made.clear();
            }
            for (AutoCloseable c : all) {
                try {
                    c.close();
                } catch (Exception e) {
                    // The rest still goes.
                }
            }
        }
    }
}
