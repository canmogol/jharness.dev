package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import org.junit.jupiter.api.Test;

/** Spec 110: what the waiting line says, when it shows and how it looks. */
class WaitingLineTest {

    long now = 1_000_000;
    final WaitingLine line = new WaitingLine(false);

    WaitingLineTest() {
        line.clock = () -> now;
    }

    private static Event event(String agent, String type, ObjectNode body) {
        // Built directly: the bus checks each type's required fields, which these rules don't read.
        return new Event("e-1", java.time.Instant.EPOCH, "s-test", agent, 1, "host", type, body);
    }

    private boolean on(String type) {
        return line.onEvent(event("main", type, Json.object()));
    }

    @Test
    void theExampleFromTheRequest() {
        on("turn.started");
        assertNull(line.render("sonnet", 0, true, 80), "nothing before the request goes out");
        assertTrue(on("model.request"));
        now += 14_000;
        assertEquals("⠹ sonnet is thinking · 14s · Esc stops", line.render("sonnet", 2, true, 80));
    }

    @Test
    void textOnScreenEndsTheWait() {
        on("model.request");
        assertTrue(on("model.delta"));
        assertNull(line.render("opus", 0, true, 80));
        assertFalse(on("model.delta"), "no change, no redraw");
    }

    @Test
    void hiddenThinkingKeepsItShownThinkingEndsIt() {
        on("model.request");
        assertFalse(on("model.thinking_delta"));
        assertTrue(line.active(), "ui.thinking=hide: thinking is still waiting, to the user");
        WaitingLine shown = new WaitingLine(true);
        shown.onEvent(event("main", "model.request", Json.object()));
        assertTrue(shown.onEvent(event("main", "model.thinking_delta", Json.object())));
        assertFalse(shown.active(), "ui.thinking=show: the thinking text is on screen");
    }

    @Test
    void codeAndBuildToolsThenBackToCode() {
        on("sandbox.run_started");
        now += 2_000;
        line.onEvent(event("main", "process.started", Json.object().put("executable", "/usr/bin/mvn")));
        now += 65_000;
        assertEquals("⠋ sonnet is running mvn · 1m 05s · Esc stops", line.render("sonnet", 0, true, 80));
        line.onEvent(event("main", "process.completed", Json.object().put("executable", "/usr/bin/mvn")));
        assertEquals(
                "⠋ sonnet is running code · 1m 07s · Esc stops",
                line.render("sonnet", 0, true, 80),
                "the code run's own time");
        assertTrue(on("sandbox.run_completed"));
        assertFalse(line.active());
    }

    /** Spec 175: a process outside the agent's code run (a plugin's git, which carries main) shows nothing. */
    @Test
    void aProcessOutsideACodeRunChangesNothing() {
        assertFalse(line.onEvent(event("main", "process.started", Json.object().put("executable", "git"))));
        assertFalse(line.active());
    }

    @Test
    void aBackgroundProcessChangesNothing() {
        on("sandbox.run_started");
        assertFalse(line.onEvent(event(
                "main",
                "process.started",
                Json.object().put("executable", "npm").put("background", true))));
        assertEquals("⠋ sonnet is running code · 0s · Esc stops", line.render("sonnet", 0, true, 80));
    }

    @Test
    void aQuestionForTheUserHidesItUntilAnswered() {
        on("sandbox.run_started");
        assertTrue(on("question.waiting"));
        assertFalse(line.active(), "the user is the one waited for");
        assertTrue(on("question.wait_ended"));
        assertTrue(line.active());
    }

