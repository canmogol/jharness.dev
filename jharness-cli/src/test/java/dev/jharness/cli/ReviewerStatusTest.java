package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.events.Json;

/** Spec 143, AC-03 and AC-04: /reviewer's summary, from events alone. */
class ReviewerStatusTest {

    final List<JsonNode> events = new ArrayList<>();

    ObjectNode add(String type) {
        ObjectNode e = Json.object().put("type", type).put("agent", "main");
        events.add(e);
        return e;
    }

    void ready(String model, String url) {
        ObjectNode r = add("reviewer.ready").put("model", model).put("url", url).put("askBelow", 0.6).put("denyBelow", 0.02)
                .put("timeoutMs", 10000).put("onError", "ask").put("checks", true);
        r.putObject("askBelowByKind").put("build", 0.15).put("write", 0.15);
    }

    void verdict(String outcome, long ms, long chars) {
        add("review.verdict").put("api", "editFile").put("kind", "write").put("confidence", 0.5).put("outcome", outcome).put("durationMs", ms)
                .put("inputChars", chars);
    }

    void failed(String error, long ms, long chars, long waited) {
        ObjectNode f = add("review.failed").put("api", "editFile").put("kind", "write").put("error", error).put("outcome", "ask")
                .put("durationMs", ms).put("inputChars", chars);
        if (waited > 0) {
            f.put("waitedMs", waited);
        }
    }

    List<String> lines() {
        return ReviewerStatus.of(events).lines();
    }

    @Test
    void offWithoutAReadyEvent() {
        assertEquals(List.of("The action reviewer is off."), lines());
    }

    @Test
    void aServerWithCountsAndTimes() {
        ready("jev-latest", "https://api.example.com/v1/systemone");
        verdict("keep", 400, 1200);
        verdict("keep", 600, 1500);
        verdict("ask", 800, 2100);
        verdict("deny", 2500, 9800);
        add("review.check").put("api", "git").put("check", "push");
        add("review.skipped").put("api", "editFile").put("reason", "a saved rule");
        assertEquals(List.of(
                "Action reviewer: jev-latest at https://api.example.com/v1/systemone",
                "  asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on",
                "  timeoutMs 10000 · onError ask",
                "Reviews: 4 (2 allowed, 1 asked, 1 refused) · 0 failed · 1 rule check · 1 skipped",
                "  Time: median 700 ms, slowest 2.5 s (9,800 characters)",
                "Details: jharness log last --type review. --type reviewer."), lines());
    }

    @Test
    void timeoutsThatDominateGetAHint() {
        ready("local", null);
        add("reviewer.helper.started").put("model", "laya-q8_0").put("kernel", "rust").put("loadMs", 2140).put("rssMb", 610);
        verdict("keep", 1200, 1500);
        failed("no answer within 10000 ms", 10000, 4000, 0);
        failed("no answer within 10000 ms", 10002, 9800, 3100);
        verdict("keep", 900, 1100);
        List<String> l = lines();
        assertEquals("Action reviewer: Laya on this machine, ready (loaded in 2.1 s, 610 MB)", l.get(0));
        assertEquals("Reviews: 4 (2 allowed, 0 asked, 0 refused) · 2 failed", l.get(3));
        assertEquals("  Time: median 5.6 s, slowest 10 s (9,800 characters) · waited up to 3.1 s for the model to load or an earlier review", l.get(4));
        assertEquals("  Last failure: editFile: no answer within 10000 ms", l.get(5));
        assertEquals("2 of 4 reviews timed out (10 s); the slowest took 10 s with 9,800 characters; one waited 3.1 s before the model saw it;"
                + " consider a larger reviewer.timeoutMs.", l.get(6));
    }

    @Test
    void oneTimeoutAmongManyGetsNoHint() {
        ready("local", null);
        add("reviewer.helper.started").put("model", "laya-q8_0").put("loadMs", 2000).put("rssMb", -1);
        for (int i = 0; i < 5; i++) {
            verdict("keep", 1000, 1000);
        }
        failed("no answer within 10000 ms", 10000, 1000, 0);
        assertNull(ReviewerStatus.of(events).hint());
        assertEquals("Action reviewer: Laya on this machine, ready (loaded in 2 s)", lines().getFirst());
    }

    @Test
    void manyOtherFailuresGetAHint() {
        ready("jev-latest", "https://api.example.com/v1/systemone");
        for (int i = 0; i < 3; i++) {
            failed("HTTP 500", 30, 1000, 0);
        }
        for (int i = 0; i < 4; i++) {
            verdict("keep", 300, 1000);
        }
        assertEquals("3 of 7 reviews failed, so each asked you; see the last failure above.", ReviewerStatus.of(events).hint());
    }

    @Test
    void laysStates() {
        ready("local", null);
        assertEquals("Action reviewer: Laya on this machine, loading", lines().getFirst());
        add("reviewer.helper.failed").put("error", "the model helper stopped");
        assertEquals("Action reviewer: Laya on this machine, failed: the model helper stopped", lines().getFirst());
        add("reviewer.helper.started").put("model", "laya-q8_0").put("loadMs", 900).put("rssMb", 600);
        add("reviewer.helper.stopped").put("reason", "the session ended");
        assertEquals("Action reviewer: Laya on this machine, stopped", lines().getFirst());
        ((ObjectNode) events.getFirst()).put("missing", "jharness-model-helper is not installed next to jharness");
        events.subList(1, events.size()).clear();
        assertEquals("Action reviewer: Laya on this machine, can't run: jharness-model-helper is not installed next to jharness", lines().getFirst());
        ((ObjectNode) events.getFirst()).put("missing", "Laya is not downloaded (run jharness models pull laya)");
        assertEquals("Action reviewer: Laya on this machine, not downloaded (run jharness models pull laya)", lines().getFirst());
    }

    /** A resumed session starts its counts again at its own start-up. */
    @Test
    void countsStartAgainAtEachStart() {
        ready("jev-latest", "u");
        failed("HTTP 500", 30, 1000, 0);
        ready("jev-latest", "u");
        verdict("keep", 300, 1000);
        assertEquals("Reviews: 1 (1 allowed, 0 asked, 0 refused) · 0 failed", lines().get(3));
    }

    @Test
    void medianOfAnEvenCount() {
        ready("jev-latest", "u");
        verdict("keep", 100, 1);
        verdict("keep", 300, 1);
        assertEquals(200, ReviewerStatus.of(events).medianMs());
    }
}
