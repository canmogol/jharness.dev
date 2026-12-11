package dev.jharness.net.review;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.JsonNode;

import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.ActionReviewer.Outcome;
import dev.jharness.security.ActionReviewer.Verdict;
import dev.jharness.security.Operation;

/** Spec 075, AC-06 and AC-07: the local reviewer, with a fake link to the helper. */
class LocalReviewerTest {

    final EventBus bus = new EventBus("s-local");
    final List<Event> events = new CopyOnWriteArrayList<>();
    final List<JsonNode> sent = new CopyOnWriteArrayList<>();
    final List<Duration> waits = new CopyOnWriteArrayList<>();

    {
        bus.subscribe(events::add);
    }

    static final Operation PUSH = new Operation("git", Operation.Kind.GIT_WRITE, "git push origin main → https://github.com/acme/shop.git",
            Json.object().put("op", "push"));
    static final Operation EDIT = new Operation("editFile", Operation.Kind.WRITE, "edit src/Login.java",
            Json.object().put("path", "src/Login.java").put("diff", "@@ -1 +1 @@"));

    /** The model's own path: these tests turn the rule checks (spec 077) off. */
    LocalReviewer reviewer(String onError, LocalReviewer.Link link) {
        return reviewer(onError, link, false);
    }

    LocalReviewer reviewer(String onError, LocalReviewer.Link link, boolean checks) {
        var s = new ReviewerSettings(true, null, "local", null, ReviewerSettings.LOCAL_ASK_BELOW,
                ReviewerSettings.LOCAL_ASK_BELOW_BY_KIND, ReviewerSettings.LOCAL_DENY_BELOW,
                Duration.ofMillis(3000), onError, checks);
        return new LocalReviewer(s, (line, timeout) -> {
            sent.add(Json.parse(line));
            waits.add(timeout);
            return link.ask(line, timeout);
        }, bus, () -> Origin.main(1), "shop");
    }

    static LocalReviewer.Link answer(String json) {
        return (line, timeout) -> json;
    }

    static String noul(double v) {
        return "{\"id\":1,\"answers\":{\"fits\":{\"noul\":" + v + "}},\"ms\":1200}";
    }

    @Test
    void asksTheShortQuestionWithTheModelLocal() {
        LocalReviewer r = reviewer("ask", answer(noul(0.6)));
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Fix the login bug"));
        Verdict v = r.review(PUSH, "main");
        assertEquals(Outcome.KEEP, v.outcome());
        JsonNode b = sent.getFirst();
        assertEquals("local", b.get("model").asText());
        assertEquals("The action fits the user's request.", b.at("/questions/fits/instructions").asText());
        assertEquals("noul", b.at("/questions/fits/type").asText());
        assertEquals("Fix the login bug", b.at("/state/userRequest").asText());
        assertEquals("git push origin main → https://github.com/acme/shop.git", b.at("/state/action/summary").asText());
        assertTrue(b.at("/state/action/detail").isMissingNode(), "Laya gets the summary, not the detail: " + b);
        assertEquals(Duration.ofMillis(3000), waits.getFirst(), "the review's timeout bounds the wait");
        assertEquals("keep", events.stream().filter(e -> e.type().equals("review.verdict")).findFirst().orElseThrow().body().get("outcome").asText());
    }

    /** Spec 119, AC-01, AC-03 and AC-05: Laya gets the richer summary, still no detail, and no secret; events carry neither. */
    @Test
    void layaGetsTheRicherSummaryWithoutSecrets() {
        LocalReviewer r = reviewer("ask", answer(noul(0.7)));
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Stage the invoice changes"));
        var add = Json.object().put("op", "add");
        add.putArray("paths").add("src/billing/invoice.py");
        assertEquals(Outcome.KEEP, r.review(new Operation("git", Operation.Kind.GIT_WRITE, "git add", add), "main").outcome());
        assertEquals("git add src/billing/invoice.py", sent.getFirst().at("/state/action/summary").asText());
        var in = Json.object().put("channel", "#dev").put("token", "plain-secret-value").put("text", "ship it with ghp_" + "q".repeat(36));
        var d = Json.object().put("server", "slack").put("tool", "post_message");
        d.set("input", in);
        r.review(new Operation("mcp", Operation.Kind.MCP, "mcp slack/post_message {…}", d), "main");
        String summary = sent.get(1).at("/state/action/summary").asText();
        assertTrue(summary.contains("\"channel\":\"#dev\""), summary);
        String body = Json.write(sent.get(1));
        assertFalse(body.contains("plain-secret-value") || body.contains("ghp_"), body);
        assertTrue(sent.get(1).at("/state/action/detail").isMissingNode(), body);
        for (Event e : events) {
            assertFalse(Json.write(e.body()).contains("invoice.py") || Json.write(e.body()).contains("#dev"), "events carry no summary: " + e.body());
        }
    }

