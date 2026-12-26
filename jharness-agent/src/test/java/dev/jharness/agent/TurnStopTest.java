package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 171 (D-207): a stopped or failed main turn says where it stood, keeps what it should, and a switch retries. */
@org.junit.jupiter.api.Timeout(30)
class TurnStopTest {

    @TempDir
    Path tmp;

    final List<Event> events = new CopyOnWriteArrayList<>();

    /** A provider that fails like an HTTP one: a request, a retry wait (until cancelled or abandoned), or an error. */
    static final class Failing implements ModelProvider {
        final EventBus bus;
        final TurnCounter turns;
        final String profile;
        /** wait: wait to retry; error: run out of retries; stream: send "Hel" and wait. */
        final String how;

        final CountDownLatch waiting = new CountDownLatch(1);
        private final Object lock = new Object();
        private boolean pausing;
        private boolean ended;
        private boolean switched;
        int requests;

        Failing(EventBus bus, TurnCounter turns, String profile, String how) {
            this.bus = bus;
            this.turns = turns;
            this.profile = profile;
            this.how = how;
        }

        @Override
        public String provider() {
            return "openai-compatible";
        }

        @Override
        public String model() {
            return "m";
        }

        @Override
        public ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException {
            requests++;
            bus.publish(
                    turns.get(),
                    "model.request",
                    Json.object()
                            .put("provider", "openai-compatible")
                            .put("model", "m")
                            .put("profile", profile)
                            .put("attempt", 1));
            if (how.equals("error")) {
                bus.publish(
                        turns.get(),
                        "model.error",
                        Json.object()
                                .put("provider", "openai-compatible")
                                .put("message", "gave up")
                                .put("profile", profile)
                                .put("server", "localhost:1234")
                                .put("reason", "HTTP 502")
                                .put("attempts", 3));
                throw new ModelException("openai-compatible returned HTTP 502: bad (gave up after 3 attempts)");
            }
            if (how.equals("stream")) {
                onDelta.accept("Hel");
                bus.publish(turns.get(), "model.delta", Json.object().put("text", "Hel"));
            } else {
                bus.publish(
                        turns.get(),
                        "model.retry",
                        Json.object()
                                .put("provider", "openai-compatible")
                                .put("model", "m")
                                .put("profile", profile)
                                .put("server", "localhost:1234")
                                .put("attempt", 2)
                                .put("attempts", 3)
                                .put("waitMs", 60_000)
                                .put("reason", "HTTP 502"));
            }
            synchronized (lock) {
                pausing = true;
                waiting.countDown();
                while (!ended) {
                    try {
                        lock.wait();
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        ended = true;
                    }
                }
                pausing = false;
            }
            throw new ModelException(switched ? "stopped waiting to retry: switched to another model" : "interrupted");
        }

        @Override
        public boolean retrying() {
            synchronized (lock) {
                return pausing && how.equals("wait");
            }
        }

        @Override
        public boolean abandonRetry() {
            synchronized (lock) {
                if (!pausing || !how.equals("wait")) {
                    return false;
                }
                switched = true;
                ended = true;
                lock.notifyAll();
                return true;
            }
        }

        @Override
        public void cancel() {
            synchronized (lock) {
                ended = true;
                lock.notifyAll();
            }
        }
    }

