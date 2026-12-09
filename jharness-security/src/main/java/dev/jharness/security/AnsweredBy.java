package dev.jharness.security;

/**
 * Spec 120 (D-154): who answered the question a {@link Prompter} just asked on this thread, such as {@code terminal} or
 * {@code browser}. The prompter sets it before {@code ask} returns, on the asking thread; the caller takes it for its
 * event. Nothing is set when no person answered (rules, modes, unattended).
 */
public final class AnsweredBy {

    private static final ThreadLocal<String> BY = new ThreadLocal<>();

    private AnsweredBy() {
    }

    /** Called by a prompter on the asking thread. */
    public static void set(String by) {
        BY.set(by);
    }

    /** Forgets an earlier answer's source, before asking. */
    public static void clear() {
        BY.remove();
    }

    /** Who answered the last question on this thread, or null; forgets it. */
    public static String take() {
        String by = BY.get();
        BY.remove();
        return by;
    }
}
