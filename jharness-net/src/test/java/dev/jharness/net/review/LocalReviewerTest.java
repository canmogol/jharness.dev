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

    LocalReviewer reviewer(String onError, LocalReviewer.Link link) {
        var s = new ReviewerSettings(true, null, "local", null, ReviewerSettings.LOCAL_ASK_BELOW,
                ReviewerSettings.LOCAL_ASK_BELOW_BY_KIND, ReviewerSettings.LOCAL_DENY_BELOW,
                Duration.ofMillis(3000), onError);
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
}
