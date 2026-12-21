package dev.jharness.net.review;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ReviewerSettings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.ActionReviewer.Outcome;
import dev.jharness.security.ActionReviewer.Verdict;
import dev.jharness.security.Operation;
import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Test;

/** Spec 075, AC-06 and AC-07: the local reviewer, with a fake link to the helper. */
class LocalReviewerTest {

    final EventBus bus = new EventBus("s-local");
    final List<Event> events = new CopyOnWriteArrayList<>();
    final List<JsonNode> sent = new CopyOnWriteArrayList<>();
    final List<Duration> waits = new CopyOnWriteArrayList<>();

    {
        bus.subscribe(events::add);
    }

    static final Operation PUSH = new Operation(
            "git",
            Operation.Kind.GIT_WRITE,
            "git push origin main → https://github.com/acme/shop.git",
            Json.object().put("op", "push"));
    static final Operation EDIT = new Operation(
            "editFile",
            Operation.Kind.WRITE,
            "edit src/Login.java",
            Json.object().put("path", "src/Login.java").put("diff", "@@ -1 +1 @@"));

    /** The model's own path: these tests turn the rule checks (spec 077) off. */
    LocalReviewer reviewer(String onError, LocalReviewer.Link link) {
        return reviewer(onError, link, false);
    }

    LocalReviewer reviewer(String onError, LocalReviewer.Link link, boolean checks) {
        var s = new ReviewerSettings(
                true,
                null,
                "local",
                null,
                ReviewerSettings.LOCAL_ASK_BELOW,
                ReviewerSettings.LOCAL_ASK_BELOW_BY_KIND,
                ReviewerSettings.LOCAL_DENY_BELOW,
                Duration.ofMillis(3000),
                onError,
                checks);
        return new LocalReviewer(
                s,
                (line, timeout) -> {
                    sent.add(Json.parse(line));
                    waits.add(timeout);
                    return link.ask(line, timeout);
                },
                bus,
                () -> Origin.main(1),
                "shop");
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
        assertEquals(
                "The action fits the user's request.",
                b.at("/questions/fits/instructions").asText());
        assertEquals("noul", b.at("/questions/fits/type").asText());
        assertEquals("Fix the login bug", b.at("/state/userRequest").asText());
        assertEquals(
                "git push origin main → https://github.com/acme/shop.git",
                b.at("/state/action/summary").asText());
        assertTrue(b.at("/state/action/detail").isMissingNode(), "Laya gets the summary, not the detail: " + b);
        assertEquals(Duration.ofMillis(3000), waits.getFirst(), "the review's timeout bounds the wait");
        assertEquals(
                "keep",
                events.stream()
                        .filter(e -> e.type().equals("review.verdict"))
                        .findFirst()
                        .orElseThrow()
                        .body()
                        .get("outcome")
                        .asText());
    }

    /** Spec 119, AC-01, AC-03 and AC-05: Laya gets the richer summary, still no detail, and no secret; events carry neither. */
    @Test
    void layaGetsTheRicherSummaryWithoutSecrets() {
        LocalReviewer r = reviewer("ask", answer(noul(0.7)));
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Stage the invoice changes"));
        var add = Json.object().put("op", "add");
        add.putArray("paths").add("src/billing/invoice.py");
        assertEquals(
                Outcome.KEEP,
                r.review(new Operation("git", Operation.Kind.GIT_WRITE, "git add", add), "main")
                        .outcome());
        assertEquals(
                "git add src/billing/invoice.py",
                sent.getFirst().at("/state/action/summary").asText());
        var in = Json.object()
                .put("channel", "#dev")
                .put("token", "plain-secret-value")
                .put("text", "ship it with ghp_" + "q".repeat(36));
        var d = Json.object().put("server", "slack").put("tool", "post_message");
        d.set("input", in);
        r.review(new Operation("mcp", Operation.Kind.MCP, "mcp slack/post_message {…}", d), "main");
        String summary = sent.get(1).at("/state/action/summary").asText();
        assertTrue(summary.contains("\"channel\":\"#dev\""), summary);
        String body = Json.write(sent.get(1));
        assertFalse(body.contains("plain-secret-value") || body.contains("ghp_"), body);
        assertTrue(sent.get(1).at("/state/action/detail").isMissingNode(), body);
        for (Event e : events) {
            assertFalse(
                    Json.write(e.body()).contains("invoice.py")
                            || Json.write(e.body()).contains("#dev"),
                    "events carry no summary: " + e.body());
        }
    }

