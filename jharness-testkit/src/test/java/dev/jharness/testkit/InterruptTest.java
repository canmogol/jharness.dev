package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Esc during a turn (spec 007, AC-06). */
class InterruptTest {

    @TempDir
    Path tmp;

    /** Starts a turn and presses Esc once the turn has published {@code type}: the block running, or the stream started. */
    private static TurnResult interruptAfter(Session s, String prompt, String type) throws Exception {
        java.util.Set<String> seen = java.util.concurrent.ConcurrentHashMap.newKeySet();
        s.bus().subscribe(e -> seen.add(e.type()));
        CompletableFuture<TurnResult> f =
                CompletableFuture.supplyAsync(() -> s.loop().turn(prompt, d -> {}));
        Await.until(type, () -> seen.contains(type));
        long t0 = System.nanoTime();
        s.loop().interrupt();
        TurnResult r = f.get(5, TimeUnit.SECONDS);
        assertTrue((System.nanoTime() - t0) / 1e9 < 1.0, "the turn took more than a second to stop");
        return r;
    }

    @Test
    void stopsARunningBlockAndTheSessionGoesOn() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) ->
                        ReplayProvider.ofReplies(List.of("```js\nwhile (true) {}\n```", "still here"), bus, turns))) {
            TurnResult r = interruptAfter(s, "spin", "loop.code");
            assertEquals("interrupted", r.stopReason());
            assertTrue(s.loop().conversation().getLast().content().contains("stopped this code with Esc"));
            TurnResult next = s.loop().turn("again", d -> {});
            assertEquals("done", next.stopReason());
            assertEquals("still here", next.reply());
        }
    }

    @Test
    void stopsAHangingModelStream() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (StubModelServer stub = new StubModelServer()) {
            stub.enqueue(StubModelServer.Reply.hanging(Streams.chunk("thinking", null), 30_000));
            Settings settings = Settings.parse(
                    "{\"model\":\"o\",\"models\":{\"o\":{\"provider\":\"openai-compatible\",\"baseUrl\":\""
                            + stub.baseUrl() + "/v1\",\"model\":\"m\"}}}",
                    "t");
            try (Session s = Session.open(
                    tmp.resolve("home"), ws, settings, null, Session.Access.gate(PermissionGate.allowAll()))) {
                TurnResult r = interruptAfter(s, "hi", "model.delta");
                assertEquals("interrupted", r.stopReason(), String.valueOf(r));
            }
        }
    }
}
