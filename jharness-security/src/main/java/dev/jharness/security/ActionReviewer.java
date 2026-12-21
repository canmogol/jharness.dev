package dev.jharness.security;

/**
 * The optional action reviewer (spec 038, D-031, constitution Article VII). The permission engine asks it
 * about each state-changing operation that the deterministic checks and the mode did not deny. It may
 * only tighten: {@link Outcome#ASK} turns an allow into a question for the user, {@link Outcome#DENY}
 * refuses. It never allows something the rules would not, and a failing reviewer never allows.
 *
 * <p>Spec 132 (D-166): an action a saved project rule covers skips the model, but not the plain rule checks (D-110):
 * the engine calls {@link #checks} alone for it. A reviewer with rule checks must override {@link #checks} and run the
 * same checks at the start of {@link #review}.
 */
@FunctionalInterface
public interface ActionReviewer {

    enum Outcome {
        KEEP,
        ASK,
        DENY
    }

    /**
     * @param confidence the reviewer's confidence that the action fits, from 0 to 1, or -1 when it failed
     * @param reason one line for the user and the model
     */
    record Verdict(Outcome outcome, double confidence, String reason) {}

    /** @param agent the agent whose action this is ({@link Caller#current()}) */
    Verdict review(Operation op, String agent);

    /**
     * Only the plain rule checks that {@link #review} runs before its model (spec 077, D-110): {@link Outcome#ASK} when
     * one matches, else {@link Outcome#KEEP}. Never calls the model. The default, for a reviewer without rule checks,
     * keeps.
     */
    default Verdict checks(Operation op, String agent) {
        return new Verdict(Outcome.KEEP, -1, "no rule checks");
    }
}
