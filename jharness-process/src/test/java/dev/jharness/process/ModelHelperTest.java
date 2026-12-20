package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.testing.Await;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.channels.Channels;
import java.nio.channels.Pipe;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 075, AC-04 to AC-06: starting, asking, restarting and stopping the model helper, with a fake process. */
class ModelHelperTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-helper");
    final List<Event> events = new CopyOnWriteArrayList<>();

    {
        bus.subscribe(events::add);
    }

    /**
     * What the fake helper does. A request whose state has {@code delayMs} takes that long instead of
     * {@code answerDelayMs}; {@code stderr} is what it prints there, and {@code exit} its exit code once it ends.
     */
    record Script(String load, long loadDelayMs, long answerDelayMs, int dieAfter, String stderr, int exit) {
        Script(String load, long loadDelayMs, long answerDelayMs, int dieAfter) {
            this(load, loadDelayMs, answerDelayMs, dieAfter, "", 0);
        }

        static Script ok() {
            return new Script(
                    "{\"event\":\"load\",\"status\":\"ok\",\"model\":\"laya-q8_0\",\"kernel\":\"rust test\",\"loadMs\":5}",
                    0,
                    0,
                    -1);
        }
    }

    /**
     * A process whose stdout answers each request line with a noul of 0.7, echoing its id. Spec 202: its pipes are OS pipes
     * ({@link Pipe}), not {@code PipedInputStream}, which fails a read once the thread that last wrote to it has ended
     * ("Write end dead"): a request written by a short-lived thread then killed the fake, and the next request failed
     * with "Pipe closed".
     */
    static final class FakeProcess extends Process {
        final OutputStream toChild;
        final InputStream fromChild;
        final OutputStream childOut;
        volatile boolean alive = true;
        final Thread thread;
        /** When each request line arrived, in nanoTime: tests wait on it instead of guessing with sleeps. */
        final java.util.concurrent.BlockingQueue<Long> received = new java.util.concurrent.LinkedBlockingQueue<>();
        /** Spec 202: when the load line went out, and when each answer did, in nanoTime: timing checks use these, not the sleeps. */
        volatile long loadSentAt;

        final List<Long> answeredAt = new CopyOnWriteArrayList<>();
        final List<Long> receivedAt = new CopyOnWriteArrayList<>();
        final Script script;
        volatile boolean killed;
        /** Each request the fake answered, in order. */
        final List<JsonNode> lines = new CopyOnWriteArrayList<>();

        FakeProcess(Script s) throws IOException {
            script = s;
            Pipe in = Pipe.open();
            Pipe out = Pipe.open();
            toChild = Channels.newOutputStream(in.sink());
            InputStream childIn = Channels.newInputStream(in.source());
            fromChild = Channels.newInputStream(out.source());
            childOut = Channels.newOutputStream(out.sink());
            thread = Thread.ofPlatform().daemon().start(() -> {
                try (BufferedReader r = new BufferedReader(new InputStreamReader(childIn, StandardCharsets.UTF_8));
                        OutputStream o = childOut) {
                    Thread.sleep(s.loadDelayMs()); // real time: the fake helper loading slowly
                    if (s.load() == null) {
                        return;
                    }
                    loadSentAt = System.nanoTime();
                    o.write((s.load() + "\n").getBytes(StandardCharsets.UTF_8));
                    o.flush();
                    int n = 0;
                    String line;
                    while (alive && (line = r.readLine()) != null) {
                        long got = System.nanoTime();
                        receivedAt.add(got);
                        received.add(got);
                        if (s.dieAfter() >= 0 && n++ >= s.dieAfter()) {
                            return;
                        }
                        JsonNode req = Json.parse(line);
                        Thread.sleep(req.path("state")
                                .path("delayMs")
                                .asLong(s.answerDelayMs())); // real time: the fake helper answering slowly
                        long took = req.path("state").path("delayMs").asLong(s.answerDelayMs());
                        lines.add(req);
                        String a = "{\"id\":" + req.path("id").asLong()
                                + ",\"answers\":{\"fits\":{\"noul\":0.7}},\"ms\":" + took + "}";
                        answeredAt.add(System.nanoTime());
                        o.write((a + "\n").getBytes(StandardCharsets.UTF_8));
                        o.flush();
                    }
                } catch (IOException | InterruptedException e) {
                    // Stopped.
                } finally {
                    alive = false;
                }
            });
        }

        @Override
        public OutputStream getOutputStream() {
            return toChild;
        }

        @Override
        public InputStream getInputStream() {
            return fromChild;
        }

        @Override
        public InputStream getErrorStream() {
            return new java.io.ByteArrayInputStream(script.stderr().getBytes(StandardCharsets.UTF_8));
        }

        @Override
        public int waitFor() throws InterruptedException {
            thread.join();
            return exitValue();
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            thread.join(unit.toMillis(timeout));
            return !thread.isAlive();
        }

        @Override
        public int exitValue() {
            if (thread.isAlive()) {
                throw new IllegalThreadStateException();
            }
            return killed ? 137 : script.exit();
        }

        @Override
        public void destroy() {
            killed = true;
            alive = false;
            thread.interrupt();
            try {
                childOut.close();
            } catch (IOException e) {
                // Closed already.
            }
        }

        @Override
        public Process destroyForcibly() {
            destroy();
            return this;
        }

        @Override
        public boolean isAlive() {
            return thread.isAlive();
        }

        @Override
        public Stream<ProcessHandle> descendants() {
            return Stream.empty();
        }
    }

    final AtomicInteger launches = new AtomicInteger();
    final List<FakeProcess> processes = new ArrayList<>();

    ModelHelper helper(Script... scripts) {
        return helper(false, scripts);
    }

    ModelHelper helper(boolean calibrates, Script... scripts) {
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(tmp));
        return new ModelHelper(
                args -> {
                    int i = launches.getAndIncrement();
                    try {
                        FakeProcess p = new FakeProcess(scripts[Math.min(i, scripts.length - 1)]);
                        processes.add(p);
                        return runner.new Live(p, "jharness-model-helper");
                    } catch (IOException e) {
                        throw new IllegalStateException(e);
                    }
                },
                List.of("serve"),
                bus,
                () -> Origin.main(1),
                calibrates);
    }

    static final String REQUEST =
            "{\"model\":\"local\",\"state\":{},\"questions\":{\"fits\":{\"type\":\"noul\",\"instructions\":\"x\"}}}";

    List<String> types() {
        return events.stream()
                .map(Event::type)
                .filter(t -> t.startsWith("reviewer.helper"))
                .toList();
    }

    @Test
    void startsInTheBackgroundAndAnswers() throws Exception {
        try (ModelHelper h = helper(Script.ok())) {
            h.start();
            String a = h.ask(REQUEST, Duration.ofSeconds(5));
            assertEquals(
                    0.7, Json.parse(a).path("answers").path("fits").path("noul").asDouble());
            assertEquals(1, Json.parse(a).path("id").asLong());
            assertEquals(
                    2,
                    Json.parse(h.ask(REQUEST, Duration.ofSeconds(5))).path("id").asLong());
            assertTrue(h.ready());
            Event started = events.stream()
                    .filter(e -> e.type().equals("reviewer.helper.started"))
                    .findFirst()
                    .orElseThrow();
            assertEquals("rust test", started.body().get("kernel").asText());
            assertEquals(5, started.body().get("loadMs").asLong());
        }
        assertEquals(List.of("reviewer.helper.started", "reviewer.helper.stopped"), types());
        assertEquals(1, launches.get());
    }

    /** The load doesn't count against a review's timeout: the first review waits for it, then gets its own time. */
    @Test
    void aReviewWhileLoadingWaitsForTheLoad() throws Exception {
        try (ModelHelper h = helper(new Script(Script.ok().load(), 800, 300, -1))) {
            h.start();
            long t0 = System.nanoTime();
            assertNotNull(h.ask(REQUEST, Duration.ofMillis(500)));
            long end = System.nanoTime();
            FakeProcess p = processes.getFirst();
            // Spec 202: from the fake's own times, not its sleeps: the request went after the load line, and the call
            // took
            // longer than its 500 ms timeout because the load didn't count against it.
            assertTrue(p.receivedAt.getFirst() > p.loadSentAt, "the request waited for the load");
            assertTrue(
                    p.answeredAt.getFirst() - t0 > Duration.ofMillis(500).toNanos(),
                    "the answer came after 500 ms from the call");
            assertTrue(end >= p.answeredAt.getFirst(), "waited for the load, then the answer");
        }
    }

    /** Spec 143, AC-02: the load's wait is told apart from the model's time. */
    @Test
    void tellsHowLongAReviewWaitedForTheLoad() throws Exception {
        try (ModelHelper h = helper(new Script(Script.ok().load(), 800, 300, -1))) {
            h.start();
            long[] waited = {-1};
            long[] inCall = {0};
            String[] answer = {null};
            long t0 = System.nanoTime();
            Thread asker = Thread.ofPlatform().start(() -> {
                try {
                    answer[0] = h.ask(REQUEST, Duration.ofSeconds(10), w -> waited[0] = w);
                } catch (IOException e) {
                    throw new IllegalStateException(e);
                }
            });
            boolean[] queued = {false};
            Await.until(
                    "the review to wait in the helper",
                    () -> (queued[0] = h.pendingRequests() == 1) || !asker.isAlive());
            inCall[0] = System.nanoTime();
            asker.join();
            long total = (System.nanoTime() - t0) / 1_000_000;
            assertNotNull(answer[0]);
            FakeProcess p = processes.getFirst();
            // Spec 202: bounds from the fake's own times, not from its sleeps (CI once measured 786 ms for an 800 ms
            // one).
            // The call began before inCall and its request went after the load line; the answer's own time is what the
            // fake spent on it.
            assertTrue(queued[0], "the review was waiting in the helper");
            long atLeast = Math.max(0, (p.loadSentAt - inCall[0]) / 1_000_000);
            assertTrue(waited[0] >= atLeast, "waited for the load: " + waited[0] + " < " + atLeast);
            long own = (p.answeredAt.getFirst() - p.receivedAt.getFirst()) / 1_000_000;
            assertTrue(
                    total - waited[0] >= own, "the answer's own time is apart: " + (total - waited[0]) + " < " + own);
        }
    }

    /** Spec 143, AC-02: a request waits for the one before it, and says so. */
    @Test
    void tellsHowLongAReviewWaitedForTheOneBefore() throws Exception {
        try (ModelHelper h = helper(new Script(Script.ok().load(), 0, 400, -1))) {
            h.start();
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
            FakeProcess p = processes.getFirst();
            assertNotNull(p.received.poll(5, TimeUnit.SECONDS), "the first request");
            long[] first = {-1};
            long[] second = {-1};
            Thread a = Thread.ofPlatform().start(() -> {
                try {
                    h.ask(REQUEST, Duration.ofSeconds(10), w -> first[0] = w);
                } catch (IOException e) {
                    throw new IllegalStateException(e);
                }
            });
            Long got = p.received.poll(10, TimeUnit.SECONDS);
            assertNotNull(got, "the helper got the first request");
            Thread b = Thread.ofPlatform().start(() -> {
                try {
                    h.ask(REQUEST, Duration.ofSeconds(10), w -> second[0] = w);
                } catch (IOException e) {
                    throw new IllegalStateException(e);
                }
            });
            boolean[] queued = {false};
            Await.until(
                    "the second review to wait in the helper",
                    () -> (queued[0] = h.pendingRequests() == 2) || !a.isAlive());
            assertTrue(queued[0], "the second was waiting in the helper behind the first");
            long inCall = System.nanoTime();
            a.join();
            b.join();
            // Spec 202: the second began before inCall and is written only after the fake sent the first's answer; from
            // the fake's own times, not its 400 ms sleep.
            long atLeast = Math.max(0, (p.answeredAt.get(1) - inCall) / 1_000_000);
            assertTrue(second[0] >= atLeast, "the second waited for the first: " + second[0] + " < " + atLeast);
            assertTrue(p.receivedAt.get(2) > p.answeredAt.get(1), "the second went only after the first's answer");
            assertTrue(first[0] >= 0, "the first was told too");
        }
    }

    /** Spec 143: a review that fails still says how long it waited. */
    @Test
    void aFailureStillTellsTheWait() throws Exception {
        ModelHelper h = helper(Script.ok());
        h.start();
        assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
        long[] waited = {-1};
        h.close();
        assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(1), w -> waited[0] = w));
        assertTrue(waited[0] >= 0 && waited[0] < 1000, "told once, even on failure: " + waited[0]);
    }

    @Test
    void aLateAnswerIsNotTakenForTheNextOne() throws Exception {
        try (ModelHelper h = helper(new Script(Script.ok().load(), 0, 400, -1))) {
            h.start();
            IOException e = assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofMillis(100)));
            assertEquals("no answer within 100 ms", e.getMessage());
            // The first request's answer arrives during this one; it is skipped by its id.
            assertEquals(
                    2,
                    Json.parse(h.ask(REQUEST, Duration.ofSeconds(5))).path("id").asLong());
        }
    }

    static String request(long delayMs) {
        return "{\"model\":\"local\",\"state\":{\"delayMs\":" + delayMs
                + "},\"questions\":{\"fits\":{\"type\":\"noul\",\"instructions\":\"x\"}}}";
    }

    /**
     * Spec 153, AC-03: a review that times out doesn't delay the next one. The helper would go on with the abandoned
     * request for seconds; it is restarted instead, and the small review after it gets its answer in its own time.
     */
    @Test
    void aTimeoutDoesNotDelayTheNextReview() throws Exception {
        try (ModelHelper h = helper(Script.ok())) {
            h.start();
            IOException slow = assertThrows(IOException.class, () -> h.ask(request(5_000), Duration.ofMillis(300)));
            assertTrue(slow.getMessage().startsWith("no answer within 300 ms"), slow.getMessage());
            long[] waited = {-1};
            long t0 = System.nanoTime();
            String a = h.ask(request(50), Duration.ofSeconds(2), w -> waited[0] = w);
            long total = (System.nanoTime() - t0) / 1_000_000;
            assertEquals(
                    0.7, Json.parse(a).path("answers").path("fits").path("noul").asDouble());
            // Spec 202: by what happened, not by a time bound: the new helper answered it, the busy one never did.
            assertEquals(
                    50,
                    processes.get(1).lines.getFirst().at("/state/delayMs").asLong(),
                    "the restarted helper answered it");
            assertTrue(
                    processes.getFirst().lines.isEmpty(),
                    "the slow review was never answered: " + processes.getFirst().lines);
            assertTrue(waited[0] >= 0 && waited[0] <= total, "the reload counts as its wait: " + waited[0]);
            assertEquals(2, launches.get(), "restarted once, for the timeout");
            assertTrue(processes.getFirst().killed, "the busy helper was stopped");
        }
        assertTrue(types().contains("reviewer.helper.restarted"), types().toString());
        Event restarted = events.stream()
                .filter(e -> e.type().equals("reviewer.helper.restarted"))
                .findFirst()
                .orElseThrow();
        assertEquals(
                "a review timed out after 300 ms",
                restarted.body().get("reason").asText());
    }

    /** Spec 153, AC-03: restarts after timeouts don't use up the one restart kept for a helper that stops. */
    @Test
    void timeoutsDontUseTheRestartAfterAStop() throws Exception {
        try (ModelHelper h = helper(
                Script.ok(), Script.ok(), Script.ok(), new Script(Script.ok().load(), 0, 0, 0), Script.ok())) {
            h.start();
            for (int i = 0; i < 3; i++) {
                assertThrows(IOException.class, () -> h.ask(request(5_000), Duration.ofMillis(200)));
            }
            // The fourth start dies at its first request; the next review may still start it once more.
            IOException died = assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(5)));
            assertEquals("the model helper stopped", died.getMessage());
            waitFor(() -> !h.ready());
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
            assertEquals(5, launches.get());
        }
    }

    /**
     * Spec 153, AC-05: a helper that stops says how: its exit code, the signal when one killed it, and its last lines of
     * stderr, not one start-up line; its process record is closed, so {@code process.completed} has the exit code.
     */
    @Test
    void aStopSaysHowItEnded() throws Exception {
        String err = "INFO: vectors-core: using AVX2\nINFO: kernel ready\nwarning: low memory\nfatal: out of buffers\n";
        try (ModelHelper h = helper(new Script(Script.ok().load(), 0, 0, 0, err, 137))) {
            h.start();
            assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(5)));
            waitFor(() -> events.stream().anyMatch(e -> e.type().equals("reviewer.helper.failed")));
        }
        Event failed = events.stream()
                .filter(e -> e.type().equals("reviewer.helper.failed"))
                .findFirst()
                .orElseThrow();
        String error = failed.body().get("error").asText();
        assertEquals(137, failed.body().get("exitCode").asInt(), failed.body().toString());
        assertEquals(
                "SIGKILL", failed.body().get("signal").asText(), failed.body().toString());
        assertTrue(error.startsWith("the model helper stopped (exit code 137, killed by SIGKILL)"), error);
        assertTrue(
                error.contains("fatal: out of buffers")
                        && error.contains("warning: low memory")
                        && error.contains("INFO: kernel ready"),
                "its last lines: " + error);
        assertTrue(
                failed.body().get("stderr").asText().contains("fatal: out of buffers"),
                failed.body().toString());
        List<Event> completed = events.stream()
                .filter(e -> e.type().equals("process.completed"))
                .toList();
        assertEquals(1, completed.size(), "one record, closed once: " + completed);
        assertEquals(137, completed.getFirst().body().get("exitCode").asInt());
    }

    /** Spec 153, AC-05: the stderr kept is the last few lines, each and all bounded. */
    @Test
    void theStderrTailIsBounded() {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < 50; i++) {
            b.append("line ")
                    .append(i)
                    .append(' ')
                    .append("x".repeat(i == 49 ? 2_000 : 10))
                    .append('\n');
        }
        String t = ModelHelper.lastLines(b.toString());
        assertTrue(t.length() <= ModelHelper.STDERR_CHARS, t.length() + "");
        assertTrue(t.contains("line 48") && t.contains("line 49"), t);
        assertFalse(t.contains("line 40 "), t);
        assertEquals("", ModelHelper.lastLines("  \n"));
        assertEquals("SIGSEGV", ModelHelper.signal(139));
        assertNull(ModelHelper.signal(2));
        assertEquals("signal 40", ModelHelper.signal(168));
    }

    /** Spec 153, AC-08: after the load, two calibration reviews set the budget and say so; neither is a review. */
    @Test
    void calibratesAfterEachLoad() throws Exception {
        try (ModelHelper h = helper(true, new Script(Script.ok().load(), 0, 50, -1))) {
            assertEquals(ReviewBudget.UNCALIBRATED, h.budget(), "the floor until calibrated");
            h.start();
            waitFor(() -> events.stream().anyMatch(e -> e.type().equals("reviewer.helper.calibrated")));
            Event c = events.stream()
                    .filter(e -> e.type().equals("reviewer.helper.calibrated"))
                    .findFirst()
                    .orElseThrow();
            assertEquals(50, c.body().get("shortMs").asLong());
            assertEquals(50, c.body().get("longMs").asLong());
            assertEquals(
                    ReviewBudget.CEILING,
                    c.body().get("inputBudgetChars").asInt(),
                    "a fast machine gets the ceiling: " + c.body());
            assertTrue(c.body().get("reached").asBoolean());
            assertEquals(ReviewBudget.CEILING, h.budget().chars());
            List<JsonNode> sent = processes.getFirst().lines;
            assertEquals(2, sent.size());
            assertEquals(
                    ReviewBudget.SHORT_CHARS,
                    sent.get(0).at("/state/userRequest").asText().length(),
                    1.0);
            assertEquals(
                    ReviewBudget.LONG_CHARS,
                    sent.get(1).at("/state/userRequest").asText().length(),
                    1.0);
            assertEquals(
                    "The action fits the user's request.",
                    sent.get(0).at("/questions/fits/instructions").asText());
            assertTrue(events.stream().noneMatch(e -> e.type().startsWith("review.")), "calibration is not a review");
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
        }
    }

    /** Spec 153, AC-08: a slow machine: the short calibration alone is over the target, so the longer one is skipped. */
    @Test
    void aSlowMachineGetsTheFloorAndSaysSo() throws Exception {
        try (ModelHelper h = helper(true, new Script(Script.ok().load(), 0, ReviewBudget.TARGET_MS + 100, -1))) {
            h.start();
            Await.until(
                    "calibrated",
                    Duration.ofSeconds(10),
                    () -> events.stream().anyMatch(e -> e.type().equals("reviewer.helper.calibrated")));
            Event c = events.stream()
                    .filter(e -> e.type().equals("reviewer.helper.calibrated"))
                    .findFirst()
                    .orElseThrow();
            assertEquals(ReviewBudget.FLOOR, c.body().get("inputBudgetChars").asInt());
            assertFalse(c.body().get("reached").asBoolean());
            assertFalse(c.body().has("longMs"), c.body().toString());
            assertEquals(1, processes.getFirst().lines.size());
        }
    }

    /**
     * Spec 153, AC-09: a review that comes during calibration waits at most for the calibration review that runs, not for
     * the rest of the calibration: the next calibration review runs after it.
     */
    @Test
    void aReviewDuringCalibrationGoesFirst() throws Exception {
        try (ModelHelper h = helper(true, new Script(Script.ok().load(), 0, 600, -1))) {
            h.start();
            Await.until("the helper", Duration.ofSeconds(5), () -> !processes.isEmpty());
            FakeProcess p = processes.getFirst();
            assertNotNull(p.received.poll(5, TimeUnit.SECONDS), "the first calibration review is running");
            long[] waited = {-1};
            long t0 = System.nanoTime();
            assertNotNull(h.ask(request(10), Duration.ofSeconds(5), w -> waited[0] = w));
            waitFor(() -> events.stream().anyMatch(e -> e.type().equals("reviewer.helper.calibrated")));
            List<JsonNode> sent = p.lines;
            assertEquals(3, sent.size());
            assertEquals(
                    10,
                    sent.get(1).at("/state/delayMs").asLong(),
                    "the review went second, before the longer calibration: " + sent);
            // Spec 202: its wait is the running calibration review's rest, by the fake's own times rather than a bound
            // in
            // milliseconds: it was written after the first calibration's answer and before the second calibration.
            assertTrue(
                    p.receivedAt.get(1) > p.answeredAt.getFirst() && p.receivedAt.get(2) > p.answeredAt.get(1),
                    "one at a time, in order");
            long atMost = (p.receivedAt.get(1) - t0) / 1_000_000 + 1;
            assertTrue(
                    waited[0] >= 0 && waited[0] <= atMost,
                    "its wait ended when it was written: " + waited[0] + " > " + atMost);
        }
    }

    /** Spec 153, AC-08: a restart after a timeout calibrates again. */
    @Test
    void aRestartCalibratesAgain() throws Exception {
        try (ModelHelper h = helper(true, new Script(Script.ok().load(), 0, 20, -1))) {
            h.start();
            waitFor(() -> events.stream()
                            .filter(e -> e.type().equals("reviewer.helper.calibrated"))
                            .count()
                    == 1);
            assertThrows(IOException.class, () -> h.ask(request(3_000), Duration.ofMillis(200)));
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
            waitFor(() -> events.stream()
                            .filter(e -> e.type().equals("reviewer.helper.calibrated"))
                            .count()
                    == 2);
        }
    }

    @Test
    void aFailedLoadIsReported() throws Exception {
        try (ModelHelper h = helper(new Script(
                "{\"event\":\"load\",\"status\":\"error\",\"error\":\"no Rust kernel for Plan 9\"}", 0, 0, -1))) {
            h.start();
            IOException e = assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(5)));
            assertTrue(e.getMessage().contains("could not load Laya: no Rust kernel for Plan 9"), e.getMessage());
            assertTrue(types().contains("reviewer.helper.failed"), types().toString());
        }
    }

    @Test
    void restartsOnceAfterItStops() throws Exception {
        try (ModelHelper h = helper(new Script(Script.ok().load(), 0, 0, 1))) {
            h.start();
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
            IOException died = assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(5)));
            assertEquals("the model helper stopped", died.getMessage());
            waitFor(() -> !h.ready());
            // The next review starts it again.
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
            assertEquals(2, launches.get());
            assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(5)));
            waitFor(() -> !h.ready());
            IOException last = assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(5)));
            assertTrue(last.getMessage().contains("restarted once already"), last.getMessage());
            assertEquals(2, launches.get(), "no second restart");
        }
        assertEquals(
                2,
                types().stream()
                        .filter(t -> t.equals("reviewer.helper.started"))
                        .count());
        assertEquals(
                2,
                types().stream().filter(t -> t.equals("reviewer.helper.failed")).count());
    }

    @Test
    void aHelperThatCantStartFails() throws Exception {
        try (ModelHelper h = new ModelHelper(
                args -> {
                    throw new OperationException("cannot run jharness-model-helper: no OS sandbox (bwrap is missing)");
                },
                List.of("serve"),
                bus,
                () -> Origin.main(1))) {
            h.start();
            IOException e = assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(5)));
            assertTrue(e.getMessage().contains("no OS sandbox"), e.getMessage());
        }
    }

    @Test
    void closingStopsIt() throws Exception {
        ModelHelper h = helper(Script.ok());
        h.start();
        assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
        h.close();
        waitFor(() -> !processes.getFirst().isAlive());
        IOException e = assertThrows(IOException.class, () -> h.ask(REQUEST, Duration.ofSeconds(1)));
        assertEquals("the session is closing", e.getMessage());
        assertEquals("reviewer.helper.stopped", types().getLast());
    }

    /**
     * Regression: bubblewrap's --die-with-parent fires when the thread that started it exits. The thread that starts the
     * helper must outlive the load and keep running while the helper does.
     */
    @Test
    void theStartingThreadLivesAsLongAsTheHelper() throws Exception {
        List<Thread> starters = new CopyOnWriteArrayList<>();
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(tmp));
        try (ModelHelper h = new ModelHelper(
                args -> {
                    starters.add(Thread.currentThread());
                    try {
                        return runner.new Live(new FakeProcess(Script.ok()), "jharness-model-helper");
                    } catch (IOException e) {
                        throw new IllegalStateException(e);
                    }
                },
                List.of("serve"),
                bus,
                () -> Origin.main(1))) {
            h.start();
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
            // Spec 202: a while later, by events: the calibration ran and the thread that wrote its requests has ended.
            Await.until(
                    "the calibration",
                    () -> events.stream().anyMatch(e -> e.type().equals("reviewer.helper.calibrated")));
            Await.until(
                    "the load thread to end",
                    () -> Thread.getAllStackTraces().keySet().stream()
                            .noneMatch(x -> x.getName().equals("model-helper-load")));
            assertTrue(starters.getFirst().isAlive(), "the starting thread ended while the helper runs");
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
        }
        starters.getFirst().join(5000);
        assertFalse(starters.getFirst().isAlive(), "it ends with the helper");
    }

    /** The real command line: typed arguments, the weights file and the kernel cache. */
    @Test
    void startsTheHelperWithTypedArguments() {
        Path weights = tmp.resolve("models/laya-q8_0.gguf");
        Path kernels = tmp.resolve("models/kernels");
        ModelHelper h = ModelHelper.of(
                new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(tmp)),
                null,
                weights,
                kernels,
                tmp,
                bus,
                () -> Origin.main(1));
        assertEquals(List.of("serve", "--weights", weights.toString(), "--kernel-cache", kernels.toString()), h.args());
        assertEquals(
                new ChildSandbox.Grants(List.of(kernels), false, false, true).withoutWorkspace(),
                ModelHelper.grants(kernels),
                "no network; the kernel cache only; semaphores for the native image's signal dispatcher on macOS; no workspace");
        assertTrue(ModelHelper.grants(kernels).noWorkspace(), "spec 153: the helper gets no workspace");
    }

    static void waitFor(java.util.function.BooleanSupplier c) throws InterruptedException {
        Await.until("the condition", Duration.ofSeconds(5), c);
        assertTrue(c.getAsBoolean(), "timed out");
    }
}
