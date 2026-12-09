package dev.jharness.security;

/**
 * The outcome of a permission check; {@code reason} is shown to the model when denied. {@code by} says who answered when a
 * person did ({@code terminal}, {@code browser}; spec 120), else null.
 */
public record Decision(boolean allowed, String reason, String by) {

    public Decision(boolean allowed, String reason) {
        this(allowed, reason, null);
    }

    public static Decision allow(String reason) {
        return new Decision(true, reason);
    }

    public static Decision deny(String reason) {
        return new Decision(false, reason);
    }

    /** The same decision, answered by {@code by}. */
    public Decision by(String who) {
        return new Decision(allowed, reason, who);
    }
}
