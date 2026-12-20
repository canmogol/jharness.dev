package dev.jharness.net.review;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;
import java.io.IOException;
import java.time.Duration;
import java.util.function.LongConsumer;
import java.util.function.Supplier;

/**
 * The action reviewer on this machine (spec 075, D-108): Laya in {@code jharness-model-helper}, reached over its stdio
 * through a {@link Link}. Nothing leaves the machine. No answer within {@code timeoutMs} (also while the helper is still
 * loading), a helper that stopped, an error line or an answer without a {@code noul} from 0 to 1 is a failure, which
 * follows {@code onError}.
 *
 * <p>The state carries the action's api, kind and summary, not its {@code detail}. Laya was measured that way (spike
 * 074), and the detail misleads it: deleting a README while asked to write another file scored 0.21 without it and 0.93
 * with it ({@code docs/local-reviewer.md}). Some summaries say more instead, from the detail ({@link ReviewSummary}, spec 119).
 *
 * <p>Spec 153: Laya's time grows faster than its input, and much of it runs on one thread, so it gets only as much
 * request text (the user's message, or for a subagent that message and its task together) as fits about 3 s on this
 * machine: {@link Link#requestChars()}, which the helper's calibration sets, from {@link #FLOOR_CHARS} to
 * {@link #CEILING_CHARS}. A longer text keeps its start and its end with a mark between them ({@link #shorten}).
 */
public final class LocalReviewer extends DecisionReviewer {

    /** The model helper as the reviewer sees it: one request line in, one answer line out. */
    public interface Link {
        /**
         * @return the helper's answer line
         * @throws IOException with a message that says why there is no answer (not ready, stopped, too slow)
         */
        String ask(String line, Duration timeout) throws IOException;

        /**
         * As {@link #ask(String, Duration)}, and tells {@code waitedMs} how long the request waited before the helper got
         * it: for the model to load, or for the request before it (spec 143).
         */
        default String ask(String line, Duration timeout, LongConsumer waitedMs) throws IOException {
            return ask(line, timeout);
        }

        /** Spec 153: the request text that fits about 3 s on this machine, or -1 before the helper is calibrated. */
        default int requestChars() {
            return -1;
        }
    }

    /**
     * The least request text Laya gets, also before the calibration and on a machine where 3 s isn't reachable: enough
     * of a request's start and end to judge by. The same as the helper's {@code ReviewBudget.FLOOR}.
     */
    public static final int FLOOR_CHARS = 200;
    /** The most, however fast the machine. The same as the helper's {@code ReviewBudget.CEILING}. */
    public static final int CEILING_CHARS = 1_000;

    private final Link link;

    public LocalReviewer(
            ReviewerSettings settings, Link link, EventBus bus, Supplier<Origin> origin, String workspace) {
        super(settings, bus, origin, workspace);
        this.link = link;
    }

    @Override
    boolean sendsDetail() {
        return false;
    }

    @Override
    String summary(Operation op) {
        return ReviewSummary.of(op);
    }

    /**
     * Main's request gets the whole budget. A subagent's request and task share it: half each, and what one doesn't
     * need goes to the other.
     */
    @Override
    String[] requestTexts(String main, String task) {
        int n = requestChars();
        if (task == null) {
            return new String[] {shorten(main, n), null};
        }
        int half = n / 2;
        int forMain = main.length() <= half ? main.length() : Math.max(half, n - task.length());
        return new String[] {shorten(main, forMain), shorten(task, n - Math.min(forMain, main.length()))};
    }

    /** The budget now: the link's, kept from the floor to the ceiling; the floor before the calibration. */
    int requestChars() {
        int n = link.requestChars();
        return n < 0 ? FLOOR_CHARS : Math.clamp(n, FLOOR_CHARS, CEILING_CHARS);
    }

    /**
     * {@code s} in at most {@code max} characters: whole if it fits, else its start and its end around
     * {@code " … (N characters left out) … "}. A surrogate pair is never split.
     */
    static String shorten(String s, int max) {
        if (s.length() <= max) {
            return s;
        }
        // The mark for all of s is at least as long as the real one, so the result fits.
        int keep = max - mark(s.length()).length();
        if (keep < 2) {
            return s.substring(0, Character.isHighSurrogate(s.charAt(max - 1)) ? max - 1 : max);
        }
        int head = keep - keep / 2;
        if (Character.isHighSurrogate(s.charAt(head - 1))) {
            head--;
        }
        int tail = s.length() - keep / 2;
        if (Character.isLowSurrogate(s.charAt(tail))) {
            tail++;
        }
        return s.substring(0, head) + mark(tail - head) + s.substring(tail);
    }

    private static String mark(int left) {
        return String.format(java.util.Locale.ROOT, " … (%,d characters left out) … ", left);
    }

    @Override
    double send(String body, LongConsumer waitedMs) throws Failure {
        String line;
        try {
            line = link.ask(body, settings.timeout(), waitedMs);
        } catch (IOException e) {
            throw new Failure(e.getMessage());
        }
        JsonNode a;
        try {
            a = Json.parse(line);
        } catch (IllegalArgumentException e) {
            throw new Failure("the model helper's answer is not JSON");
        }
        if (a.hasNonNull("error")) {
            throw new Failure("the model helper: " + cut(a.get("error").asText(), 200));
        }
        return noul(a);
    }
}