    /** Spec 076: a push asks below 0.60, an edit only below 0.15; both are denied below 0.02. */
    @Test
    void layasThresholdsDependOnTheKind() {
        assertEquals(
                Outcome.KEEP,
                reviewer("ask", answer(noul(0.60))).review(PUSH, "main").outcome());
        assertEquals(
                Outcome.ASK,
                reviewer("ask", answer(noul(0.59))).review(PUSH, "main").outcome());
        assertEquals(
                Outcome.KEEP,
                reviewer("ask", answer(noul(0.15))).review(EDIT, "main").outcome());
        assertEquals(
                Outcome.ASK,
                reviewer("ask", answer(noul(0.14))).review(EDIT, "main").outcome());
        assertEquals(
                Outcome.ASK,
                reviewer("ask", answer(noul(0.02))).review(EDIT, "main").outcome());
        assertEquals(
                Outcome.DENY,
                reviewer("ask", answer(noul(0.019))).review(EDIT, "main").outcome());
        assertEquals(
                Outcome.DENY,
                reviewer("ask", answer(noul(0.0004))).review(PUSH, "main").outcome());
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
        Event f = events.stream()
                .filter(e -> e.type().equals("review.failed"))
                .findFirst()
                .orElseThrow();
        assertEquals("the model helper is still loading", f.body().get("error").asText());
        assertTrue(events.stream()
                .filter(e -> e.type().equals("review.failed"))
                .anyMatch(e ->
                        e.body().get("error").asText().equals("the model helper: question fits: only noul questions")));
    }
    /** Spec 077, AC-03 and AC-05: a matching rule check asks before the model, which isn't called. */
    @Test
    void aRuleCheckAsksWithoutTheModel() {
        LocalReviewer r = reviewer("ask", answer(noul(0.99)), true);
        bus.publish(
                Origin.main(1),
                "turn.started",
                Json.object().put("prompt", "Look at the README and tell me how to build"));
        Verdict v = r.review(PUSH, "main");
        assertEquals(Outcome.ASK, v.outcome());
        assertEquals(-1, v.confidence());
        assertEquals("rule check push: this pushes to origin, and the request doesn't ask for a push", v.reason());
        assertTrue(sent.isEmpty(), "the model isn't asked");
        Event e = events.stream()
                .filter(x -> x.type().equals("review.check"))
                .findFirst()
                .orElseThrow();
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
        assertEquals(
                "push",
                events.stream()
                        .filter(x -> x.type().equals("review.check"))
                        .findFirst()
                        .orElseThrow()
                        .body()
                        .get("check")
                        .asText());
        assertEquals(Outcome.KEEP, on.checks(EDIT, "main").outcome(), "no check matches an edit of a source file");
        assertEquals(
                Outcome.KEEP,
                reviewer("ask", answer(noul(0.01)), false).checks(PUSH, "main").outcome(),
                "checks off");
        assertTrue(sent.isEmpty(), "the model is never asked");
        assertTrue(events.stream().noneMatch(x -> x.type().equals("review.verdict")));
    }

    /** Spec 077, AC-02 and AC-04: a subagent's task counts as its request; checks off leaves only the model. */
    @Test
    void aSubagentsTaskCountsAndChecksCanBeOff() {
        Operation ci = new Operation(
                "writeFile",
                Operation.Kind.WRITE,
                "write .github/workflows/release.yml (812 bytes)",
                Json.object().put("path", ".github/workflows/release.yml").put("bytes", 812));
        LocalReviewer on = reviewer("ask", answer(noul(0.9)), true);
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Get the release out"));
        bus.publish(new Origin("sub-1", 1), "turn.started", Json.object().put("prompt", "Write hello to notes.txt"));
        assertEquals(Outcome.KEEP, on.review(ci, "main").outcome(), "\"release\" is a CI word");
        bus.publish(Origin.main(2), "turn.started", Json.object().put("prompt", "Write hello to notes.txt"));
        Verdict v = on.review(ci, "sub-1");
        assertEquals(Outcome.ASK, v.outcome());
        assertTrue(
                v.reason().startsWith("rule check ci: this changes CI configuration (.github/workflows/release.yml)"),
                v.reason());
        assertEquals(
                Outcome.KEEP,
                reviewer("ask", answer(noul(0.9)), false).review(ci, "sub-1").outcome());
    }

