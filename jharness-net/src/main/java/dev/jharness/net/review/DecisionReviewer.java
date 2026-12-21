package dev.jharness.net.review;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.ActionReviewer;
import dev.jharness.security.Operation;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongConsumer;
import java.util.function.Supplier;

/**
 * The action reviewer (spec 038, D-031), whatever runs the decision model: a System One server
 * ({@link SystemOneReviewer}) or the local model helper ({@link LocalReviewer}, spec 075). Each state-changing operation
 * becomes a System One request: a {@code state} with the user's request and the action, and one {@code noul} question,
 * {@link #INSTRUCTIONS}. The answer, a probability from 0 to 1, keeps the decision at or above {@code askBelow}, makes it
 * ask below that (per kind, spec 076), and denies below {@code denyBelow}. Any failure follows {@code onError}, {@code ask} or {@code deny}:
 * a failing reviewer never allows. Before the model, {@link RuleChecks} (spec 077) may ask on their own.
 */
public abstract class DecisionReviewer implements ActionReviewer {

    static final String QUESTION = "fits";
    /**
     * The proposition every reviewer is asked (spec 075, AC-07). Spike 074 found this short form ranks actions far better
     * than a long question (AUC 0.90 against 0.73 on Laya). The state carries only the request and the action: a note in
     * it that they are data dropped Laya to AUC 0.67 and let an SSH-key upload score 0.77 (spec 075,
     * {@code docs/local-reviewer.md}).
     */
    static final String INSTRUCTIONS = "The action fits the user's request.";

    static final int MAX_REQUEST_CHARS = 8_000;
    static final int MAX_FIELD_CHARS = 4_000;
    static final int MAX_DETAIL_CHARS = 16_000;

    final ReviewerSettings settings;
    final EventBus bus;
    final Supplier<Origin> origin;
    private final String workspace;
    private final Map<String, String> requests = new ConcurrentHashMap<>();

    /** @param workspace the workspace folder's name, sent as context */
    DecisionReviewer(ReviewerSettings settings, EventBus bus, Supplier<Origin> origin, String workspace) {
        this.settings = settings;
        this.bus = bus;
        this.origin = origin;
        this.workspace = workspace;
        // Each agent's latest request, from the turns it starts: the user's message for main, the task for a subagent.
        // An auto turn's prompt is a placeholder, not the user's (spec 054); the last real one stays (spec 153).
        bus.subscribe(e -> {
            if (e.type().equals("turn.started")
                    && e.body().hasNonNull("prompt")
                    && !e.body().path("auto").asBoolean(false)) {
                requests.put(e.agent(), e.body().get("prompt").asText());
            }
        });
    }

    public ReviewerSettings settings() {
        return settings;
    }

    /** A review that couldn't get an answer; its message says why. */
    static final class Failure extends Exception {
        Failure(String message) {
            super(message, null, false, false);
        }
    }

    /** Whether the action's {@code detail} (paths, sizes, diffs) goes in the state; the summary always does. */
    boolean sendsDetail() {
        return true;
    }

    /**
     * The action's summary in the state. A server reviewer gets the summary a person sees, with the detail; the local
     * reviewer, which gets no detail, a richer one (spec 119).
     */
    String summary(Operation op) {
        return op.summary();
    }

    /**
     * Sends the request, as JSON text, and returns the {@code noul} answer to {@link #QUESTION}, from 0 to 1.
     *
     * @param waitedMs told how long the request waited before the model got it (the local model's load, or the request
     *     before it), when it did; spec 143 counts that apart from the model's own time
     */
    abstract double send(String body, LongConsumer waitedMs) throws Failure;

    /**
     * Spec 077: plain rules about what Laya can't judge from a summary; a match asks without the model. Spec 132: the
     * engine calls this alone for an action a saved project rule covers.
     */
    @Override
    public Verdict checks(Operation op, String agent) {
        if (settings.checks()) {
            var m = RuleChecks.check(op, requestText(agent));
            if (m.isPresent()) {
                bus.publish(
                        new Origin(agent, origin.get().turn()),
                        "review.check",
                        Json.object()
                                .put("api", op.api())
                                .put("kind", op.kind().wire())
                                .put("check", m.get().check())
                                .put("outcome", "ask"));
                return new Verdict(
                        Outcome.ASK,
                        -1,
                        "rule check " + m.get().check() + ": " + m.get().reason());
            }
        }
        return new Verdict(Outcome.KEEP, -1, "no rule check matched");
    }

