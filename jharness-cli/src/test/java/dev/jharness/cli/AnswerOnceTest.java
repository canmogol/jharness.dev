package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter.Answer;
import dev.jharness.testing.Await;
import java.io.ByteArrayOutputStream;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.jline.reader.LineReaderBuilder;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * Spec 120 (D-154): every answer claims its question once, from the terminal or the browser; the first wins, and a later
 * one is told who answered and how.
 */
@org.junit.jupiter.api.Timeout(20)
class AnswerOnceTest {

    private final ByteArrayOutputStream shown = new ByteArrayOutputStream();
    private PipedOutputStream keys;
    /**
     * The test's own threads, not the common pool: a question blocks its thread until answered, and a test here needs up
     * to nine at once. The common pool has one fewer thread than the machine has cores (two on a 3-core CI runner), so
     * there the answering task never ran, and the questions it left blocked starved every later test in the fork.
     */
    private final ExecutorService threads = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "answer-once-test");
        t.setDaemon(true);
        return t;
    });

    @AfterEach
    void stop() throws Exception {
        threads.shutdownNow();
        if (keys != null) {
            keys.close();
        }
    }

    private TerminalPrompter prompter() throws Exception {
        keys = new PipedOutputStream();
        var terminal = new DumbTerminal(new PipedInputStream(keys, 4096), shown);
        var reader = LineReaderBuilder.builder().terminal(terminal).build();
        PrintWriter out = new PrintWriter(shown, true, StandardCharsets.UTF_8);
        TerminalPrompter p = new TerminalPrompter(reader, new Styler(false), out, out);
        p.enter();
        return p;
    }

    private void type(String line) throws Exception {
        keys.write(line.getBytes(StandardCharsets.UTF_8));
        keys.flush();
    }

    private static Operation write(String path) {
        return new Operation("writeFile", Operation.Kind.WRITE, path, Json.object());
    }

    private static long askedInTerminal(TerminalPrompter p) {
        Await.until(
                "a question asked in the terminal",
                () -> p.waiting().stream().anyMatch(TerminalPrompter.Waiting::asking));
        return p.waiting().getFirst().id();
    }

    private String screen() {
        return shown.toString(StandardCharsets.UTF_8);
    }

    /**
     * Regression (the race): the browser answers the question the terminal asks, and is told so, but the terminal's line
     * arrives before its read is ended. The browser's answer must stand: the terminal's line is no answer any more.
     */
    @Test
    void theTerminalsLineAfterTheBrowsersAnswerChangesNothing() throws Exception {
        TerminalPrompter p = prompter();
        // The read isn't ended by the browser's answer, as when the user's Enter was already on its way.
        p.wake = t -> {};
        CompletableFuture<Answer> asked = CompletableFuture.supplyAsync(() -> p.ask(write("a.txt")), threads);
        long id = askedInTerminal(p);
        p.answer(id, Answer.DENY);
        type("y\n");
        assertEquals(Answer.DENY, asked.get(5, TimeUnit.SECONDS), "the browser answered first: " + screen());
        assertTrue(screen().contains("Answered in the browser: writeFile: no"), screen());
    }

    /** The terminal answered first: a later browser answer is refused, and says who answered and how. */
    @Test
    void aBrowsersAnswerAfterTheTerminalsIsToldWhoAnswered() throws Exception {
        TerminalPrompter p = prompter();
        CompletableFuture<String> by = new CompletableFuture<>();
        CompletableFuture<Answer> asked = CompletableFuture.supplyAsync(
                () -> {
                    Answer a = p.ask(write("b.txt"));
                    by.complete(dev.jharness.security.AnsweredBy.take());
                    return a;
                },
                threads);
        long id = askedInTerminal(p);
        type("y\n");
        assertEquals(Answer.ONCE, asked.get(5, TimeUnit.SECONDS));
        var e = assertThrows(IllegalStateException.class, () -> p.answer(id, Answer.DENY));
        assertEquals("Already answered in the terminal: yes.", e.getMessage());
        assertEquals("terminal", by.get(5, TimeUnit.SECONDS), "for permission.decided");
    }

    /** Two browsers answer one held question at once: exactly one wins; the other is told the winner's answer. */
    @Test
    void twoBrowsersAnswerOnce() throws Exception {
        TerminalPrompter p = prompter();
        p.hold = true;
        CompletableFuture<String> by = new CompletableFuture<>();
        CompletableFuture<Answer> asked = CompletableFuture.supplyAsync(
                () -> {
                    Answer a = p.ask(write("c.txt"));
                    by.complete(dev.jharness.security.AnsweredBy.take());
                    return a;
                },
                threads);
        Await.until("a held question", () -> !p.waiting().isEmpty());
        long id = p.waiting().getFirst().id();
        int n = 8;
        CountDownLatch go = new CountDownLatch(1);
        AtomicInteger won = new AtomicInteger();
        List<CompletableFuture<String>> tries = new java.util.ArrayList<>();
        for (int i = 0; i < n; i++) {
            Answer a = i % 2 == 0 ? Answer.ONCE : Answer.DENY;
            tries.add(CompletableFuture.supplyAsync(
                    () -> {
                        try {
                            go.await();
                            p.answer(id, a);
                            won.incrementAndGet();
                            return null;
                        } catch (IllegalStateException e) {
                            return e.getMessage();
                        } catch (InterruptedException e) {
                            throw new IllegalStateException(e);
                        }
                    },
                    threads));
        }
        go.countDown();
        Answer got = asked.get(5, TimeUnit.SECONDS);
        assertEquals("browser", by.get(5, TimeUnit.SECONDS), "for permission.decided");
        String said = "Already answered in the browser: " + (got == Answer.ONCE ? "yes" : "no") + ".";
        for (var t : tries) {
            String m = t.get(5, TimeUnit.SECONDS);
            assertTrue(m == null || m.equals(said), m);
        }
        // Counted after every try ends: the winner counts itself only after the asker has woken.
        assertEquals(1, won.get(), "exactly one browser wins");
        assertEquals(List.of(), p.waiting());
    }

    /**
     * The main chat never waits for a claim: while the terminal asks one question (and holds the prompter), the browser
     * answers it, and answers a held question, at once.
     */
    @Test
    void aClaimNeverWaitsForTheTerminal() throws Exception {
        TerminalPrompter p = prompter();
        CompletableFuture<Answer> asked = CompletableFuture.supplyAsync(() -> p.ask(write("d.txt")), threads);
        long id = askedInTerminal(p);
        p.hold = true;
        CompletableFuture<Answer> held = CompletableFuture.supplyAsync(() -> p.ask(write("e.txt")), threads);
        Await.until("a held question too", () -> p.waiting().size() == 2);
        long heldId = p.waiting().stream()
                .filter(w -> !w.asking())
                .findFirst()
                .orElseThrow()
                .id();
        CompletableFuture.runAsync(() -> p.answer(heldId, Answer.ONCE), threads).get(2, TimeUnit.SECONDS);
        assertEquals(Answer.ONCE, held.get(5, TimeUnit.SECONDS));
        CompletableFuture.runAsync(() -> p.answer(id, Answer.ONCE), threads).get(2, TimeUnit.SECONDS);
        assertEquals(Answer.ONCE, asked.get(5, TimeUnit.SECONDS));
    }
}
