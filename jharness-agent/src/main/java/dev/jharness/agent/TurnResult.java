package dev.jharness.agent;

/**
 * @param reply the model's last reply
 * @param stopReason {@code done} (a reply without code), {@code no_action} (the last reply holds code that never ran, after
 *     the reminders), {@code max_steps}, {@code error}, {@code stopped} or {@code interrupted}
 * @param steps RunJS steps taken in the turn
 * @param notice spec 171: for a stopped or failed main turn, where it stood or what failed, in words; else null
 * @param after spec 171: the line after the notice (the message kept, the file changes), possibly empty; else null
 * @param unsent spec 171: the user's message was taken back out of the conversation, so it can be sent again
 */
public record TurnResult(
        String reply, String stopReason, int steps, String error, String notice, String after, boolean unsent) {

    public TurnResult(String reply, String stopReason, int steps, String error) {
        this(reply, stopReason, steps, error, null, null, false);
    }
}
