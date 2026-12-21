package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 214 (D-252) AC-06, AC-07: {@code --max-cost} on recorded replies priced like the profile. */
class MaxCostTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    final ByteArrayOutputStream out = new ByteArrayOutputStream();
    final ByteArrayOutputStream err = new ByteArrayOutputStream();

    /** $2 and $10 per million tokens: 10,000 input and 1,000 output tokens cost $0.03 a request. */
    static final String PRICED = "{\"model\": \"c\", \"models\": {\"c\": {\"provider\": \"anthropic\","
            + " \"model\": \"claude-sonnet-5-5\", \"price\": {\"input\": 2, \"output\": 10}}}}";

    static final String UNPRICED =
            "{\"model\": \"c\", \"models\": {\"c\": {\"provider\": \"anthropic\", \"model\": \"claude-sonnet-5-5\"}}}";

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createDirectories(home.resolve(".jharness"));
    }

    private int run(String... args) {
        Main m = new Main();
        m.out = new PrintStream(out, true);
        m.err = new PrintStream(err, true);
        return Main.run(m, args);
    }

    private void settings(String json) throws Exception {
        Files.writeString(home.resolve(".jharness/settings.json"), json);
    }

    /** {@code n} replies of one code block each, then a last one; each reports 10,000 input and 1,000 output tokens. */
    private Path replies(int n, String block) throws Exception {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n; i++) {
            sb.append(Json.write(Json.object()
                            .put("reply", "```js\n" + block + "\n```")
                            .put("inputTokens", 10_000)
                            .put("outputTokens", 1_000)))
                    .append('\n');
        }
        sb.append(Json.write(Json.object().put("reply", "Done.").put("inputTokens", 10_000)))
                .append('\n');
        Path f = tmp.resolve("r.jsonl");
        Files.writeString(f, sb);
        return f;
    }

    private JsonNode result() {
        String[] lines = out.toString(StandardCharsets.UTF_8).strip().split("\n");
        return Json.parse(lines[lines.length - 1]);
    }

    private List<JsonNode> events(String type) throws Exception {
        List<JsonNode> found = new ArrayList<>();
        try (var files = Files.walk(home.resolve(".jharness/sessions"))) {
            for (Path p : files.filter(f ->
                            f.toString().endsWith(".jsonl") && !f.toString().endsWith(".bodies.jsonl"))
                    .toList()) {
                for (JsonNode line : dev.jharness.events.SessionLog.read(p)) {
                    if (line.path("type").asText().equals(type)) {
                        found.add(line);
                    }
                }
            }
        }
        return found;
    }

    /** AC-06: the run stops after the request that reached the limit; no request is sent after it. */
    @Test
    void theRunStopsOnceItsRequestsReachTheLimit() throws Exception {
        settings(PRICED);
        Path r = replies(10, "\"step\"");
        assertEquals(
                1,
                run(
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        r.toString(),
                        "--output",
                        "json",
                        "--max-cost",
                        "0.08",
                        "-p",
                        "loop"));
        JsonNode j = result();
        assertEquals("max_cost", j.get("stopReason").asText(), j.toString());
        assertEquals(1, j.get("exitCode").asInt());
        assertTrue(j.get("error").asText().contains("of --max-cost $0.0800"), j.toString());
        // Three requests: $0.03, $0.06, $0.09; the third passed the limit and no fourth was sent.
        assertEquals(3, j.get("usage").get("requests").asInt(), j.toString());
        assertEquals(0.09, j.get("usage").get("costUsd").asDouble(), 1e-9, j.toString());
        List<JsonNode> hit = events("cost.limit_reached");
        assertEquals(1, hit.size(), hit.toString());
        assertEquals("limit", hit.getFirst().path("reason").asText());
        assertEquals(0.08, hit.getFirst().path("limitUsd").asDouble(), 1e-9);
        assertEquals(0.09, hit.getFirst().path("costUsd").asDouble(), 1e-9);
    }

    /** AC-06: below the limit nothing changes. */
    @Test
    void aRunBelowTheLimitEndsAsUsual() throws Exception {
        settings(PRICED);
        Path r = replies(1, "\"step\"");
        assertEquals(
                0,
                run(
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        r.toString(),
                        "--output",
                        "json",
                        "--max-cost",
                        "5",
                        "-p",
                        "once"));
        JsonNode j = result();
        assertEquals("done", j.get("stopReason").asText(), j.toString());
        assertEquals(2, j.get("usage").get("requests").asInt());
        assertTrue(events("cost.limit_reached").isEmpty());
    }

    /** AC-06: a subagent's requests count, and once the limit is reached the subagent sends none either. */
    @Test
    void subagentsCountAndStopToo() throws Exception {
        settings(PRICED);
        // Main spawns a subagent; the subagent's three replies take the run past $0.08; main then sends nothing more.
        StringBuilder sb = new StringBuilder();
        sb.append(Json.write(Json.object()
                        .put("reply", "```js\napi.spawnAgent({task: \"loop\"})\n```")
                        .put("inputTokens", 10_000)
                        .put("outputTokens", 1_000)))
                .append('\n');
        for (int i = 0; i < 6; i++) {
            sb.append(Json.write(Json.object()
                            .put("reply", "```js\n\"sub step\"\n```")
                            .put("inputTokens", 10_000)
                            .put("outputTokens", 1_000)))
                    .append('\n');
        }
        Path r = tmp.resolve("sub.jsonl");
        Files.writeString(r, sb);
        assertEquals(
                1,
                run(
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        r.toString(),
                        "--output",
                        "json",
                        "--max-cost",
                        "0.08",
                        "-p",
                        "spawn"));
        JsonNode j = result();
        assertEquals("max_cost", j.get("stopReason").asText(), j.toString());
        assertEquals(3, j.get("usage").get("requests").asInt(), j.toString());
        assertEquals(1, j.get("subagents").size(), j.toString());
        assertEquals(1, events("cost.limit_reached").size());
    }

    /** AC-07: a profile without a price can't take a limit; the run doesn't start. */
    @Test
    void aProfileWithoutAPriceIsRefused() throws Exception {
        settings(UNPRICED);
        Path r = replies(1, "\"step\"");
        assertEquals(
                2,
                run(
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        r.toString(),
                        "--output",
                        "json",
                        "--max-cost",
                        "1",
                        "-p",
                        "x"));
        JsonNode j = result();
        assertEquals(2, j.get("exitCode").asInt());
        assertTrue(j.get("error").asText().contains("--max-cost needs a \"price\""), j.toString());
        assertTrue(j.get("session").isNull(), "no session opened");
    }

    /** The flag's own checks. */
    @Test
    void theFlagNeedsPrintModeAndAPositiveAmount() throws Exception {
        settings(PRICED);
        assertEquals(2, run("--home", home.toString(), "--cwd", ws.toString(), "--max-cost", "1"));
        assertTrue(
                err.toString(StandardCharsets.UTF_8).contains("--max-cost works with -p"),
                err.toString(StandardCharsets.UTF_8));
        err.reset();
        assertEquals(2, run("--home", home.toString(), "--cwd", ws.toString(), "--max-cost", "0", "-p", "x"));
        assertTrue(
                err.toString(StandardCharsets.UTF_8).contains("positive number"), err.toString(StandardCharsets.UTF_8));
        err.reset();
        assertEquals(2, run("--home", home.toString(), "--cwd", ws.toString(), "--max-cost", "NaN", "-p", "x"));
        assertTrue(
                err.toString(StandardCharsets.UTF_8).contains("positive number"), err.toString(StandardCharsets.UTF_8));
    }

    private Path lines(com.fasterxml.jackson.databind.node.ObjectNode... replies) throws Exception {
        StringBuilder sb = new StringBuilder();
        for (var r : replies) {
            sb.append(Json.write(r)).append('\n');
        }
        Path f = tmp.resolve("lines.jsonl");
        Files.writeString(f, sb);
        return f;
    }

    private int runCapped(Path replay, String cap) {
        return run(
                "--home",
                home.toString(),
                "--cwd",
                ws.toString(),
                "--replay",
                replay.toString(),
                "--output",
                "json",
                "--max-cost",
                cap,
                "-p",
                "go");
    }

    /** Review F7 of PR #352: a reply without a price ends the run, and nothing is sent after it. */
    @Test
    void anUnpricedReplyStopsTheRun() throws Exception {
        settings(PRICED);
        Path r = lines(
                Json.object().put("reply", "```js\n\"one\"\n```").put("inputTokens", 1_000),
                Json.object()
                        .put("reply", "```js\n\"two\"\n```")
                        .put("inputTokens", 1_000)
                        .put("unpriced", true),
                Json.object().put("reply", "```js\n\"three\"\n```").put("inputTokens", 1_000),
                Json.object().put("reply", "Done."));
        assertEquals(1, runCapped(r, "5"));
        JsonNode j = result();
        assertEquals("max_cost", j.get("stopReason").asText(), j.toString());
        assertEquals(2, j.get("usage").get("requests").asInt(), j.toString());
        assertEquals(
                "unpriced",
                events("cost.limit_reached").getFirst().path("reason").asText());
    }

    /** Review F7 of PR #352: the compaction's request reaches the limit; the turn sends nothing after it. */
    @Test
    void noRequestFollowsACompactionThatReachedTheLimit() throws Exception {
        settings(PRICED);
        // 30,000 tokens fill the replay's window, so the next step compacts first: that request costs $0.06 too.
        Path r = lines(
                Json.object().put("reply", "```js\n\"big\"\n```").put("inputTokens", 30_000),
                Json.object()
                        .put("reply", "The user asked to go; one step ran.")
                        .put("inputTokens", 30_000),
                Json.object().put("reply", "```js\n\"after\"\n```").put("inputTokens", 1_000),
                Json.object().put("reply", "Done."));
        assertEquals(1, runCapped(r, "0.1"));
        JsonNode j = result();
        assertEquals("max_cost", j.get("stopReason").asText(), j.toString());
        assertEquals(2, j.get("usage").get("requests").asInt(), j.toString());
    }

    /** Review F6 of PR #352: a compaction that ran out of room isn't tried again once the limit is reached. */
    @Test
    void aCompactionRetryWaitsForTheGate() throws Exception {
        settings(PRICED);
        Path r = lines(
                Json.object().put("reply", "```js\n\"big\"\n```").put("inputTokens", 30_000),
                Json.object().put("reply", "").put("stopReason", "max_tokens").put("inputTokens", 30_000),
                Json.object().put("reply", "The retried summary.").put("inputTokens", 30_000),
                Json.object().put("reply", "Done."));
        runCapped(r, "0.1");
        JsonNode j = result();
        assertEquals("max_cost", j.get("stopReason").asText(), j.toString());
        assertEquals(2, j.get("usage").get("requests").asInt(), j.toString());
    }
}