    /**
     * Spec 123 (release test F-02): a held question let go to the terminal ("asked") is asked there next, so the line stays
     * hidden while the terminal asks it, and comes back, counting from then, once it was answered.
     */
    @Test
    void aQuestionAskedInTheTerminalHidesItUntilAnswered() {
        on("sandbox.run_started");
        on("question.waiting");
        assertFalse(
                line.onEvent(event("main", "question.wait_ended", Json.object().put("outcome", "asked"))),
                "the terminal asks it next");
        assertFalse(line.active());
        line.asking(true);
        now += 9_000;
        assertFalse(line.active(), "the user is the one waited for");
        assertNull(line.render("sonnet", 0, true, 80));
        line.asking(false);
        assertEquals(
                "⠋ sonnet is running code · 0s · Esc stops",
                line.render("sonnet", 0, true, 80),
                "counting again from the answer");
    }

    /** Spec 123 (F-02): a question asked at once (not held first), as on the main chat during a turn, hides it too. */
    @Test
    void aQuestionAskedAtOnceHidesIt() {
        on("sandbox.run_started");
        line.asking(true);
        assertNull(line.render("sonnet", 0, true, 80));
        line.onEvent(event("main", "process.started", Json.object().put("executable", "git")));
        assertNull(line.render("sonnet", 0, true, 80), "nothing shows while the question waits");
        line.asking(false);
        assertTrue(line.active());
    }

    @Test
    void theTurnEndingHidesIt() {
        on("model.request");
        assertTrue(on("turn.completed"));
        assertFalse(line.active());
        on("model.request");
        assertTrue(on("loop.result"));
    }

    /** Spec 186 (release test round 3 F-05): an unreachable server, as the tester saw it at 100 and 80 columns. */
    @Test
    void anUnreachableServerKeepsItsAddressAndTheHint() {
        on("model.request");
        ObjectNode retry = Json.object()
                .put("profile", "local")
                .put("server", "127.0.0.1:9")
                .put("reason", "unreachable: Connection refused")
                .put("attempt", 4)
                .put("attempts", 5)
                .put("waitMs", 1000);
        line.onEvent(event("main", "model.retry", retry));
        assertEquals(
                "⠋ local at 127.0.0.1:9 (connection refused) · retry 4 of 5 in 1s · Esc stops · /model switches",
                line.render("local", 0, true, 100));
        assertEquals(
                "⠋ local at 127.0.0.1:9 (connection refused) · retry 4 of 5 in 1s · Esc stops",
                line.render("local", 0, true, 80));
        assertEquals(
                "⠋ local at 127.0.0.1:9 can't be reached; is the server running? (connection refused) · retry 4 of 5 in 1s · Esc stops"
                        + " · /model switches",
                line.render("local", 0, true, 140));
    }

    /** Spec 171 (D-207): one line in place for the retries: the cause, a countdown, the keys; narrower, shorter forms. */
    @Test
    void aRetryIsOneLineInPlace() {
        on("model.request");
        ObjectNode retry = Json.object()
                .put("profile", "qwen3.5-9b-mlx")
                .put("server", "localhost:1234")
                .put("reason", "HTTP 502")
                .put("attempt", 3)
                .put("attempts", 5)
                .put("waitMs", 4000);
        assertTrue(line.onEvent(event("main", "model.retry", retry)));
        assertEquals(
                "⠋ qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502) · retry 3 of 5 in 4s · Esc stops · /model switches",
                line.render("opus", 0, true, 140));
        now += 1500;
        assertEquals(
                "⠋ qwen3.5-9b-mlx at localhost:1234 isn't answering properly (HTTP 502) · retry 3 of 5 in 3s · Esc stops",
                line.render("opus", 0, true, 110),
                "it counts down; narrower, without the /model hint");
        // Spec 186 (release test round 3 F-05): the server, "3 of 5" and the hint stay while they fit.
        assertEquals(
                "⠋ qwen3.5-9b-mlx at localhost:1234 (HTTP 502) · retry 3 of 5 in 3s · Esc stops · /model switches",
                line.render("opus", 0, true, 100));
        assertEquals(
                "⠋ qwen3.5-9b-mlx at localhost:1234 (HTTP 502) · retry 3 of 5 in 3s · Esc stops",
                line.render("opus", 0, true, 80));
        assertEquals("⠋ qwen3.5-9b-mlx (HTTP 502) · retry 3 of 5 in 3s · Esc stops", line.render("opus", 0, true, 65));
        assertEquals(
                "⠋ HTTP 502 · retry 3 of 5 in 3s · Esc stops",
                line.render("opus", 0, true, 50),
                "no room for the name");
        assertTrue(
                line.onEvent(event("main", "model.retry", retry.deepCopy().put("attempt", 4))),
                "the next retry changes it");
        ObjectNode again = Json.object().put("profile", "qwen3.5-9b-mlx").put("attempt", 4);
        line.onEvent(event("main", "model.request", again));
        now += 2000;
        assertEquals(
                "⠋ trying qwen3.5-9b-mlx again (attempt 4 of 5) · 2s · Esc stops", line.render("opus", 0, true, 80));
        line.onEvent(event(
                "main", "model.request", Json.object().put("profile", "opus").put("attempt", 1)));
        assertEquals(
                "⠋ opus is thinking · 0s · Esc stops",
                line.render("opus", 0, true, 80),
                "a switched model starts over");
        assertTrue(line.follows("main"));
        assertFalse(line.follows("sub-1"));
    }