    private Session open(Session.ProviderFactory f) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Session s = Session.open(
                tmp.resolve("home"), ws, Settings.parse("{}", "t"), Session.Access.gate(PermissionGate.allowAll()), f);
        s.bus().subscribe(events::add);
        return s;
    }

    private JsonNode completed() {
        return events.stream()
                .filter(e -> e.type().equals("turn.completed") && e.agent().equals("main"))
                .reduce((a, b) -> b)
                .orElseThrow()
                .body();
    }

    /** Runs a turn on another thread; {@code during} runs once the provider waits, then the turn's result. */
    private static TurnResult turnWith(Session s, String text, CountDownLatch waits, Runnable during) throws Exception {
        TurnResult[] r = new TurnResult[1];
        Thread t = Thread.ofPlatform().start(() -> r[0] = s.turn(text, d -> {}));
        assertTrue(waits.await(10, TimeUnit.SECONDS), "the provider didn't wait");
        during.run();
        t.join(10_000);
        return r[0];
    }

    @Test
    void retriesRanOutSaysWhatFailedAndTakesTheMessageBack() throws Exception {
        Failing[] f = new Failing[1];
        try (Session s = open((bus, turns) -> f[0] = new Failing(bus, turns, "qwen", "error"))) {
            TurnResult r = s.turn("What is the status?", d -> {});
            assertEquals("error", r.stopReason());
            assertEquals(
                    "qwen at localhost:1234 isn't answering properly (HTTP 502), after 3 attempts. Check the server, or switch with /model NAME.",
                    r.notice());
            assertEquals(TurnStop.KEPT, r.after());
            assertTrue(r.unsent());
            assertTrue(
                    s.loop().conversation().isEmpty(),
                    "the message left the conversation: " + s.loop().conversation());
            assertTrue(s.loop().turns().isEmpty(), "nothing to undo");
            JsonNode done = completed();
            assertTrue(done.get("unsent").asBoolean());
            assertTrue(done.get("notice").asText().endsWith(TurnStop.KEPT), done.toString());
            assertEquals("model", done.get("stoppedAt").asText());
        }
    }

    @Test
    void escWhileWaitingToRetry() throws Exception {
        Failing[] f = new Failing[1];
        try (Session s = open((bus, turns) -> f[0] = new Failing(bus, turns, "qwen", "wait"))) {
            TurnResult r = turnWith(s, "hi", waitsOf(f), () -> s.loop().interrupt());
            assertEquals("interrupted", r.stopReason());
            assertEquals("Stopped while waiting to retry qwen (attempt 2 of 3).", r.notice());
            assertTrue(r.unsent());
            assertTrue(s.loop().conversation().isEmpty());
        }
    }

    private static CountDownLatch waitsOf(Failing[] f) {
        // The provider is made when the session opens, before the turn.
        return f[0].waiting;
    }

    @Test
    void escWhileStreamingKeepsThePartialReply() throws Exception {
        Failing[] f = new Failing[1];
        try (Session s = open((bus, turns) -> f[0] = new Failing(bus, turns, "qwen", "stream"))) {
            TurnResult r = turnWith(s, "hi", waitsOf(f), () -> s.loop().interrupt());
            assertEquals("Stopped while qwen was answering; the partial reply is kept.", r.notice());
            assertFalse(r.unsent());
            assertEquals("", r.after());
            var c = s.loop().conversation();
            assertEquals(2, c.size(), c.toString());
            assertEquals("Hel", c.get(1).content());
        }
    }

    @Test
    void aSwitchDuringARetryWaitSendsTheRequestToTheNewModel() throws Exception {
        Failing[] f = new Failing[1];
        try (Session s = open((bus, turns) -> f[0] = new Failing(bus, turns, "qwen", "wait"))) {
            ReplayProvider next = ReplayProvider.ofReplies(
                    List.of("From the other model."), s.bus(), () -> dev.jharness.events.Origin.main(1));
            boolean[] now = new boolean[1];
            TurnResult r = turnWith(s, "hi", waitsOf(f), () -> now[0] = s.loop().useProviderNow(next));
            assertTrue(now[0]);
            assertEquals("done", r.stopReason());
            assertEquals("From the other model.", r.reply());
            assertEquals(1, f[0].requests);
            assertEquals(
                    2,
                    s.loop().conversation().size(),
                    "one question, one answer: " + s.loop().conversation());
            assertFalse(s.loop().useProviderNow(next), "nothing waits now");
        }
    }

    @Test
    void escDuringAStepKeepsItsFileChangesAndSaysUndo() throws Exception {
        String code =
                "```js\napi.writeFile('a.txt', 'x');\nconst t = Date.now(); while (Date.now() - t < 20000) {}\n```";
        CountDownLatch wrote = new CountDownLatch(1);
        try (Session s = open((bus, turns) -> ReplayProvider.ofReplies(List.of(code, "unused"), bus, turns))) {
            s.bus().subscribe(e -> {
                if (e.type().equals("file.changed")) {
                    wrote.countDown();
                }
            });
            TurnResult r = turnWith(s, "write it", wrote, () -> s.loop().interrupt());
            assertEquals("Stopped step 1 while its code ran.", r.notice());
            assertEquals("The file change from this turn is kept; /undo reverts it.", r.after());
            assertEquals(1, completed().get("filesChanged").asInt());
            assertFalse(r.unsent());
        }
    }

    /**
     * Spec 186 (release test round 3 F-05): Esc while the terminal asks a question says so, not "while its code ran": the
     * question is denied by the stop, and that doesn't move where the turn stood.
     */
    @Test
    void escAtAQuestionSaysAQuestionWaited() throws Exception {
        CountDownLatch asked = new CountDownLatch(1);
        dev.jharness.security.Prompter p = op -> {
            asked.countDown();
            try {
                Thread.sleep(20_000); // real time: the question waits until Esc interrupts it
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return dev.jharness.security.Prompter.Answer.DENY;
        };
        Path ws = Files.createDirectories(tmp.resolve("ws-q"));
        String code = "```js\napi.writeFile('g.txt', 'new\\n');\n```";
        try (Session s = Session.open(
                tmp.resolve("home-q"),
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(p),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(code, "unused"), bus, turns))) {
            s.bus().subscribe(events::add);
            TurnResult r = turnWith(s, "write it", asked, () -> s.loop().interrupt());
            assertEquals(
                    "Stopped while a question waited for you (Allow writeFile: write g.txt (4 bytes)); it was denied.",
                    r.notice());
            assertEquals("No files changed.", r.after());
            assertFalse(Files.exists(ws.resolve("g.txt")));
        }
    }

    @Test
    void wordsForEachState() {
        assertEquals("No files changed.", TurnStop.filesLine(0, 2));
        assertEquals("", TurnStop.filesLine(0, 0));
        assertEquals("The 3 file changes from this turn are kept; /undo reverts them.", TurnStop.filesLine(3, 1));
        EventBus bus = new EventBus("s");
        TurnStop t = new TurnStop("main", new GitSteps("main"));
        bus.subscribe(t::onEvent);
        var main = dev.jharness.events.Origin.main(1);
        bus.publish(main, "turn.started", Json.object().put("prompt", "x"));
        assertEquals("Stopped before the model was asked.", t.where(false));
        bus.publish(
                main,
                "model.request",
                Json.object()
                        .put("provider", "p")
                        .put("model", "m")
                        .put("profile", "sonnet")
                        .put("attempt", 1));
        assertEquals("Stopped while waiting for sonnet to answer.", t.where(false));
        bus.publish(main, "loop.code", Json.object().put("step", 2).put("lines", 3));
        bus.publish(
                main,
                "process.started",
                Json.object()
                        .put("executable", "/usr/bin/mvn")
                        .<com.fasterxml.jackson.databind.node.ObjectNode>set("args", Json.array())
                        .put("background", false));
        assertEquals("Stopped step 2 while mvn ran; mvn was stopped.", t.where(false));
        bus.publish(
                main,
                "process.completed",
                Json.object()
                        .put("executable", "/usr/bin/mvn")
                        .put("exitCode", 0)
                        .put("durationMs", 1)
                        .put("output", ""));
        bus.publish(
                main,
                "question.waiting",
                Json.object().put("api", "writeFile").put("summary", "write a.txt (4 bytes)"));
        assertEquals(
                "Stopped while a question waited for you (Allow writeFile: write a.txt (4 bytes)); it was denied.",
                t.where(false));
        bus.publish(
                main,
                "question.wait_ended",
                Json.object().put("api", "writeFile").put("outcome", "answered"));
        assertEquals("Stopped step 2 while its code ran.", t.where(false));
        // Spec 186: a question asked on the terminal at once, and one let go to the terminal from waiting.
        bus.publish(
                main,
                "permission.asked",
                Json.object().put("api", "writeFile").put("kind", "write").put("summary", "write g.txt (4 bytes)"));
        assertEquals(
                "Stopped while a question waited for you (Allow writeFile: write g.txt (4 bytes)); it was denied.",
                t.where(false));
        bus.publish(
                main,
                "permission.decided",
                Json.object().put("api", "writeFile").put("kind", "write").put("allowed", true));
        assertEquals("Stopped step 2 while its code ran.", t.where(false));
        bus.publish(
                main,
                "question.waiting",
                Json.object().put("api", "writeFile").put("summary", "write b.txt (1 bytes)"));
        bus.publish(
                main,
                "question.wait_ended",
                Json.object().put("api", "writeFile").put("outcome", "asked"));
        assertTrue(
                t.where(false).startsWith("Stopped while a question waited for you (Allow writeFile: write b.txt"),
                t.where(false));
        // Spec 186: once the stop came, what it ends doesn't move where the turn stood.
        t.stopping();
        bus.publish(
                main,
                "permission.decided",
                Json.object().put("api", "writeFile").put("kind", "write").put("allowed", false));
        bus.publish(main, "loop.result", Json.object().put("step", 2).put("status", "cancelled"));
        assertTrue(t.where(false).startsWith("Stopped while a question waited for you"), t.where(false));
        bus.publish(main, "turn.started", Json.object().put("prompt", "y"));
        bus.publish(main, "loop.code", Json.object().put("step", 2).put("lines", 3));
        bus.publish(
                new dev.jharness.events.Origin("sub-1", 1),
                "subagent.started",
                Json.object()
                        .put("task", "t")
                        .put("customAgent", "default")
                        .put("maxSteps", 5)
                        .put("background", false));
        assertEquals("Stopped while sub-1 worked; it was stopped too.", t.where(false));
    }
}
