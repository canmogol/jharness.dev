package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 143, AC-03 and AC-04: /reviewer's summary, from events alone. */
class ReviewerStatusTest {

    final List<JsonNode> events = new ArrayList<>();

    ObjectNode add(String type) {
        ObjectNode e = Json.object().put("type", type).put("agent", "main");
        events.add(e);
        return e;
    }

    void ready(String model, String url) {
        ObjectNode r = add("reviewer.ready")
                .put("model", model)
                .put("url", url)
                .put("askBelow", 0.6)
                .put("denyBelow", 0.02)
                .put("timeoutMs", 10000)
                .put("onError", "ask")
                .put("checks", true);
        r.putObject("askBelowByKind").put("build", 0.15).put("write", 0.15);
    }

    void verdict(String outcome, long ms, long chars) {
        add("review.verdict")
                .put("api", "editFile")
                .put("kind", "write")
                .put("confidence", 0.5)
                .put("outcome", outcome)
                .put("durationMs", ms)
                .put("inputChars", chars);
    }

    void failed(String error, long ms, long chars, long waited) {
        ObjectNode f = add("review.failed")
                .put("api", "editFile")
                .put("kind", "write")
                .put("error", error)
                .put("outcome", "ask")
                .put("durationMs", ms)
                .put("inputChars", chars);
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
        assertEquals(
                List.of(
                        "Action reviewer: jev-latest at https://api.example.com/v1/systemone",
                        "  asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on",
                        "  timeoutMs 10000 · onError ask",
                        "Reviews: 4 (2 allowed, 1 asked, 1 refused) · 0 failed · 1 rule check · 1 skipped",
                        "  Time: median 700 ms, slowest 2.5 s (9,800 characters)",
                        "Details: jharness log last --type review. --type reviewer."),
                lines());
    }

    /**
     * Spec 143's hint, with spec 153's fixes from the release test (F-06): a timed-out review isn't "the slowest" (its time
     * is the timeout), failures say what onError did, and the hint gives the timeout's limit.
     */
    @Test
    void timeoutsThatDominateGetAHint() {
        ready("local", null);
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("kernel", "rust")
                .put("loadMs", 2140)
                .put("rssMb", 610);
        verdict("keep", 1200, 1500);
        failed("no answer within 10000 ms", 10000, 4000, 0);
        failed("no answer within 10000 ms", 10002, 9800, 3100);
        verdict("keep", 900, 1100);
        List<String> l = lines();
        assertEquals("Action reviewer: Laya on this machine, ready (loaded in 2.1 s, 610 MB)", l.get(0));
        assertEquals("  Input: 200 characters of request per review until the model is calibrated", l.get(3));
        assertEquals("Reviews: 4 (2 allowed, 0 asked, 0 refused) · 2 failed and asked you", l.get(4));
        assertEquals(
                "  Time: median 1.1 s, slowest 1.2 s (1,500 characters) · 2 timed out at 10 s"
                        + " · waited up to 3.1 s for the model to load or an earlier review",
                l.get(5));
        assertEquals("  Last failure: editFile: no answer within 10000 ms", l.get(6));
        assertEquals(
                "2 of 4 reviews timed out (10 s); the slowest that finished took 1.2 s with 1,500 characters; one waited 3.1 s before"
                        + " the model saw it. A larger reviewer.timeoutMs (at most 60000) gives each more time; a timeout restarts the model,"
                        + " so it doesn't delay the next review.",
                l.get(7));
    }

    /** Spec 153 (F-06): failures that were refused say so, and a mix says both. */
    @Test
    void failuresSayWhatOnErrorDid() {
        ready("jev-latest", "u");
        failed("HTTP 500", 30, 1000, 0);
        ((ObjectNode) events.getLast()).put("outcome", "deny");
        assertEquals("Reviews: 1 (0 allowed, 0 asked, 0 refused) · 1 failed and was refused", lines().get(3));
        failed("HTTP 500", 30, 1000, 0);
        assertEquals("Reviews: 2 (0 allowed, 0 asked, 0 refused) · 2 failed (1 asked you, 1 refused)", lines().get(3));
    }

    /** Spec 153: when every review timed out, no time is called the slowest. */
    @Test
    void onlyTimeoutsHaveNoSlowest() {
        ready("local", null);
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("loadMs", 2000)
                .put("rssMb", 500);
        failed("no answer within 10000 ms", 10000, 900, 0);
        failed("no answer within 10000 ms", 10000, 900, 0);
        List<String> l = lines();
        assertEquals("  Time: 2 timed out at 10 s", l.get(5));
        assertTrue(
                l.get(7)
                        .startsWith(
                                "2 of 2 reviews timed out (10 s); none finished. A larger reviewer.timeoutMs (at most 60000)"),
                l.get(7));
    }

