package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 216 (review R3-F3 of PR #348): {@link ProcessRunner#runSeparate}, which reads a child's standard output as bytes
 * apart from its error stream, in the real OS sandbox.
 */
class ProcessRunnerSeparateTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-separate");
    final List<Event> events = new java.util.concurrent.CopyOnWriteArrayList<>();

    ProcessRunnerSeparateTest() {
        bus.subscribe(events::add);
    }

    /** Test-only fixture tool; production code can only resolve git and rg. */
    private Executable fixture(String body) throws Exception {
        Path f = tmp.resolve("fixture-" + System.nanoTime());
        Files.writeString(f, "#!/bin/sh\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable("fixture", f);
    }

    private ProcessRunner runner() {
        ChildSandbox s = TestSandboxes.in(tmp);
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        return new ProcessRunner(bus, () -> Origin.main(1), 30_000, s);
    }

    private ProcessRunner.Separate run(String body, Duration timeout) throws Exception {
        return runner().runSeparate(fixture(body), List.of(), tmp, timeout, Map.of(), ChildSandbox.Grants.NONE);
    }

    @Test
    void theStreamsComeBackApartAndTheEventsSayWhatRan() throws Exception {
        ProcessRunner.Separate r = runner().runSeparate(
                        fixture("printf 'a\\000b\\377'; echo oops >&2; exit 3"),
                        List.of("x y"),
                        tmp,
                        Duration.ofSeconds(10),
                        Map.of(),
                        ChildSandbox.Grants.NONE);
        assertEquals(3, r.exitCode());
        assertArrayEquals(new byte[] {'a', 0, 'b', (byte) 0xff}, r.stdout());
        assertEquals("oops\n", r.stderr());
        assertFalse(r.stdoutCut() || r.timedOut());
        // The bytes are copied in and out: no holder changes another's.
        r.stdout()[0] = 'z';
        assertEquals('a', r.stdout()[0]);
        assertEquals(
                List.of("process.started", "process.completed"),
                events.stream().map(Event::type).toList());
        assertEquals("x y", events.get(0).body().get("args").get(0).asText());
        assertEquals(3, events.get(1).body().get("exitCode").asInt());
        assertTrue(
                events.get(1).body().get("output").asText().startsWith("oops\na"),
                events.get(1).body().toString());
    }

    @Test
    void standardOutputIsCappedAndSaysSo() throws Exception {
        int over = ProcessRunner.FULL_OUTPUT_CHARS + 100_000;
        ProcessRunner.Separate r = run("head -c " + over + " /dev/zero | tr '\\000' a", Duration.ofSeconds(20));
        assertEquals(0, r.exitCode());
        assertEquals(ProcessRunner.FULL_OUTPUT_CHARS, r.stdout().length);
        assertTrue(r.stdoutCut());
        assertTrue(events.get(1).body().get("outputTruncated").asBoolean());
        ProcessRunner.Separate exact = run("head -c 1000 /dev/zero | tr '\\000' a", Duration.ofSeconds(20));
        assertEquals(1000, exact.stdout().length);
        assertFalse(exact.stdoutCut());
    }

    /** A child that fills its error stream before writing anything else finishes: both streams are read at once. */
    @Test
    void aFullErrorStreamDoesntHoldTheChild() throws Exception {
        long t0 = System.nanoTime();
        ProcessRunner.Separate r =
                run("head -c 600000 /dev/zero | tr '\\000' e >&2; echo done", Duration.ofSeconds(20));
        assertEquals(0, r.exitCode());
        assertEquals("done\n", new String(r.stdout(), StandardCharsets.UTF_8));
        assertEquals(600_000, r.stderr().length());
        assertFalse(r.timedOut());
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(15).toNanos());
    }

    @Test
    void aChildPastItsTimeIsKilled() throws Exception {
        long t0 = System.nanoTime();
        ProcessRunner.Separate r = run("echo started; sleep 30; echo late", Duration.ofMillis(500));
        assertTrue(r.timedOut());
        assertEquals(-1, r.exitCode());
        assertFalse(new String(r.stdout(), StandardCharsets.UTF_8).contains("late"));
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(15).toNanos(), "killed, not waited for");
        assertTrue(events.get(1).body().get("timedOut").asBoolean());
    }

    /** An interrupted run (Esc) stops the child, logs it as cancelled and throws. */
    @Test
    void anInterruptedRunIsCancelled() throws Exception {
        ProcessRunner r = runner();
        Executable exe = fixture("sleep 30");
        AtomicReference<Throwable> thrown = new AtomicReference<>();
        Thread t = Thread.ofPlatform().start(() -> {
            try {
                r.runSeparate(exe, List.of(), tmp, Duration.ofSeconds(60), Map.of(), ChildSandbox.Grants.NONE);
            } catch (Throwable e) {
                thrown.set(e);
            }
        });
        long until = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        while (events.stream().noneMatch(e -> e.type().equals("process.started")) && System.nanoTime() < until) {
            Thread.onSpinWait();
        }
        Thread.sleep(300); // real time: the child must be running, not starting, when the run is interrupted
        t.interrupt();
        t.join(Duration.ofSeconds(15));
        assertFalse(t.isAlive());
        assertInstanceOf(IllegalStateException.class, thrown.get());
        Event done = events.stream()
                .filter(e -> e.type().equals("process.completed"))
                .findFirst()
                .orElseThrow();
        assertTrue(done.body().get("cancelled").asBoolean(), done.body().toString());
    }

    @Test
    void badArgumentsAndEnvironmentAreRefused() throws Exception {
        ProcessRunner r = runner();
        Executable exe = fixture("true");
        assertThrows(
                IllegalArgumentException.class,
                () -> r.runSeparate(
                        exe, List.of("a\0b"), tmp, Duration.ofSeconds(5), Map.of(), ChildSandbox.Grants.NONE));
        List<String> many = new ArrayList<>();
        for (int i = 0; i <= ProcessRunner.MAX_ARGS; i++) {
            many.add("x");
        }
        assertThrows(
                IllegalArgumentException.class,
                () -> r.runSeparate(exe, many, tmp, Duration.ofSeconds(5), Map.of(), ChildSandbox.Grants.NONE));
        assertThrows(
                IllegalArgumentException.class,
                () -> r.runSeparate(
                        exe,
                        List.of(),
                        tmp,
                        Duration.ofSeconds(5),
                        Map.of("LD_PRELOAD", "/x"),
                        ChildSandbox.Grants.NONE));
        assertTrue(events.stream().noneMatch(e -> e.type().equals("process.started")), "nothing ran");
    }

    static final String SECRET = "SECRET-TOKEN-0123456789-ABCDEFGHIJ";

    /** A runner whose sandbox's proxy route has the password {@link #SECRET}. */
    private ProcessRunner runnerWithPassword() throws Exception {
        ChildSandbox s = TestSandboxes.in(tmp);
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        Path net = Files.createDirectories(tmp.resolve("net"));
        return new ProcessRunner(
                bus,
                () -> Origin.main(1),
                30_000,
                s.withProxy(new ChildSandbox.ProxyRoute(3128, net.resolve("proxy.sock"), "u", SECRET), List.of()));
    }

    /**
     * Review R4-F2 of PR #348 (T-34, D-025): the proxy password never shows in standard output, as bytes or as text, nor
     * in {@code process.completed}; split across writes, next to bytes that aren't UTF-8, and at the cap, as in run().
     */
    @Test
    void theProxyPasswordIsRedactedFromStandardOutput() throws Exception {
        String half = SECRET.substring(0, 10);
        String rest = SECRET.substring(10);
        ProcessRunner.Separate r = runnerWithPassword()
                .runSeparate(
                        fixture("printf 'a\\377 %s\\000' '" + SECRET + "'; printf '" + half + "'; sleep 0.2; printf '"
                                + rest + " z'; echo '" + SECRET + "' >&2"),
                        List.of(),
                        tmp,
                        Duration.ofSeconds(10),
                        Map.of(),
                        ChildSandbox.Grants.NONE);
        assertEquals(0, r.exitCode());
        byte[] want = "a\u00ff ***\u0000*** z".getBytes(StandardCharsets.ISO_8859_1);
        assertArrayEquals(want, r.stdout(), new String(r.stdout(), StandardCharsets.ISO_8859_1));
        assertFalse(r.text().contains(SECRET), r.text());
        assertEquals("***\n", r.stderr());
        for (Event e : events) {
            assertFalse(e.body().toString().contains(SECRET), e.type() + ": " + e.body());
            assertFalse(e.body().toString().contains(half), e.type() + ": " + e.body());
        }
        // At the cap: no piece of the password is left where the output is cut.
        for (int at = -12; at <= 2; at += 7) {
            events.clear();
            int before = ProcessRunner.FULL_OUTPUT_CHARS + at;
            ProcessRunner.Separate cut = runnerWithPassword()
                    .runSeparate(
                            fixture("head -c " + before + " /dev/zero | tr '\\000' .; printf '" + SECRET + "....'"),
                            List.of(),
                            tmp,
                            Duration.ofSeconds(20),
                            Map.of(),
                            ChildSandbox.Grants.NONE);
            String text = new String(cut.stdout(), StandardCharsets.ISO_8859_1);
            assertEquals("", text.replaceAll("[.*]", ""), "a piece of the password at " + at);
            for (Event e : events) {
                assertEquals(
                        "",
                        e.body().path("output").asText().replaceAll("[.*]", ""),
                        "a piece of the password in " + e.type() + " at " + at);
            }
        }
    }

    /** Spec 229: output of any length reaches the reader whole; only its start is kept, for the event. */
    @Test
    void aStreamedRunHandsOverEverything() throws Exception {
        String body = "i=0; while [ $i -lt 40 ]; do head -c 100000 /dev/zero; i=$((i+1)); done; printf end";
        java.util.concurrent.atomic.AtomicLong got = new java.util.concurrent.atomic.AtomicLong();
        ProcessRunner.Separate r = streamed(body, Duration.ofSeconds(30), b -> got.addAndGet(b.length));
        assertEquals(0, r.exitCode());
        assertEquals(4_000_003, got.get());
        assertFalse(r.stdoutCut());
        assertEquals(65_536, r.stdout().length);
        var completed = events.getLast();
        assertEquals("process.completed", completed.type());
        assertTrue(completed.body().get("outputTruncated").asBoolean());
    }

    @Test
    void aStreamedRunThatIsntHandedOverWholeSaysSo() throws Exception {
        ProcessRunner.Separate r = streamed("echo one", Duration.ofSeconds(10), b -> {
            throw new IllegalStateException("the reader failed");
        });
        assertTrue(r.stdoutCut());
        r = streamed("echo one; exec sleep 60", Duration.ofSeconds(1), b -> {});
        assertTrue(r.timedOut());
        assertEquals(-1, r.exitCode());
    }

    private ProcessRunner.Separate streamed(String body, Duration timeout, java.util.function.Consumer<byte[]> each)
            throws Exception {
        return runner().runStreamed(fixture(body), List.of(), tmp, timeout, Map.of(), ChildSandbox.Grants.NONE, each);
    }
}
