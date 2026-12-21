package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 163: background subagents that crash or hang while others run. The main agent's turns never wait for them (the
 * main chat never blocks), a crash is reported as the subagent's error, a hang is stopped by the session's end, and the
 * session log pairs every turn's start with its end.
 */
class SubagentChaosTest {

    @TempDir
    Path tmp;

    ReplayProvider main;

    /** A model whose code throws, as a provider bug would. */
    static final class Crashing implements ModelProvider {
        @Override
        public String provider() {
            return "crash";
        }

        @Override
        public String model() {
            return "crash";
        }

        @Override
        public ChatReply stream(ChatRequest request, Consumer<String> onDelta) {
            throw new IllegalStateException("provider bug: index 3 out of bounds");
        }
    }

    /** A model that never answers until cancelled. */
    static final class Hanging implements ModelProvider {
        final CountDownLatch entered = new CountDownLatch(1);
        final CountDownLatch cancelled = new CountDownLatch(1);

        @Override
        public String provider() {
            return "hang";
        }

        @Override
        public String model() {
            return "hang";
        }

        @Override
        public ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException {
            entered.countDown();
            try {
                cancelled.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            throw new ModelException("interrupted");
        }

        @Override
        public void cancel() {
            cancelled.countDown();
        }
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    @Test
    void aCrashedAndAHungSubagentNeverHoldTheMainAgent() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Hanging hang = new Hanging();
        Map<String, ModelProvider> subs = new HashMap<>();
        Path log;
        Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, turns) -> main = ReplayProvider.ofReplies(
                        List.of(
                                js(
                                        "['crash', 'hang', 'fine'].map(t => JSON.parse(api.spawnAgent({task: t, background: true})).agent).join(' ')"),
                                "Started three.",
                                "Still here."),
                        bus,
                        turns));
        try {
            s.runner().testProviders = t -> {
                synchronized (subs) {
                    return subs.computeIfAbsent(t.agent(), n -> switch (n) {
                        case "sub-1" -> new Crashing();
                        case "sub-2" -> hang;
                        default -> ReplayProvider.ofReplies(List.of("fine here"), s.bus(), t);
                    });
                }
            };
            TurnResult first = CompletableFuture.supplyAsync(() -> s.loop().turn("go", d -> {}))
                    .get(20, TimeUnit.SECONDS);
            assertEquals("Started three.", first.reply());
            assertTrue(hang.entered.await(10, TimeUnit.SECONDS), "sub-2 is waiting on its model");
            Await.until("sub-1 and sub-3 to end", () -> s.runningSubagents().equals(List.of("sub-2")));
            // The main agent takes a turn while sub-2 hangs.
            TurnResult second = CompletableFuture.supplyAsync(() -> s.loop().turn("are you there", d -> {}))
                    .get(20, TimeUnit.SECONDS);
            assertEquals("Still here.", second.reply());
            // The finished ones reach the main agent with its next turn, without waiting for sub-2.
            String told = main.requests().get(2).messages().getLast().content();
            assertTrue(told.startsWith("[Background subagents that finished since your last turn]"), told);
            assertTrue(
                    told.contains(
                            "sub-1 (error after 0 steps): [error: IllegalStateException: provider bug: index 3 out of bounds]"),
                    told);
            assertTrue(told.contains("sub-3") && told.contains("fine here"), told);
            assertFalse(told.contains("sub-2"), "sub-2 is still running: " + told);
            assertEquals(List.of("sub-2"), s.runningSubagents());
            log = s.logPath();
        } finally {
            long t0 = System.nanoTime();
            s.close();
            assertTrue(
                    System.nanoTime() - t0 < Duration.ofSeconds(15).toNanos(), "closing waited on the hung subagent");
        }
        assertEquals(0, hang.cancelled.getCount(), "the session's end cancelled the hung model call");
        List<JsonNode> events = SessionLog.read(log);
        // A subagent's turns follow the main agent's turn number, so a background one may end in a later turn: pair per
        // agent.
        Map<String, Integer> open = new HashMap<>();
        for (JsonNode e : events) {
            switch (e.get("type").asText()) {
                case "turn.started" -> open.merge(e.get("agent").asText(), 1, Integer::sum);
                case "turn.completed" -> open.merge(e.get("agent").asText(), -1, Integer::sum);
                default -> {
                    // no pair needed
                }
            }
        }
        open.forEach((k, n) -> assertEquals(0, n, k + " started a turn it never completed: " + open));
        List<JsonNode> done = events.stream()
                .filter(e -> e.get("type").asText().equals("subagent.completed"))
                .toList();
        JsonNode crashed = done.stream()
                .filter(e -> e.get("agent").asText().equals("sub-1"))
                .findFirst()
                .orElseThrow();
        assertEquals("error", crashed.get("stopReason").asText());
        assertTrue(crashed.get("error").asText().contains("IllegalStateException: provider bug"), crashed.toString());
        assertTrue(
                done.stream().anyMatch(e -> e.get("agent").asText().equals("sub-2")),
                "the hung one ended with the session");
    }
}