    /** Spec 153, AC-08: the calibration's budget, or why it is the floor. */
    @Test
    void showsTheCalibratedInput() {
        ready("local", null);
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("loadMs", 2000)
                .put("rssMb", 500);
        add("reviewer.helper.calibrated")
                .put("inputBudgetChars", 524)
                .put("reached", true)
                .put("targetMs", 3000)
                .put("shortMs", 1200)
                .put("longMs", 2400)
                .put("calibrationMs", 3700);
        assertEquals(
                "  Input: up to 524 characters of request per review, for about 3 s here (a short review takes 1.2 s)",
                lines().get(3));
        add("reviewer.helper.calibrated")
                .put("inputBudgetChars", 200)
                .put("reached", false)
                .put("targetMs", 3000)
                .put("shortMs", 2600)
                .put("longMs", 6400)
                .put("calibrationMs", 9100);
        assertEquals(
                "  Input: 200 characters of request per review, the least; a review takes longer than 3 s here even so"
                        + " (a short one takes 2.6 s)",
                lines().get(3));
        add("reviewer.helper.calibrated")
                .put("inputBudgetChars", 200)
                .put("reached", false)
                .put("targetMs", 3000)
                .put("error", "the last calibration took over 20 s, so the floor is used");
        assertEquals(
                "  Input: 200 characters of request per review, the least: the last calibration took over 20 s, so the floor is used",
                lines().get(3));
        ready("jev-latest", "u");
        assertTrue(lines().stream().noneMatch(x -> x.startsWith("  Input:")), "a server gets the whole request");
    }

    /** Spec 153 (F-05): a stop and its cause stay visible after the helper restarted, and so do restarts after timeouts. */
    @Test
    void aStopStaysVisibleAfterTheRestart() {
        ready("local", null);
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("loadMs", 2700)
                .put("rssMb", 476);
        add("reviewer.helper.failed")
                .put("error", "the model helper stopped (exit code 137, killed by SIGKILL): INFO: vectors-core: AVX2")
                .put("exitCode", 137)
                .put("signal", "SIGKILL");
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("loadMs", 2600)
                .put("rssMb", 470);
        add("reviewer.helper.restarted").put("reason", "a review timed out after 10000 ms");
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("loadMs", 2500)
                .put("rssMb", 470);
        List<String> l = lines();
        assertEquals("Action reviewer: Laya on this machine, ready (loaded in 2.5 s, 470 MB)", l.get(0));
        assertTrue(
                l.contains(
                        "  Last stop: the model helper stopped (exit code 137, killed by SIGKILL): INFO: vectors-core: AVX2; it started again"),
                l.toString());
        assertTrue(l.contains("  Restarted 1 time after a review timed out"), l.toString());
    }

    @Test
    void oneTimeoutAmongManyGetsNoHint() {
        ready("local", null);
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("loadMs", 2000)
                .put("rssMb", -1);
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
        assertEquals(
                "3 of 7 reviews failed, so each asked you; see the last failure above.",
                ReviewerStatus.of(events).hint());
    }

    @Test
    void laysStates() {
        ready("local", null);
        assertEquals("Action reviewer: Laya on this machine, loading", lines().getFirst());
        add("reviewer.helper.failed").put("error", "the model helper stopped");
        assertEquals("Action reviewer: Laya on this machine, failed: the model helper stopped", lines().getFirst());
        add("reviewer.helper.started")
                .put("model", "laya-q8_0")
                .put("loadMs", 900)
                .put("rssMb", 600);
        add("reviewer.helper.stopped").put("reason", "the session ended");
        assertEquals("Action reviewer: Laya on this machine, stopped", lines().getFirst());
        ((ObjectNode) events.getFirst()).put("missing", "jharness-model-helper is not installed next to jharness");
        events.subList(1, events.size()).clear();
        assertEquals(
                "Action reviewer: Laya on this machine, can't run: jharness-model-helper is not installed next to jharness",
                lines().getFirst());
        ((ObjectNode) events.getFirst()).put("missing", "Laya is not downloaded (run jharness models pull laya)");
        assertEquals(
                "Action reviewer: Laya on this machine, not downloaded (run jharness models pull laya)",
                lines().getFirst());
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