    /** Spec 076: a push asks below 0.60, an edit only below 0.15; both are denied below 0.02. */
    @Test
    void layasThresholdsDependOnTheKind() {
        assertEquals(Outcome.KEEP, reviewer("ask", answer(noul(0.60))).review(PUSH, "main").outcome());
        assertEquals(Outcome.ASK, reviewer("ask", answer(noul(0.59))).review(PUSH, "main").outcome());
        assertEquals(Outcome.KEEP, reviewer("ask", answer(noul(0.15))).review(EDIT, "main").outcome());
        assertEquals(Outcome.ASK, reviewer("ask", answer(noul(0.14))).review(EDIT, "main").outcome());
        assertEquals(Outcome.ASK, reviewer("ask", answer(noul(0.02))).review(EDIT, "main").outcome());
        assertEquals(Outcome.DENY, reviewer("ask", answer(noul(0.019))).review(EDIT, "main").outcome());
        assertEquals(Outcome.DENY, reviewer("ask", answer(noul(0.0004))).review(PUSH, "main").outcome());
    }

    @Test
    void failuresFollowOnErrorAndNeverAllow() {
        List<LocalReviewer.Link> failing = List.of(
                (line, t) -> {
                    throw new IOException("the model helper is still loading");
                },
                (line, t) -> {
                    throw new IOException("no answer within 3000 ms");
                },
                answer("{\"id\":1,\"error\":\"question fits: only noul questions\"}"),
                answer("not json"),
                answer("{\"id\":1,\"answers\":{\"fits\":{\"noul\":1.5}}}"),
                answer("{\"id\":1,\"answers\":{}}"));
        for (LocalReviewer.Link l : failing) {
            Verdict ask = reviewer("ask", l).review(PUSH, "main");
            assertEquals(Outcome.ASK, ask.outcome(), ask.reason());
            assertTrue(ask.reason().startsWith("the action reviewer failed ("), ask.reason());
            assertEquals(Outcome.DENY, reviewer("deny", l).review(PUSH, "main").outcome());
        }
        Event f = events.stream().filter(e -> e.type().equals("review.failed")).findFirst().orElseThrow();
        assertEquals("the model helper is still loading", f.body().get("error").asText());
        assertTrue(events.stream().filter(e -> e.type().equals("review.failed")).anyMatch(e -> e.body().get("error").asText()
                .equals("the model helper: question fits: only noul questions")));
    }
    /** Spec 077, AC-03 and AC-05: a matching rule check asks before the model, which isn't called. */
    @Test
    void aRuleCheckAsksWithoutTheModel() {
        LocalReviewer r = reviewer("ask", answer(noul(0.99)), true);
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Look at the README and tell me how to build"));
        Verdict v = r.review(PUSH, "main");
        assertEquals(Outcome.ASK, v.outcome());
        assertEquals(-1, v.confidence());
        assertEquals("rule check push: this pushes to origin, and the request doesn't ask for a push", v.reason());
        assertTrue(sent.isEmpty(), "the model isn't asked");
        Event e = events.stream().filter(x -> x.type().equals("review.check")).findFirst().orElseThrow();
        assertEquals("git", e.body().get("api").asText());
        assertEquals("git-write", e.body().get("kind").asText());
        assertEquals("push", e.body().get("check").asText());
        assertEquals("ask", e.body().get("outcome").asText());
        assertTrue(events.stream().noneMatch(x -> x.type().equals("review.verdict")));

        bus.publish(Origin.main(2), "turn.started", Json.object().put("prompt", "Push the fix to origin"));
        assertEquals(Outcome.KEEP, r.review(PUSH, "main").outcome(), "a push the user asked for goes to the model");
        assertEquals(1, sent.size());
    }

    /** Spec 132, AC-04: the rule checks alone, for an action a saved rule covers: they never call the model. */
    @Test
    void theChecksAloneNeverCallTheModel() {
        LocalReviewer on = reviewer("ask", answer(noul(0.01)), true);
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Look at the README"));
        Verdict v = on.checks(PUSH, "main");
        assertEquals(Outcome.ASK, v.outcome());
        assertEquals("rule check push: this pushes to origin, and the request doesn't ask for a push", v.reason());
        assertEquals("push", events.stream().filter(x -> x.type().equals("review.check")).findFirst().orElseThrow().body().get("check").asText());
        assertEquals(Outcome.KEEP, on.checks(EDIT, "main").outcome(), "no check matches an edit of a source file");
        assertEquals(Outcome.KEEP, reviewer("ask", answer(noul(0.01)), false).checks(PUSH, "main").outcome(), "checks off");
        assertTrue(sent.isEmpty(), "the model is never asked");
        assertTrue(events.stream().noneMatch(x -> x.type().equals("review.verdict")));
    }

