package dev.jharness.web;

/**
 * What the browser may do with a running session (spec 097, D-130), given only with the control link. The terminal
 * implements it; {@code jharness view} of a log has none, so its page stays read-only.
 *
 * <p>Each method returns a short line for the page. A request the session can't take now throws
 * {@link IllegalStateException}; a bad value throws {@link IllegalArgumentException}. Both messages are shown as they are.
 */
public interface Control {

    /**
     * The state the page shows, as JSON: {@code {"busy", "mode", "modes", "queued", "status", "questions": [{"id", "api",
     * "summary", "kind", "diff", "review", "text", "choices"}]}}; {@code status} is the line the header shows (spec 115).
     */
    String state();

    /** A message for the main agent: it starts a turn, or waits for the running one to end. */
    String send(String text);

    /** Stops the main agent's running turn, as Esc does. */
    String stop();

    /** Answers a waiting question: {@code y} once, {@code a} always, {@code n} no. */
    String answer(long id, String choice);

    /** Switches the permission mode; {@code auto} is the terminal's only. */
    String mode(String mode);

    /**
     * Spec 098 (D-131): one of the panel actions, such as {@code agent.stop} or {@code todo}, with its fields in {@code args}.
     *
     * @throws IllegalArgumentException for an unknown action or a bad field
     */
    default String act(String action, com.fasterxml.jackson.databind.JsonNode args) {
        throw new IllegalArgumentException("unknown action " + action);
    }

    /**
     * Spec 100: a browser tried a pairing code from {@code host}; {@code ok} if it was right, {@code voided} when wrong tries
     * used it up. The terminal says so.
     */
    default void paired(String host, boolean ok, boolean voided) {
    }
}
