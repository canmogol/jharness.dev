package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.agent.SessionState;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.ChaosServer;
import dev.jharness.testing.ChaosServer.StallAfter;
import dev.jharness.testing.LogCheck;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 163: the terminal when the model fails. The error is on screen, the retry line says what is retried, the prompt
 * comes back for the next message, and a session log or state that can't be written says so.
 */
class TuiChaosTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();

    private static final String OK = """
            data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"Recovered."},"finish_reason":null}]}

            data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

            data: [DONE]

            """;

    private Terminal terminal(String input) throws Exception {
        Terminal t = new DumbTerminal(
                "test",
                "dumb",
                new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)),
                screen,
                StandardCharsets.UTF_8);
        t.setSize(org.jline.terminal.Size.of(200, 50));
        return t;
    }

    private Session open(ChaosServer server, String extra) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Settings settings = Settings.parse(
                "{\"model\":\"o\",\"models\":{\"o\":{\"provider\":\"openai-compatible\",\"baseUrl\":\""
                        + server.baseUrl() + "/v1\",\"model\":\"m\"" + extra + "}}}",
                "t");
        return Session.open(tmp.resolve("home"), ws, settings, null, Session.Access.gate(PermissionGate.allowAll()));
    }

    /** Runs the TUI to its end, which must come within {@code seconds}: no fault may hang the prompt. */
    private static void run(Tui tui, Session s, int seconds) throws Exception {
        CompletableFuture.runAsync(() -> {
                    try {
                        tui.run(s);
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                })
                .get(seconds, TimeUnit.SECONDS);
    }

    @Test
    void aRetriedServerErrorShowsTheRetryAndTheReply() throws Exception {
        try (ChaosServer server = new ChaosServer();
                Session s = open(server, ",\"retries\":1")) {
            server.enqueue(ChaosServer.json(503, "{\"error\":{\"message\":\"overloaded\"}}"))
                    .enqueue(ChaosServer.sse(OK));
            run(new Tui(terminal("hi\n/exit\n"), null), s, 30);
        }
        String sc = screen.toString(StandardCharsets.UTF_8);
        assertTrue(sc.contains("isn't answering properly (HTTP 503); trying again in 1 s (attempt 2 of 2)"), sc);
        assertTrue(sc.contains("Recovered."), sc);
    }

    @Test
    void aFailedTurnShowsTheErrorAndThePromptComesBack() throws Exception {
        Path log;
        try (ChaosServer server = new ChaosServer();
                Session s = open(server, ",\"retries\":0,\"responseTimeout\":\"5s\"")) {
            server.enqueue(new StallAfter(
                            "text/event-stream",
                            "data: {\"id\":\"chatcmpl-stub\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"m-1\","
                                    + "\"choices\":[{\"index\":0,\"delta\":{\"content\":\"thinking\"},\"finish_reason\":null}]}\n\n",
                            120_000))
                    .enqueue(ChaosServer.sse(OK));
            log = s.logPath();
            run(new Tui(terminal("hi\nagain\n/exit\n"), null), s, 40);
        }
        String sc = screen.toString(StandardCharsets.UTF_8);
        assertTrue(
                sc.contains("✗ o at 127.0.0.1:")
                        && sc.contains("stopped sending for longer than responseTimeout (stream stalled)"),
                sc);
        assertTrue(sc.indexOf("Recovered.") > sc.indexOf("✗ o at "), "the next message got its reply: " + sc);
        assertEquals(2, LogCheck.of(LogCheck.valid(log), "turn.completed").size());
    }

    @Test
    void aLogOrStateThatCannotBeWrittenIsShown() throws Exception {
        try (ChaosServer server = new ChaosServer();
                Session s = open(server, "")) {
            server.enqueue(ChaosServer.sse(OK));
            Path state = SessionState.pathFor(
                    tmp.resolve("home"), tmp.resolve("ws"), s.bus().session());
            Files.createDirectories(state.resolve("blocker"));
            s.bus().subscribe(e -> {
                if (e.type().equals("model.request")) {
                    Thread.ofVirtual()
                            .start(
                                    () -> s.bus()
                                            .publish(
                                                    new dev.jharness.events.Origin(e.agent(), e.turn()),
                                                    "session.log_notice",
                                                    Json.object()
                                                            .put(
                                                                    "notice",
                                                                    "cannot write the session log x.jsonl: No space left on device")));
                }
            });
            run(new Tui(terminal("hi\n/exit\n"), null), s, 30);
        }
        String sc = screen.toString(StandardCharsets.UTF_8);
        assertTrue(sc.contains("▸ cannot write the session log x.jsonl: No space left on device"), sc);
        assertTrue(sc.contains("▸ cannot save the session for --resume: "), sc);
    }
}