    /** At 50 columns the attempt count and "Esc stops" stay whole: the name goes first, then the cause. */
    @Test
    void aNarrowRetryKeepsTheCountAndEsc() {
        on("model.request");
        ObjectNode retry = Json.object()
                .put("profile", "flaky")
                .put("server", "127.0.0.1:33531")
                .put("reason", "HTTP 502")
                .put("attempt", 2)
                .put("attempts", 5)
                .put("waitMs", 3000);
        line.onEvent(event("main", "model.retry", retry));
        assertEquals("⠋ flaky (HTTP 502) · retry 2 of 5 in 3s · Esc stops", line.render("flaky", 0, true, 52));
        assertEquals("⠋ flaky (HTTP 502) · retry 2/5 in 3s · Esc stops", line.render("flaky", 0, true, 50));
        assertEquals("⠋ HTTP 502 · retry 2 of 5 in 3s · Esc stops", line.render("flaky", 0, true, 46));
        assertEquals("⠋ retry 2 of 5 in 3s · Esc stops", line.render("flaky", 0, true, 40));
        assertEquals("| retry 2 of 5 in 3s - Esc stops", line.render("flaky", 0, false, 40));
        String cut = line.render("flaky", 0, true, 20);
        assertEquals(19, cut.length(), cut);
        assertTrue(cut.startsWith("⠋ retry 2 of 5") && cut.endsWith("…"), cut);
        line.onEvent(event("main", "model.retry", retry.deepCopy().put("reason", "unreachable: Connection refused")));
        assertEquals(
                "⠋ retry 2 of 5 in 3s · Esc stops",
                line.render("flaky", 0, true, 50),
                "a cause that doesn't fit is left out, not cut");
    }

    @Test
    void otherAgentsDontCountUntilFollowed() {
        assertFalse(line.onEvent(event("sub-1", "model.request", Json.object())));
        line.follow("sub-1");
        assertTrue(line.onEvent(event("sub-1", "model.request", Json.object())));
        line.follow("main");
        assertFalse(line.active(), "switching back starts clean");
    }

    @Test
    void asciiNarrowAndNameless() {
        on("model.request");
        assertEquals("| sonnet is thinking - 0s - Esc stops", line.render("sonnet", 0, false, 80));
        assertEquals("/ sonnet is thinking - 0s - Esc stops", line.render("sonnet", 1, false, 80), "the next frame");
        String narrow = line.render("sonnet", 0, true, 20);
        assertEquals(19, narrow.length());
        assertTrue(narrow.endsWith("…"), narrow);
        assertTrue(line.render(null, 0, true, 80).contains(" the model is thinking"));
    }
}
