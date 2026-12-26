package dev.jharness.process;

/** The user stopped the call (Esc): the program it waited for was ended, or the next one wasn't started. */
public final class Interrupted extends IllegalStateException {
    private static final long serialVersionUID = 1L;

    public Interrupted(String message) {
        super(message);
    }

    /** Throws when this thread is interrupted, which it stays; {@code doing} is what isn't done then. */
    public static void check(String doing) {
        if (Thread.currentThread().isInterrupted()) {
            throw new Interrupted("interrupted before " + doing);
        }
    }
}