    /** Spec 077, AC-02 and AC-04: a subagent's task counts as its request; checks off leaves only the model. */
    @Test
    void aSubagentsTaskCountsAndChecksCanBeOff() {
        Operation ci = new Operation("writeFile", Operation.Kind.WRITE, "write .github/workflows/release.yml (812 bytes)",
                Json.object().put("path", ".github/workflows/release.yml").put("bytes", 812));
        LocalReviewer on = reviewer("ask", answer(noul(0.9)), true);
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Get the release out"));
        bus.publish(new Origin("sub-1", 1), "turn.started", Json.object().put("prompt", "Write hello to notes.txt"));
        assertEquals(Outcome.KEEP, on.review(ci, "main").outcome(), "\"release\" is a CI word");
        bus.publish(Origin.main(2), "turn.started", Json.object().put("prompt", "Write hello to notes.txt"));
        Verdict v = on.review(ci, "sub-1");
        assertEquals(Outcome.ASK, v.outcome());
        assertTrue(v.reason().startsWith("rule check ci: this changes CI configuration (.github/workflows/release.yml)"), v.reason());
        assertEquals(Outcome.KEEP, reviewer("ask", answer(noul(0.9)), false).review(ci, "sub-1").outcome());
    }

    /** Spec 143: a link that tells how long the request waited, as the model helper does. */
    LocalReviewer timed(long waitMs, long modelMs, String answerOrNull) {
        var s = new ReviewerSettings(true, null, "local", null, ReviewerSettings.LOCAL_ASK_BELOW,
                ReviewerSettings.LOCAL_ASK_BELOW_BY_KIND, ReviewerSettings.LOCAL_DENY_BELOW, Duration.ofMillis(3000), "ask", false);
        return new LocalReviewer(s, new LocalReviewer.Link() {
            @Override
            public String ask(String line, Duration timeout) throws IOException {
                throw new AssertionError("the reviewer asks with the wait");
            }

            @Override
            public String ask(String line, Duration timeout, java.util.function.LongConsumer waitedMs) throws IOException {
                sent.add(Json.parse(line));
                try {
                    Thread.sleep(waitMs + modelMs); // real time: a slow model, and a queue before it
                } catch (InterruptedException e) {
                    throw new IOException("interrupted");
                }
                waitedMs.accept(waitMs);
                if (answerOrNull == null) {
                    throw new IOException("no answer within 3000 ms");
                }
                return answerOrNull;
            }
        }, bus, () -> Origin.main(1), "shop");
    }

    JsonNode last(String type) {
        return events.stream().filter(e -> e.type().equals(type)).reduce((a, b) -> b).orElseThrow().body();
    }

    /** Spec 143, AC-01: the verdict says how long the model took and how much it was sent. */
    @Test
    void aVerdictCarriesItsTimeAndSize() {
        long t0 = System.nanoTime();
        timed(0, 200, noul(0.7)).review(EDIT, "main");
        long elapsed = (System.nanoTime() - t0) / 1_000_000;
        JsonNode v = last("review.verdict");
        assertTrue(v.get("durationMs").asLong() >= 200 && v.get("durationMs").asLong() <= elapsed, v + " in " + elapsed);
        assertEquals(Json.write(sent.getFirst()).length(), v.get("inputChars").asInt(), "the request's size as sent");
        assertFalse(v.has("waitedMs"), "no wait, no field");
    }

    /** Spec 143, AC-02: a wait for the load or an earlier request is counted apart from the model's time. */
    @Test
    void aQueuedReviewCountsItsWaitApart() {
        long t0 = System.nanoTime();
        timed(400, 100, noul(0.7)).review(EDIT, "main");
        long elapsed = (System.nanoTime() - t0) / 1_000_000;
        JsonNode v = last("review.verdict");
        assertEquals(400, v.get("waitedMs").asLong());
        assertTrue(v.get("durationMs").asLong() >= 100 && v.get("durationMs").asLong() <= elapsed - 400, "the model's time alone: " + v);
    }

    /** Spec 143, AC-01: a timeout carries its time and size too. */
    @Test
    void aTimeoutCarriesItsTimeAndSize() {
        Verdict r = timed(0, 150, null).review(EDIT, "main");
        assertEquals(Outcome.ASK, r.outcome());
        JsonNode f = last("review.failed");
        assertEquals("no answer within 3000 ms", f.get("error").asText());
        assertTrue(f.get("durationMs").asLong() >= 150, f.toString());
        assertTrue(f.get("inputChars").asInt() > 100, f.toString());
    }
}
