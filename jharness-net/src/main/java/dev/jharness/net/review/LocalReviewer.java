package dev.jharness.net.review;

import java.io.IOException;
import java.time.Duration;
import java.util.function.Supplier;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;

/**
 * The action reviewer on this machine (spec 075, D-108): Laya in {@code jharness-model-helper}, reached over its stdio
 * through a {@link Link}. Nothing leaves the machine. No answer within {@code timeoutMs} (also while the helper is still
 * loading), a helper that stopped, an error line or an answer without a {@code noul} from 0 to 1 is a failure, which
 * follows {@code onError}.
 */
public final class LocalReviewer extends DecisionReviewer {

    /** The model helper as the reviewer sees it: one request line in, one answer line out. */
    public interface Link {
        /**
         * @return the helper's answer line
         * @throws IOException with a message that says why there is no answer (not ready, stopped, too slow)
         */
        String ask(String line, Duration timeout) throws IOException;
    }

    private final Link link;

    public LocalReviewer(ReviewerSettings settings, Link link, EventBus bus, Supplier<Origin> origin, String workspace) {
        super(settings, bus, origin, workspace);
        this.link = link;
    }

    @Override
    double send(ObjectNode body) throws Failure {
        String line;
        try {
            line = link.ask(Json.write(body), settings.timeout());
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
