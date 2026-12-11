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

    /**
     * Spec 145 (D-180): browser dictation. {@code op} is {@code start} (returns {@code {"ok", "id"}}), {@code stop} (the last
     * pass; returns the whole text) or {@code cancel} (with a {@code reason} such as {@code no-permission}). Returns JSON:
     * {@code {"ok", "id", "final", "draft", "done", "seconds"}}.
     *
     * @throws Refused when the request can't be taken, with the HTTP status and a message for the page
     */
    default String dictation(String op, String id, String reason) {
        throw new Refused(404, "dictation isn't available here");
    }

    /**
     * Spec 145: the next 16 kHz mono 16-bit chunk of recording {@code id}, numbered from 0. Returns the live text as
     * {@link #dictation} does.
     *
     * @throws Refused for an unknown or ended recording (404), a chunk out of order (409), too much audio (413) or audio
     *     arriving faster than it can be spoken (429)
     */
    default String dictationChunk(String id, long seq, byte[] pcm) {
        throw new Refused(404, "dictation isn't available here");
    }

    /** Spec 145: a refused request, with its HTTP status; the message is shown as it is. */
    final class Refused extends RuntimeException {
        private static final long serialVersionUID = 1L;
        private final int status;

        public Refused(int status, String message) {
            super(message);
            this.status = status;
        }

        public int status() {
            return status;
        }
    }
}
