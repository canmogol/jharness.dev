package dev.jharness.process;

/**
 * How many characters of request text (the user's request and a subagent's task together) the local reviewer can send
 * so that a review takes about {@link #TARGET_MS} on this machine (spec 153, D-189). Two calibration reviews give the
 * time at a short and at a longer request; between and beyond them the time is taken to grow as {@code a + k·n^1.5}, which
 * fits the measured growth (faster than linear, since attention is quadratic and part of it runs on one thread).
 *
 * @param chars the budget, from {@link #FLOOR} to {@link #CEILING}
 * @param reached whether a review at that budget is expected to take {@link #TARGET_MS} or less; false when even the
 *     floor takes longer
 * @param fixedMs the expected time of a review with no request text: the question, the action, the summary
 */
public record ReviewBudget(int chars, boolean reached, long fixedMs) {

    /** The time a typical review should take. The timeout (10 s by default) stays the safety net. */
    public static final long TARGET_MS = 3_000;
    /** Never less: enough of a request's start and end to judge an action against. */
    public static final int FLOOR = 200;
    /** Never more, however fast the machine. */
    public static final int CEILING = 1_000;
    /** The request text of the two calibration reviews. */
    static final int SHORT_CHARS = 30;

    static final int LONG_CHARS = 400;
    private static final double POWER = 1.5;

    /** Until the helper is calibrated: the floor. */
    public static final ReviewBudget UNCALIBRATED = new ReviewBudget(FLOOR, false, -1);

    /**
     * @param shortMs the model's time for a review with {@link #SHORT_CHARS} of request text
     * @param longMs the time with {@link #LONG_CHARS}, or -1 when it wasn't measured because the short one alone took
     *     {@link #TARGET_MS} or more
     */
    public static ReviewBudget of(long shortMs, long longMs) {
        if (longMs < 0) {
            return new ReviewBudget(FLOOR, false, shortMs);
        }
        double k = Math.max(longMs - shortMs, 1) / (Math.pow(LONG_CHARS, POWER) - Math.pow(SHORT_CHARS, POWER));
        double a = shortMs - k * Math.pow(SHORT_CHARS, POWER);
        long fixed = Math.max(0, Math.round(a));
        if (a >= TARGET_MS) {
            return new ReviewBudget(FLOOR, false, fixed);
        }
        double n = Math.pow((TARGET_MS - a) / k, 1 / POWER);
        if (n < FLOOR) {
            return new ReviewBudget(FLOOR, false, fixed);
        }
        return new ReviewBudget((int) Math.min(CEILING, Math.floor(n)), true, fixed);
    }

    /** The expected time of a review with {@code chars} of request text, from the same two points. */
    static double expectedMs(long shortMs, long longMs, int chars) {
        double k = Math.max(longMs - shortMs, 1) / (Math.pow(LONG_CHARS, POWER) - Math.pow(SHORT_CHARS, POWER));
        return shortMs + k * (Math.pow(chars, POWER) - Math.pow(SHORT_CHARS, POWER));
    }
}
