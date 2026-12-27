package dev.jharness.net.review;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.ActionReviewer;
import dev.jharness.security.Operation;
import java.io.IOException;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.function.LongConsumer;

/** The original's answers about action reviews; null for a question of another kind. */
public final class ReviewAnswers {
    static Operation op(JsonNode q) {
        JsonNode o = q.get("op");
        return new Operation(
                o.get("api").asText(),
                Operation.Kind.valueOf(o.get("kind").asText().toUpperCase(Locale.ROOT).replace('-', '_')),
                o.get("summary").asText(),
                o.get("detail").isNull() ? null : (ObjectNode) o.get("detail"));
    }

    /** A whole review: what was sent, the verdict and the events, without how long it took. */
    static String review(JsonNode q) {
        EventBus bus = new EventBus("s");
        StringBuilder b = new StringBuilder();
        bus.subscribe(e -> {
            if (!e.type().equals("turn.started")) {
                ObjectNode x = e.body().deepCopy();
                x.remove("durationMs");
                b.append(e.agent()).append(e.turn()).append(e.type()).append(Json.write(x)).append(' ');
            }
        });
        JsonNode s = q.get("settings");
        boolean local = s.get("local").asBoolean();
        ReviewerSettings settings = new ReviewerSettings(
                true,
                local ? null : "http://x/",
                "m",
                null,
                s.get("askBelow").asDouble(),
                Map.of("write", s.get("write").asDouble()),
                s.get("denyBelow").asDouble(),
                Duration.ofMillis(1000),
                s.get("onError").asText(),
                s.get("checks").asBoolean());
        String answer = q.get("answer").asText();
        int chars = s.get("chars").asInt();
        DecisionReviewer r = local
                ? new LocalReviewer(
                        settings,
                        new LocalReviewer.Link() {
                            @Override
                            public String ask(String line, Duration timeout) throws IOException {
                                b.append(line).append(' ');
                                if (answer.startsWith("!")) {
                                    throw new IOException(answer.substring(1));
                                }
                                return answer;
                            }

                            @Override
                            public int requestChars() {
                                return chars;
                            }
                        },
                        bus,
                        () -> Origin.main(3),
                        "ws")
                : new DecisionReviewer(settings, bus, () -> Origin.main(3), "ws") {
                    @Override
                    double send(String body, LongConsumer waited) throws Failure {
                        b.append(body).append(' ');
                        if (answer.startsWith("!")) {
                            throw new Failure(answer.substring(1));
                        }
                        try {
                            return noul(Json.parse(answer));
                        } catch (IllegalArgumentException e) {
                            throw new Failure("its answer is not JSON");
                        }
                    }
                };
        for (JsonNode t : q.get("turns")) {
            bus.publish(new Origin(t.get("agent").asText(), 1), "turn.started", (ObjectNode) t.get("body"));
        }
        ActionReviewer.Verdict v = r.review(op(q), q.get("agent").asText());
        return b + v.outcome().name().toLowerCase(Locale.ROOT) + " " + v.confidence() + " " + v.reason();
    }

    public static String answer(JsonNode q) throws Exception {
        String text = q.path("text").asText();
        return switch (q.get("kind").asText()) {
            case "check" -> "" + RuleChecks.check(op(q), text).orElse(null) + " " + RuleChecks.toolWords(text);
            case "richer" -> ReviewSummary.of(op(q));
            case "redact" -> ReviewSummary.redact(text);
            case "shorten" -> LocalReviewer.shorten(text, q.get("max").asInt());
            case "places" -> String.format("%.2f", q.get("value").asDouble());
            case "review" -> review(q);
            default -> null;
        };
    }
}