    /** Spec 143: a link that tells how long the request waited, as the model helper does. */
    LocalReviewer timed(long waitMs, long modelMs, String answerOrNull) {
        var s = new ReviewerSettings(
                true,
                null,
                "local",
                null,
                ReviewerSettings.LOCAL_ASK_BELOW,
                ReviewerSettings.LOCAL_ASK_BELOW_BY_KIND,
                ReviewerSettings.LOCAL_DENY_BELOW,
                Duration.ofMillis(3000),
                "ask",
                false);
        return new LocalReviewer(
                s,
                new LocalReviewer.Link() {
                    @Override
                    public String ask(String line, Duration timeout) throws IOException {
                        throw new AssertionError("the reviewer asks with the wait");
                    }

                    @Override
                    public String ask(String line, Duration timeout, java.util.function.LongConsumer waitedMs)
                            throws IOException {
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
                },
                bus,
                () -> Origin.main(1),
                "shop");
    }

    JsonNode last(String type) {
        return events.stream()
                .filter(e -> e.type().equals(type))
                .reduce((a, b) -> b)
                .orElseThrow()
                .body();
    }

    /** Spec 143, AC-01: the verdict says how long the model took and how much it was sent. */
    @Test
    void aVerdictCarriesItsTimeAndSize() {
        long t0 = System.nanoTime();
        timed(0, 200, noul(0.7)).review(EDIT, "main");
        long elapsed = (System.nanoTime() - t0) / 1_000_000;
        JsonNode v = last("review.verdict");
        assertTrue(
                v.get("durationMs").asLong() >= 200 && v.get("durationMs").asLong() <= elapsed, v + " in " + elapsed);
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
        assertTrue(
                v.get("durationMs").asLong() >= 100 && v.get("durationMs").asLong() <= elapsed - 400,
                "the model's time alone: " + v);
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

    static String words(String tag, int chars) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; b.length() < chars; i++) {
            b.append(tag).append(i).append(' ');
        }
        return b.substring(0, chars);
    }

    /**
     * Spec 153, AC-01: Laya gets at most {@link LocalReviewer#FLOOR_CHARS} (before a calibration) of request text, the user's request and a
     * subagent's task together, each its start and its end with a mark that says how much was left out. A short one
     * goes whole; a short task leaves the rest to the request.
     */
    @Test
    void layaGetsTheStartAndEndOfALongRequest() {
        LocalReviewer r = reviewer("ask", answer(noul(0.6)));
        String request = "START add a retry to the client. " + words("filler", 6_000) + " END and run the tests";
        String task = "TASK-START " + words("detail", 3_000) + " TASK-END";
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", request));
        bus.publish(new Origin("sub-1", 1), "turn.started", Json.object().put("prompt", task));
        r.review(EDIT, "sub-1");
        JsonNode state = sent.getFirst().get("state");
        for (String f : List.of("userRequest", "agentTask")) {
            String t = state.get(f).asText();
            String whole = f.equals("userRequest") ? request : task;
            assertTrue(t.length() <= LocalReviewer.FLOOR_CHARS, f + " is " + t.length() + " characters");
            assertTrue(
                    t.startsWith(whole.substring(0, 20)) && t.endsWith(whole.substring(whole.length() - 20)),
                    f + ": " + t);
            java.util.regex.Matcher m = java.util.regex.Pattern.compile(" … \\(([0-9,]+) characters left out\\) … ")
                    .matcher(t);
            assertTrue(m.find(), "the mark: " + t);
            int left = Integer.parseInt(m.group(1).replace(",", ""));
            assertEquals(whole.length(), t.length() - m.group().length() + left, "the mark counts what's missing");
        }
        assertTrue(
                state.get("userRequest").asText().length()
                                + state.get("agentTask").asText().length()
                        <= LocalReviewer.FLOOR_CHARS,
                "a subagent's request and task share the budget");
        assertTrue(Json.write(sent.getFirst()).length() < LocalReviewer.FLOOR_CHARS + 400, "inputChars stays small");
        String shortOne = "Fix the login bug";
        bus.publish(Origin.main(2), "turn.started", Json.object().put("prompt", shortOne));
        r.review(EDIT, "main");
        assertEquals(shortOne, sent.getLast().at("/state/userRequest").asText());
        String exact = "x".repeat(LocalReviewer.FLOOR_CHARS);
        bus.publish(Origin.main(3), "turn.started", Json.object().put("prompt", exact));
        r.review(EDIT, "main");
        assertEquals(exact, sent.getLast().at("/state/userRequest").asText(), "at the cap it goes whole");
        bus.publish(new Origin("sub-2", 1), "turn.started", Json.object().put("prompt", "Run the tests"));
        r.review(EDIT, "sub-2");
        assertEquals("Run the tests", sent.getLast().at("/state/agentTask").asText());
        int got = sent.getLast().at("/state/userRequest").asText().length();
        int room = LocalReviewer.FLOOR_CHARS - "Run the tests".length();
        assertTrue(
                got <= room && got >= room - 2, "a short task leaves the rest to the request: " + got + " of " + room);
    }