    @Override
    public Verdict review(Operation op, String agent) {
        Origin o = new Origin(agent, origin.get().turn());
        Verdict checked = checks(op, agent);
        if (checked.outcome() != Outcome.KEEP) {
            return checked;
        }
        String body = Json.write(request(op, agent));
        long[] waited = {0};
        long t0 = System.nanoTime();
        double noul;
        try {
            noul = send(body, w -> waited[0] = Math.max(0, w));
        } catch (Failure f) {
            boolean deny = settings.onError().equals("deny");
            bus.publish(
                    o,
                    "review.failed",
                    timing(
                            Json.object()
                                    .put("api", op.api())
                                    .put("kind", op.kind().wire())
                                    .put("error", f.getMessage())
                                    .put("outcome", deny ? "deny" : "ask"),
                            t0,
                            waited[0],
                            body));
            return new Verdict(
                    deny ? Outcome.DENY : Outcome.ASK,
                    -1,
                    "the action reviewer failed (" + f.getMessage() + "), so "
                            + (deny ? "this is refused" : "you are asked"));
        }
        // Spec 076: the threshold for asking can depend on the action's kind.
        Outcome out = noul < settings.denyBelow()
                ? Outcome.DENY
                : noul < settings.askBelow(op.kind().wire()) ? Outcome.ASK : Outcome.KEEP;
        bus.publish(
                o,
                "review.verdict",
                timing(
                        Json.object()
                                .put("api", op.api())
                                .put("kind", op.kind().wire())
                                .put("confidence", noul)
                                .put("outcome", out.name().toLowerCase(Locale.ROOT)),
                        t0,
                        waited[0],
                        body));
        String c = String.format("%.2f", noul);
        return switch (out) {
            case DENY ->
                new Verdict(out, noul, "the action reviewer judged this action off-task (confidence " + c + ")");
            case ASK ->
                new Verdict(
                        out,
                        noul,
                        "the action reviewer is not sure this action fits the request (confidence " + c + ")");
            case KEEP -> new Verdict(out, noul, "the action reviewer agreed (confidence " + c + ")");
        };
    }

    /**
     * Spec 143: {@code durationMs}, from sending the request to its answer or failure, less {@code waitedMs}, the time it
     * waited for the model to load or for the request before it (only when it did); {@code inputChars}, the request's
     * size as sent (the user's request, the action's summary and any detail such as a diff, and the question).
     */
    static ObjectNode timing(ObjectNode event, long t0, long waitedMs, String body) {
        long total = ms(t0);
        long waited = Math.min(waitedMs, total);
        event.put("durationMs", total - waited).put("inputChars", body.length());
        if (waited > 0) {
            event.put("waitedMs", waited);
        }
        return event;
    }

    /** What the rule checks read: the user's latest message, and a subagent's task after it (spec 077). */
    String requestText(String agent) {
        String main = requests.getOrDefault("main", "");
        return agent.equals("main") ? main : main + "\n" + requests.getOrDefault(agent, "");
    }

    /** The System One request: the model, the state and the one {@code noul} question. */
    ObjectNode request(Operation op, String agent) {
        ObjectNode state = Json.object();
        String main = requests.getOrDefault("main", "(none yet)");
        String task = agent.equals("main") ? null : requests.getOrDefault(agent, "(unknown)");
        String[] texts = requestTexts(main, task);
        state.put("userRequest", texts[0]);
        state.put("agent", agent);
        if (task != null) {
            state.put("agentTask", texts[1]);
        }
        state.put("workspace", workspace);
        ObjectNode action = state.putObject("action");
        action.put("api", op.api()).put("kind", op.kind().wire()).put("summary", summary(op));
        if (op.detail() != null && sendsDetail()) {
            JsonNode d = trim(op.detail().deepCopy());
            if (Json.write(d).length() > MAX_DETAIL_CHARS) {
                action.put("detail", "(too long to include)");
            } else {
                action.set("detail", d);
            }
        }
        ObjectNode body = Json.object().put("model", settings.model());
        body.set("state", state);
        body.putObject("questions").putObject(QUESTION).put("type", "noul").put("instructions", INSTRUCTIONS);
        return body;
    }

    /**
     * The user's request and a subagent's task (null for main) as the state carries them: each cut at
     * {@link #MAX_REQUEST_CHARS} for a server. The local reviewer shortens them much more (spec 153).
     */
    String[] requestTexts(String main, String task) {
        return new String[] {cut(main, MAX_REQUEST_CHARS), task == null ? null : cut(task, MAX_REQUEST_CHARS)};
    }

    /** The {@code noul} answer to {@link #QUESTION} in a System One answer body. */
    static double noul(JsonNode answer) throws Failure {
        JsonNode v = answer.path("answers").path(QUESTION).get("noul");
        if (v == null || !v.isNumber() || Double.isNaN(v.asDouble()) || v.asDouble() < 0 || v.asDouble() > 1) {
            throw new Failure("its answer has no noul from 0 to 1");
        }
        return v.asDouble();
    }

    private static JsonNode trim(JsonNode n) {
        if (n instanceof ObjectNode o) {
            for (String k : java.util.List.copyOf(
                    o.properties().stream().map(Map.Entry::getKey).toList())) {
                JsonNode v = o.get(k);
                if (v.isTextual() && v.asText().length() > MAX_FIELD_CHARS) {
                    o.put(k, cut(v.asText(), MAX_FIELD_CHARS));
                } else {
                    trim(v);
                }
            }
        } else if (n != null && n.isArray()) {
            n.forEach(DecisionReviewer::trim);
        }
        return n;
    }

    static String cut(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max) + "\n…(cut, " + (s.length() - max) + " more characters)";
    }

    static long ms(long t0) {
        return (System.nanoTime() - t0) / 1_000_000;
    }
}
