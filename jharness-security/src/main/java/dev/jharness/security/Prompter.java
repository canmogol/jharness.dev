package dev.jharness.security;

/**
 * Asks the user about one operation. The TUI implements it; it may block for as long as the user
 * takes, and the run's wall clock is paused meanwhile (D-003).
 */
@FunctionalInterface
public interface Prompter {

    /** {@code UNATTENDED}: no one can answer now, such as for a background subagent (spec 027); treated as no. */
    enum Answer {
        ONCE,
        ALWAYS,
        DENY,
        UNATTENDED,
        /** The run has no one to ask ({@code -p}); treated as no, but no user said it. */
        NOBODY
    }

    /** Why a {@link Answer#NOBODY} denies, for the model and the log. */
    String NOBODY_REASON =
            "no one could answer, as this run has no prompt (allow it with a saved rule or --mode, or run jharness in a terminal)";

    Answer ask(Operation op);

    /** No one to ask (headless): every question is denied. */
    static Prompter none() {
        return op -> Answer.NOBODY;
    }
}