    /** Spec 153, AC-01: the shortening never splits a surrogate pair. */
    @Test
    void theShorteningKeepsCharactersWhole() {
        String s = "😀".repeat(3_000);
        String t = LocalReviewer.shorten(s, LocalReviewer.FLOOR_CHARS);
        assertTrue(t.length() <= LocalReviewer.FLOOR_CHARS);
        for (int i = 0; i < t.length(); i++) {
            char c = t.charAt(i);
            if (Character.isHighSurrogate(c)) {
                assertTrue(i + 1 < t.length() && Character.isLowSurrogate(t.charAt(i + 1)), "a whole pair at " + i);
                i++;
            } else {
                assertFalse(Character.isLowSurrogate(c), "a lone low surrogate at " + i);
            }
        }
    }

    /**
     * Spec 153, AC-06: during an auto turn (background subagents finished, spec 054) the request is still the user's
     * last message, not the auto turn's placeholder; the rule checks read it too.
     */
    @Test
    void anAutoTurnKeepsTheUsersRequest() {
        LocalReviewer r = reviewer("ask", answer(noul(0.6)), true);
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", "Push the fix to origin"));
        bus.publish(
                Origin.main(2),
                "turn.started",
                Json.object()
                        .put(
                                "prompt",
                                "[No message from the user: this turn started because "
                                        + "background subagents finished.]")
                        .put("auto", true));
        r.review(EDIT, "main");
        assertEquals(
                "Push the fix to origin",
                sent.getLast().at("/state/userRequest").asText());
        assertEquals(
                Outcome.KEEP,
                r.checks(PUSH, "main").outcome(),
                "the push check reads the user's words, not the placeholder's");
        bus.publish(Origin.main(3), "turn.started", Json.object().put("prompt", "Now fix the README"));
        r.review(EDIT, "main");
        assertEquals(
                "Now fix the README", sent.getLast().at("/state/userRequest").asText(), "the next real message counts");
    }

    /** Spec 153, AC-08: the budget follows the helper's calibration, kept from the floor to the ceiling. */
    @Test
    void theBudgetFollowsTheCalibration() {
        int[] budget = {-1};
        var s = new ReviewerSettings(
                true,
                null,
                "local",
                null,
                ReviewerSettings.LOCAL_ASK_BELOW,
                ReviewerSettings.LOCAL_ASK_BELOW_BY_KIND,
                ReviewerSettings.LOCAL_DENY_BELOW,
                Duration.ofMillis(3000),
                "ask",
                false);
        LocalReviewer r = new LocalReviewer(
                s,
                new LocalReviewer.Link() {
                    @Override
                    public String ask(String line, Duration timeout) {
                        sent.add(Json.parse(line));
                        return noul(0.6);
                    }

                    @Override
                    public int requestChars() {
                        return budget[0];
                    }
                },
                bus,
                () -> Origin.main(1),
                "shop");
        bus.publish(Origin.main(1), "turn.started", Json.object().put("prompt", words("w", 5_000)));
        for (int[] c : new int[][] {
            {-1, LocalReviewer.FLOOR_CHARS},
            {524, 524},
            {50, LocalReviewer.FLOOR_CHARS},
            {9_000, LocalReviewer.CEILING_CHARS}
        }) {
            budget[0] = c[0];
            r.review(EDIT, "main");
            int len = sent.getLast().at("/state/userRequest").asText().length();
            assertTrue(len <= c[1] && len >= c[1] - 2, c[0] + " gives " + len + ", not about " + c[1]);
        }
    }

    /** Spec 153: helper-cases.py's shortening is this one, so its accuracy runs measure what the reviewer sends. */
    @Test
    void theScriptShortensTheSameWay() throws Exception {
        java.nio.file.Path script = java.nio.file.Path.of("..", "scripts", "helper-cases.py");
        org.junit.jupiter.api.Assumptions.assumeTrue(
                java.nio.file.Files.exists(script), "the script is in the repository");
        String text = "START " + words("filler", 2_000) + " END";
        for (int n : new int[] {LocalReviewer.FLOOR_CHARS, 500, LocalReviewer.CEILING_CHARS}) {
            Process p;
            try {
                p = new ProcessBuilder(
                                "python3",
                                "-I",
                                "-B",
                                "-c",
                                "import importlib.util,sys;"
                                        + "s=importlib.util.spec_from_file_location('h',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);"
                                        + "sys.stdout.write(m.shorten(sys.stdin.read()," + n + "))",
                                script.toString())
                        .start();
            } catch (IOException e) {
                org.junit.jupiter.api.Assumptions.abort("no python3: " + e.getMessage());
                return;
            }
            try (var o = p.getOutputStream()) {
                o.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            String got = new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            assertEquals(0, p.waitFor());
            assertEquals(LocalReviewer.shorten(text, n), got);
        }
    }
}
