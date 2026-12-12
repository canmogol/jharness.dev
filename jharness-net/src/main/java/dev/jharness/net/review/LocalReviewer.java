package dev.jharness.net.review;

import java.io.IOException;
import java.time.Duration;
import java.util.function.LongConsumer;
import java.util.function.Supplier;

import com.fasterxml.jackson.databind.JsonNode;

import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;

/**
 * The action reviewer on this machine (spec 075, D-108): Laya in {@code jharness-model-helper}, reached over its stdio
 * through a {@link Link}. Nothing leaves the machine. No answer within {@code timeoutMs} (also while the helper is still
 * loading), a helper that stopped, an error line or an answer without a {@code noul} from 0 to 1 is a failure, which
 * follows {@code onError}.
 *
 * <p>The state carries the action's api, kind and summary, not its {@code detail}. Laya was measured that way (spike
 * 074), and the detail misleads it: deleting a README while asked to write another file scored 0.21 without it and 0.93
 * with it ({@code docs/local-reviewer.md}). Some summaries say more instead, from the detail ({@link ReviewSummary}, spec 119).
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
    }

    private final Link link;

    public LocalReviewer(ReviewerSettings settings, Link link, EventBus bus, Supplier<Origin> origin, String workspace) {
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
