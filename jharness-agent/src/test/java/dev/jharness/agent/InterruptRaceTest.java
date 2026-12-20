package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 181: Esc stops the turn it was meant for, never the next one. Found by the session flow's seeded runs (seed
 * 5857210218774724105): Esc on a turn with a message queued behind it ended that turn, the queued message's turn started
 * on the same thread, and the Esc's late thread interrupt failed it with an error.
 */
@org.junit.jupiter.api.Timeout(30)
class InterruptRaceTest {

    @TempDir
    Path tmp;

    /**
     * A model whose calls wait for the test. Its {@code cancel()}, which {@link AgentLoop#interrupt} calls before it
     * interrupts the turn's thread, ends the waiting call and then holds the interrupt back until the next call came,
     * so the interrupt arrives while the next turn runs, as on a busy machine.
     */
    static final class Held implements ModelProvider {
        final LinkedBlockingQueue<CompletableFuture<String>> calls = new LinkedBlockingQueue<>();
        final CountDownLatch second = new CountDownLatch(2);
        volatile CompletableFuture<String> current;
        volatile boolean holdCancel;

        @Override
        public String provider() {
            return "held";
        }

        @Override
        public String model() {
            return "held";
        }

        @Override
        public ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException {
            CompletableFuture<String> f = new CompletableFuture<>();
            current = f;
            calls.add(f);
            second.countDown();
            try {
                return new ChatReply(f.get(), "", "stop", 0, 0);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ModelException("interrupted");
            } catch (ExecutionException e) {
                throw new ModelException("cancelled");
            }
        }

        @Override
        public void cancel() {
            CompletableFuture<String> f = current;
            if (f != null) {
                f.completeExceptionally(new ModelException("cancelled"));
            }
            if (holdCancel) {
                try {
                    // The next turn's call has come once two calls were made.
                    assertTrue(second.await(10, TimeUnit.SECONDS), "the next turn called the model");
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        }
    }

    @Test
    void escNeverReachesTheNextTurn() throws Exception {
        Held model = new Held();
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> model)) {
            CompletableFuture<TurnResult[]> both = CompletableFuture.supplyAsync(
                    () -> {
                        TurnResult first = s.turn("first", d -> {});
                        // As the TUI's worker runs the queued message next, on the same thread.
                        TurnResult next = s.turn("queued", d -> {});
                        return new TurnResult[] {first, next};
                    },
                    r -> Thread.ofPlatform().name("worker").start(r));
            CompletableFuture<String> firstCall = model.calls.poll(10, TimeUnit.SECONDS);
            assertNotNull(firstCall, "the first turn called the model");
            model.holdCancel = true;
            // Esc, on its own thread as the TUI's key does it.
            Thread esc = Thread.ofPlatform().name("esc").start(s.loop()::interrupt);
            CompletableFuture<String> nextCall = model.calls.poll(10, TimeUnit.SECONDS);
            assertNotNull(nextCall, "the queued turn called the model");
            esc.join(10_000);
            assertFalse(esc.isAlive(), "Esc returned");
            nextCall.complete("Done.");
            TurnResult[] r = both.get(10, TimeUnit.SECONDS);
            assertEquals("interrupted", r[0].stopReason(), "Esc stopped the first turn");
            assertEquals("done", r[1].stopReason(), "the queued turn ran to its end: " + r[1].error());
            assertEquals("Done.", r[1].reply());
        }
    }

    /**
     * Spec 181 review R-2: an Esc for turn 1 that arrives once the queued turn 2 runs neither cancels turn 2's model call
     * nor marks turn 2 interrupted. The Esc's turn is taken while turn 1 runs and sent only after turn 2 called the model.
     */
    @Test
    void aLateEscNeitherCancelsNorMarksTheNextTurn() throws Exception {
        Held model = new Held();
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.defaults(),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> model)) {
            CompletableFuture<TurnResult[]> both = CompletableFuture.supplyAsync(
                    () -> {
                        TurnResult first = s.turn("first", d -> {});
                        TurnResult next = s.turn("queued", d -> {});
                        return new TurnResult[] {first, next};
                    },
                    r -> Thread.ofPlatform().name("worker").start(r));
            CompletableFuture<String> firstCall = model.calls.poll(10, TimeUnit.SECONDS);
            assertNotNull(firstCall, "the first turn called the model");
            long firstTurn = s.loop().turnGen();
            firstCall.complete("First.");
            CompletableFuture<String> nextCall = model.calls.poll(10, TimeUnit.SECONDS);
            assertNotNull(nextCall, "the queued turn called the model");
            // Turn 1's Esc, late: turn 2 waits for the model now.
            s.loop().interrupt(firstTurn);
            assertFalse(nextCall.isDone(), "the late Esc cancelled the next turn's model call");
            nextCall.complete("Done.");
            TurnResult[] r = both.get(10, TimeUnit.SECONDS);
            assertEquals("done", r[0].stopReason());
            assertEquals("done", r[1].stopReason(), "the late Esc marked the next turn: " + r[1].error());
            assertEquals("Done.", r[1].reply());
        }
    }
}
