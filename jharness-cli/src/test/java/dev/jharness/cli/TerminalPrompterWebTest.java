package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter.Answer;
import dev.jharness.testing.Await;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.jline.reader.LineReaderBuilder;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** Spec 097: the browser answers a held question without the terminal, and only with an answer the question takes. */
@org.junit.jupiter.api.Timeout(20)
class TerminalPrompterWebTest {

    /** Own threads: each question blocks one until answered, more than the common pool has on a small machine. */
    private final ExecutorService threads = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "prompter-web-test");
        t.setDaemon(true);
        return t;
    });

    @AfterEach
    void stop() {
        threads.shutdownNow();
    }

    @Test
    void aHeldQuestionTakesTheBrowsersAnswer() throws Exception {
        ByteArrayOutputStream shown = new ByteArrayOutputStream();
        var terminal = new DumbTerminal(new ByteArrayInputStream(new byte[0]), shown);
        var reader = LineReaderBuilder.builder().terminal(terminal).build();
        PrintWriter out = new PrintWriter(shown, true, StandardCharsets.UTF_8);
        TerminalPrompter p = new TerminalPrompter(reader, new Styler(false), out, out);
        p.enter();
        p.hold = true;
        Operation write = new Operation("writeFile", Operation.Kind.WRITE, "a.txt", Json.object());
        Operation command = new Operation("saveCommand", Operation.Kind.CONFIG, "/c-x", Json.object());
        CompletableFuture<Answer> first = CompletableFuture.supplyAsync(() -> p.ask(write), threads);
        CompletableFuture<Answer> second = CompletableFuture.supplyAsync(() -> p.ask(command), threads);
        Await.until("two waiting questions", () -> p.waiting().size() >= 2);
        List<TerminalPrompter.Waiting> w = p.waiting();
        assertEquals(2, w.size(), w.toString());
        assertTrue(w.stream().noneMatch(TerminalPrompter.Waiting::asking), "held, not asked in the terminal");
        var cmd = w.stream().filter(x -> x.op().equals(command)).findFirst().orElseThrow();
        var wr = w.stream().filter(x -> x.op().equals(write)).findFirst().orElseThrow();
        assertEquals(List.of("y", "n"), cmd.choices());
        assertEquals(List.of("y", "a", "n"), wr.choices());
        assertThrows(
                IllegalArgumentException.class,
                () -> p.answer(cmd.id(), Answer.ALWAYS),
                "a command file has no always");
        assertThrows(IllegalStateException.class, () -> p.answer(999, Answer.ONCE), "no such question");
        p.answer(wr.id(), Answer.ALWAYS);
        assertEquals(Answer.ALWAYS, first.get(5, TimeUnit.SECONDS));
        p.answer(cmd.id(), Answer.DENY);
        assertEquals(Answer.DENY, second.get(5, TimeUnit.SECONDS));
        assertThrows(IllegalStateException.class, () -> p.answer(wr.id(), Answer.ONCE), "answered already");
        assertEquals(List.of(), p.waiting());
        assertTrue(
                shown.toString(StandardCharsets.UTF_8).contains("Answered in the browser: writeFile: always"),
                shown.toString(StandardCharsets.UTF_8));
    }

    /** Regression: a question let go to the terminal but not asked yet (another question holds it) stays listed and answerable. */
    @Test
    void aQuestionLetGoButNotAskedYetTakesTheBrowsersAnswer() throws Exception {
        ByteArrayOutputStream shown = new ByteArrayOutputStream();
        var terminal = new DumbTerminal(new ByteArrayInputStream(new byte[0]), shown);
        var reader = LineReaderBuilder.builder().terminal(terminal).build();
        PrintWriter out = new PrintWriter(shown, true, StandardCharsets.UTF_8);
        TerminalPrompter p = new TerminalPrompter(reader, new Styler(false), out, out);
        p.enter();
        p.hold = true;
        Operation write = new Operation("writeFile", Operation.Kind.WRITE, "b.txt", Json.object());
        CompletableFuture<Answer> asked;
        CompletableFuture<Boolean> letGo;
        long id;
        // askNow takes the prompter's lock, as while another question is asked: holding it keeps the question let go,
        // unasked.
        synchronized (p) {
            asked = CompletableFuture.supplyAsync(() -> p.ask(write), threads);
            Await.until("a waiting question", () -> !p.waiting().isEmpty());
            letGo = CompletableFuture.supplyAsync(p::answerHeld, threads);
            Await.until("the question to go to the terminal", () -> {
                List<TerminalPrompter.Waiting> now = p.waiting();
                return now.size() == 1 && now.getFirst().asking();
            });
            List<TerminalPrompter.Waiting> w = p.waiting();
            assertEquals(1, w.size(), "still listed while it waits to be asked: " + w);
            assertTrue(w.getFirst().asking(), "it goes to the terminal next");
            id = w.getFirst().id();
            p.answer(id, Answer.ONCE);
            assertEquals(List.of(), p.waiting(), "answered");
            assertThrows(IllegalStateException.class, () -> p.answer(id, Answer.DENY), "answered already");
        }
        assertEquals(Answer.ONCE, asked.get(5, TimeUnit.SECONDS), "taken without asking in the terminal");
        assertTrue(letGo.get(5, TimeUnit.SECONDS));
        String text = shown.toString(StandardCharsets.UTF_8);
        assertTrue(text.contains("Answered in the browser: writeFile: yes"), text);
        assertFalse(text.contains("[y] once"), "never asked in the terminal: " + text);
    }

    /**
     * Regression (user report, 2026-12-06): the reviewer's reason printed its dim style as text, {@code \\e[2mReviewer: …},
     * as it went through the escaping writer. The style is the terminal's; the reason itself is still escaped.
     */
    @Test
    void theReviewersReasonIsStyledAndEscaped() throws Exception {
        ByteArrayOutputStream shown = new ByteArrayOutputStream();
        var terminal = new DumbTerminal(new ByteArrayInputStream("n\n".getBytes(StandardCharsets.UTF_8)), shown);
        var reader = LineReaderBuilder.builder().terminal(terminal).build();
        PrintWriter raw = new PrintWriter(shown, true, StandardCharsets.UTF_8);
        PrintWriter out = new PrintWriter(new TerminalSafe.SafeWriter(raw), true);
        TerminalPrompter p = new TerminalPrompter(reader, new Styler(true), out, raw);
        p.enter();
        var detail = Json.object();
        detail.putObject("review")
                .put("reason", "the action reviewer failed (no answer within 10000 ms)\u001b[31m, so you are asked");
        assertEquals(Answer.DENY, p.ask(new Operation("tool", Operation.Kind.BUILD, "maven native", detail)));
        String sc = shown.toString(StandardCharsets.UTF_8);
        assertTrue(sc.contains("\u001b[2mReviewer: the action reviewer failed"), "dim, as a style: " + sc);
        assertFalse(sc.contains("\\e[2m"), "not as text: " + sc);
        assertFalse(sc.contains("\u001b[31m"), "the reason's own escape codes are not passed on: " + sc);
    }
}
