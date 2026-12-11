package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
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

import com.fasterxml.jackson.databind.JsonNode;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;

import dev.jharness.testing.Await;

/** Spec 075, AC-04 to AC-06: starting, asking, restarting and stopping the model helper, with a fake process. */
class ModelHelperTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-helper");
    final List<Event> events = new CopyOnWriteArrayList<>();

    {
        bus.subscribe(events::add);
    }

    /** What the fake helper does. */
    record Script(String load, long loadDelayMs, long answerDelayMs, int dieAfter) {
        static Script ok() {
            return new Script("{\"event\":\"load\",\"status\":\"ok\",\"model\":\"laya-q8_0\",\"kernel\":\"rust test\",\"loadMs\":5}", 0, 0, -1);
        }
    }

    /** A process whose stdout answers each request line with a noul of 0.7, echoing its id. */
    static final class FakeProcess extends Process {
        final PipedOutputStream toChild = new PipedOutputStream();
        final PipedInputStream fromChild = new PipedInputStream(1 << 16);
        final PipedOutputStream childOut = new PipedOutputStream();
        volatile boolean alive = true;
        final Thread thread;
        /** When each request line arrived, in nanoTime: tests wait on it instead of guessing with sleeps. */
        final java.util.concurrent.BlockingQueue<Long> received = new java.util.concurrent.LinkedBlockingQueue<>();

        FakeProcess(Script s) throws IOException {
            PipedInputStream childIn = new PipedInputStream(toChild, 1 << 16);
            fromChild.connect(childOut);
            thread = Thread.ofPlatform().daemon().start(() -> {
                try (BufferedReader r = new BufferedReader(new InputStreamReader(childIn, StandardCharsets.UTF_8)); OutputStream o = childOut) {
                    Thread.sleep(s.loadDelayMs()); // real time: the fake helper loading slowly
                    if (s.load() == null) {
                        return;
                    }
                    o.write((s.load() + "\n").getBytes(StandardCharsets.UTF_8));
                    o.flush();
                    int n = 0;
                    String line;
                    while (alive && (line = r.readLine()) != null) {
                        received.add(System.nanoTime());
                        if (s.dieAfter() >= 0 && n++ >= s.dieAfter()) {
                            return;
                        }
                        Thread.sleep(s.answerDelayMs()); // real time: the fake helper answering slowly
                        JsonNode req = Json.parse(line);
                        String a = "{\"id\":" + req.path("id").asLong() + ",\"answers\":{\"fits\":{\"noul\":0.7}},\"ms\":1}";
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
            return InputStream.nullInputStream();
        }

        @Override
        public int waitFor() throws InterruptedException {
            thread.join();
            return 0;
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
            return 0;
        }

        @Override
        public void destroy() {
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
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(tmp));
        return new ModelHelper(args -> {
            int i = launches.getAndIncrement();
            try {
                FakeProcess p = new FakeProcess(scripts[Math.min(i, scripts.length - 1)]);
                processes.add(p);
                return runner.new Live(p, "jharness-model-helper");
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        }, List.of("serve"), bus, () -> Origin.main(1));
    }

    static final String REQUEST = "{\"model\":\"local\",\"state\":{},\"questions\":{\"fits\":{\"type\":\"noul\",\"instructions\":\"x\"}}}";

    List<String> types() {
        return events.stream().map(Event::type).filter(t -> t.startsWith("reviewer.helper")).toList();
    }

    @Test
    void startsInTheBackgroundAndAnswers() throws Exception {
        try (ModelHelper h = helper(Script.ok())) {
            h.start();
            String a = h.ask(REQUEST, Duration.ofSeconds(5));
            assertEquals(0.7, Json.parse(a).path("answers").path("fits").path("noul").asDouble());
            assertEquals(1, Json.parse(a).path("id").asLong());
            assertEquals(2, Json.parse(h.ask(REQUEST, Duration.ofSeconds(5))).path("id").asLong());
            assertTrue(h.ready());
            Event started = events.stream().filter(e -> e.type().equals("reviewer.helper.started")).findFirst().orElseThrow();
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
            assertTrue((System.nanoTime() - t0) / 1_000_000 >= 1000, "waited for the load, then the answer");
        }
    }

    /** Spec 143, AC-02: the load's wait is told apart from the model's time. */
    @Test
    void tellsHowLongAReviewWaitedForTheLoad() throws Exception {
        try (ModelHelper h = helper(new Script(Script.ok().load(), 800, 300, -1))) {
            long started = System.nanoTime();
            h.start();
            long[] waited = {-1};
            long t0 = System.nanoTime();
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(10), w -> waited[0] = w));
            long total = (System.nanoTime() - t0) / 1_000_000;
            // The load ends 800 ms after the launch, which comes after start(); the answer 300 ms after the request.
            long atLeast = 800 - (t0 - started) / 1_000_000 - 5;
            assertTrue(waited[0] >= atLeast, "waited for the load: " + waited[0] + " < " + atLeast);
            assertTrue(total - waited[0] >= 295, "the answer's own time is apart: " + (total - waited[0]));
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
            long t1 = System.nanoTime();
            h.ask(REQUEST, Duration.ofSeconds(10), w -> second[0] = w);
            a.join();
            // The second is written only after the first's answer, 400 ms after the helper got the first.
            long atLeast = 400 - (t1 - got) / 1_000_000 - 5;
            assertTrue(second[0] >= atLeast, "the second waited for the first: " + second[0] + " < " + atLeast);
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
            assertEquals(2, Json.parse(h.ask(REQUEST, Duration.ofSeconds(5))).path("id").asLong());
        }
    }

    @Test
    void aFailedLoadIsReported() throws Exception {
        try (ModelHelper h = helper(new Script("{\"event\":\"load\",\"status\":\"error\",\"error\":\"no Rust kernel for Plan 9\"}", 0, 0, -1))) {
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
        assertEquals(2, types().stream().filter(t -> t.equals("reviewer.helper.started")).count());
        assertEquals(2, types().stream().filter(t -> t.equals("reviewer.helper.failed")).count());
    }

    @Test
    void aHelperThatCantStartFails() throws Exception {
        try (ModelHelper h = new ModelHelper(args -> {
            throw new OperationException("cannot run jharness-model-helper: no OS sandbox (bwrap is missing)");
        }, List.of("serve"), bus, () -> Origin.main(1))) {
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
        try (ModelHelper h = new ModelHelper(args -> {
            starters.add(Thread.currentThread());
            try {
                return runner.new Live(new FakeProcess(Script.ok()), "jharness-model-helper");
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        }, List.of("serve"), bus, () -> Origin.main(1))) {
            h.start();
            assertNotNull(h.ask(REQUEST, Duration.ofSeconds(5)));
            Thread.sleep(200); // real time: the starting thread must still be alive a while later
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
        ModelHelper h = ModelHelper.of(new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(tmp)), null, weights, kernels, tmp, bus,
                () -> Origin.main(1));
        assertEquals(List.of("serve", "--weights", weights.toString(), "--kernel-cache", kernels.toString()), h.args());
        assertEquals(new ChildSandbox.Grants(List.of(kernels), false, false, true), ModelHelper.grants(kernels),
                "no network; the kernel cache only; semaphores for the native image's signal dispatcher on macOS");
    }

    static void waitFor(java.util.function.BooleanSupplier c) throws InterruptedException {
        Await.until("the condition", Duration.ofSeconds(5), c);
        assertTrue(c.getAsBoolean(), "timed out");
    }
}
