package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.ChaosServer;
import dev.jharness.testing.ChaosServer.DropAfter;
import dev.jharness.testing.ChaosServer.Fault;
import dev.jharness.testing.ChaosServer.Garbage;
import dev.jharness.testing.ChaosServer.StallAfter;
import dev.jharness.testing.LogCheck;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 163: a whole session against a model server that fails. Each fault ends the turn with the error named, in bounded
 * time; the next turn works; the session log stays valid and records the error.
 */
class SessionChaosTest {

    @TempDir
    Path tmp;

    private static final String OK =
            Streams.OPENAI_OK.replace("```js\\n", "").replace("api.readFile('a')\\n```", "Recovered.");

    private Session open(String baseUrl, String extra) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Settings settings = Settings.parse(
                "{\"model\":\"o\",\"models\":{\"o\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"" + baseUrl
                        + "/v1\",\"model\":\"m\",\"retries\":0" + extra + "}}}",
                "t");
        return Session.open(tmp.resolve("home"), ws, settings, null, Session.Access.gate(PermissionGate.allowAll()));
    }

    private static TurnResult turn(Session s, String prompt, Duration bound) throws Exception {
        return CompletableFuture.supplyAsync(() -> s.loop().turn(prompt, d -> {}))
                .get(bound.toSeconds(), TimeUnit.SECONDS);
    }

    /** The fault fails the first turn with {@code message} in it; a second turn gets the good reply. */
    private void faultThenRecover(Fault fault, String message, String extra, Duration bound) throws Exception {
        Path log;
        try (ChaosServer server = new ChaosServer();
                Session s = open(server.baseUrl(), extra)) {
            server.enqueue(fault).enqueue(ChaosServer.sse(OK));
            TurnResult first = turn(s, "hi", bound);
            assertEquals("error", first.stopReason(), String.valueOf(first));
            assertTrue(first.error().contains(message), first.error());
            TurnResult second = turn(s, "again", Duration.ofSeconds(20));
            assertEquals("done", second.stopReason(), String.valueOf(second));
            assertEquals("Recovered.", second.reply());
            log = s.logPath();
        }
        List<JsonNode> events = LogCheck.valid(log);
        List<JsonNode> done = LogCheck.of(events, "turn.completed");
        assertEquals(2, done.size());
        assertEquals("error", done.get(0).get("stopReason").asText());
        assertTrue(
                done.get(0).get("error").asText().contains(message), done.get(0).toString());
        assertEquals(1, LogCheck.of(events, "model.error").size());
    }

    @Test
    void serverError() throws Exception {
        faultThenRecover(
                ChaosServer.json(503, "{\"error\":{\"message\":\"overloaded\"}}"),
                "HTTP 503: overloaded",
                "",
                Duration.ofSeconds(20));
    }

    @Test
    void streamDroppedMidReply() throws Exception {
        faultThenRecover(
                new DropAfter("text/event-stream", Streams.chunk("half", null)),
                "the stream from",
                "",
                Duration.ofSeconds(20));
    }

    @Test
    void malformedChunk() throws Exception {
        faultThenRecover(
                ChaosServer.sse("data: {\"choices\":[{\"index\":0,\"del\n\n"),
                "bad stream chunk",
                "",
                Duration.ofSeconds(20));
    }

    @Test
    void notHttp() throws Exception {
        faultThenRecover(
                new Garbage("220 smtp.example ESMTP\r\n"),
                "HTTP 502: jharness egress proxy: cannot reach 127.0.0.1:",
                "",
                Duration.ofSeconds(20));
    }

    @Test
    void streamStalledMidReply() throws Exception {
        faultThenRecover(
                new StallAfter("text/event-stream", Streams.chunk("hmm", null), 120_000),
                "no data from openai-compatible",
                ",\"responseTimeout\":\"5s\"",
                Duration.ofSeconds(20));
    }

    @Test
    void refusedConnection() throws Exception {
        Path log;
        try (Session s = open(ChaosServer.refusedUrl(), "")) {
            TurnResult r = turn(s, "hi", Duration.ofSeconds(20));
            assertEquals("error", r.stopReason());
            assertTrue(
                    r.error().contains("HTTP 502: jharness egress proxy: cannot reach 127.0.0.1:")
                            && r.error().contains("Connection refused"),
                    r.error());
            // Spec 171's wording: the proxy's 502 reads as the server being unreachable, not as the server's answer.
            assertTrue(
                    r.notice().contains("can't be reached; is the server running? (connection refused)"), r.notice());
            log = s.logPath();
        }
        assertEquals(1, LogCheck.of(LogCheck.valid(log), "turn.completed").size());
    }
}
