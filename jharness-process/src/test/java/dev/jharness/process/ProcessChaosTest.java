package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 163: children that fail the way real tools do. Each run ends in bounded time with {@code process.completed},
 * leaves nothing running, and keeps the output limits.
 */
class ProcessChaosTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-chaos");
    final List<Event> events = new CopyOnWriteArrayList<>();

    ProcessChaosTest() {
        bus.subscribe(events::add);
    }

    private Executable fixture(String body) throws Exception {
        Path f = tmp.resolve("fixture-" + System.nanoTime());
        Files.writeString(f, "#!/bin/sh\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable("fixture", f);
    }

    private ProcessRunner runner(int chars) {
        return new ProcessRunner(bus, () -> Origin.main(1), chars, TestSandboxes.in(tmp));
    }

    private List<String> types() {
        return events.stream().map(Event::type).toList();
    }

    /** Runs and checks the run took less than {@code max}. */
    private ProcessResult run(ProcessRunner r, Executable exe, Duration timeout, Duration max) {
        long t0 = System.nanoTime();
        ProcessResult res = r.run(exe, List.of(), tmp, timeout, Map.of());
        long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        assertTrue(ms < max.toMillis(), "took " + ms + " ms");
        assertEquals(List.of("process.started", "process.completed"), types());
        return res;
    }

    @Test
    void aChildKilledMidRunReportsTheSignal() throws Exception {
        ProcessResult r = run(
                runner(10_000),
                fixture("echo before; kill -9 $$; echo after"),
                Duration.ofSeconds(10),
                Duration.ofSeconds(8));
        assertEquals(137, r.exitCode(), "128 + SIGKILL");
        assertFalse(r.timedOut());
        assertEquals("before\n", r.output());
        assertEquals(137, events.getLast().body().get("exitCode").asInt());
    }

    /**
     * Spec 193: the timeout kills the whole tree, whatever its shape; once for the four tests that each slept 2.5 to 4.5 s
     * (spec 015's tree and grandchild, D-048's sandboxed tree, spec 163's child that ignores SIGTERM). They run at once, so
     * the wait past the moment a survivor would write its file is paid once. Each child marks that it started, so the kill
     * found it running.
     */
    @Test
    void theTimeoutKillsEveryShapeOfTree() throws Exception {
        Map<String, String> shapes = Map.of(
                "tree", "(touch STARTED; sleep 2; touch LATE) & wait",
                "grandchild", "(sh -c 'touch STARTED; sleep 2; touch LATE') & wait",
                "detached", "(touch STARTED; sleep 2; touch LATE) & sleep 30",
                "ignores-term", "trap '' TERM INT HUP; touch STARTED; echo ready; sleep 2; touch LATE");
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 10_000, TestSandboxes.in(tmp));
        long t0 = System.nanoTime();
        Map<String, java.util.concurrent.Future<ProcessResult>> runs = new java.util.TreeMap<>();
        try (var pool = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()) {
            for (var e : shapes.entrySet()) {
                Path started = tmp.resolve(e.getKey() + ".started");
                Path late = tmp.resolve(e.getKey() + ".late");
                Executable exe = fixture(
                        e.getValue().replace("STARTED", started.toString()).replace("LATE", late.toString()));
                runs.put(
                        e.getKey(),
                        pool.submit(() -> runner.run(exe, List.of(), tmp, Duration.ofSeconds(1), Map.of())));
            }
            for (var e : runs.entrySet()) {
                ProcessResult r = e.getValue().get(15, TimeUnit.SECONDS);
                assertTrue(r.timedOut(), e.getKey());
                assertEquals(-1, r.exitCode(), e.getKey());
            }
        }
        assertTrue(
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0) < 10_000,
                "every run returned soon after its timeout");
        assertEquals("ready\n", runs.get("ignores-term").get().output());
        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        Thread.sleep(Math.max(
                0, 3_500 - waited)); // real time: past the moment each child, started before its timeout, would have
        // written its file
        for (String shape : shapes.keySet()) {
            assertTrue(
                    Files.exists(tmp.resolve(shape + ".started")),
                    shape + ": the child never started, so the kill proved nothing");
            assertFalse(Files.exists(tmp.resolve(shape + ".late")), shape + ": a child outlived the kill");
        }
        assertEquals(
                4,
                events.stream()
                        .filter(e -> e.type().equals("process.completed")
                                && e.body().get("timedOut").asBoolean())
                        .count());
    }

    @Test
    void hugeOutputKeepsItsLimits() throws Exception {
        // 64 MiB with no newline, then a tail the agent should see.
        ProcessResult r = run(
                runner(2000),
                fixture("head -c 67108864 /dev/zero | tr '\\0' x; echo; echo the-end"),
                Duration.ofSeconds(60),
                Duration.ofSeconds(60));
        assertEquals(0, r.exitCode());
        assertEquals(2000, r.output().length());
        assertTrue(r.truncated());
        assertTrue(r.output().endsWith("x\nthe-end\n"), r.output().substring(1900));
        assertEquals(ProcessRunner.FULL_OUTPUT_CHARS, r.full().length(), "the full copy is capped too");
        assertTrue(r.fullTruncated());
        assertEquals(
                ProcessRunner.FULL_OUTPUT_CHARS,
                events.getLast().body().get("output").asText().length());
    }

    @Test
    void hugeOutputUntilTheTimeoutIsCutAndKilled() throws Exception {
        ProcessResult r = run(
                runner(1000), fixture("while :; do echo spam; done"), Duration.ofSeconds(2), Duration.ofSeconds(10));
        assertTrue(r.timedOut());
        assertEquals(1000, r.output().length());
        assertTrue(
                r.output().endsWith("spam\n")
                        || r.output().endsWith("spa")
                        || r.output().contains("spam"),
                r.output());
    }

    /**
     * Linux only: bubblewrap's PID namespace ends every process in it when the child ends. macOS's sandbox-exec has no such
     * namespace, so a grandchild left in the background there outlives its run (spec 163, open item).
     */
    private void assumePidNamespace() {
        org.junit.jupiter.api.Assumptions.assumeTrue(
                runner(1).sandbox().mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP,
                "no PID namespace on " + runner(1).sandbox().mechanism().wire());
    }

    @Test
    void aBackgroundGrandchildDoesNotOutliveARunThatEnded() throws Exception {
        assumePidNamespace();
        Path marker = tmp.resolve("orphan");
        ProcessResult r = run(
                runner(10_000),
                fixture("(sleep 2; touch " + marker + ") > /dev/null 2>&1 & echo parent-done"),
                Duration.ofSeconds(10),
                Duration.ofSeconds(8));
        assertEquals(0, r.exitCode());
        assertEquals("parent-done\n", r.output());
        Thread.sleep(2500); // real time: past the moment the orphan would have written its file
        assertFalse(Files.exists(marker), "a grandchild outlived its run");
    }

    @Test
    void aGrandchildHoldingTheOutputDoesNotHoldTheRun() throws Exception {
        assumePidNamespace();
        Path marker = tmp.resolve("holder");
        ProcessResult r = run(
                runner(10_000),
                fixture("(sleep 4; touch " + marker + ") & echo parent-done"),
                Duration.ofSeconds(10),
                Duration.ofSeconds(8));
        assertEquals(0, r.exitCode());
        assertTrue(r.output().startsWith("parent-done"), r.output());
        Thread.sleep(4500); // real time: past the moment it would have written its file
        assertFalse(Files.exists(marker), "a grandchild outlived its run");
    }

    /** On every OS: a grandchild that keeps the output open holds the run at most the reader's 5 s wait. */
    @Test
    void aGrandchildHoldingTheOutputHoldsTheRunAtMostFiveSeconds() throws Exception {
        ProcessResult r = run(
                runner(10_000), fixture("sleep 30 & echo parent-done"), Duration.ofSeconds(20), Duration.ofSeconds(10));
        assertEquals(0, r.exitCode());
        assertTrue(r.output().startsWith("parent-done"), r.output());
    }

    @Test
    void aMissingExecutableFailsInsideTheSandboxWithAMessage() throws Exception {
        Executable gone = new Executable("fixture", tmp.resolve("no-such-tool"));
        ProcessResult r = run(runner(10_000), gone, Duration.ofSeconds(10), Duration.ofSeconds(8));
        assertNotEquals(0, r.exitCode());
        assertTrue(r.output().contains("no-such-tool"), r.output());
    }

    @Test
    void anExecutableDeletedAfterItWasResolvedIsRefused() throws Exception {
        Executable exe = fixture("echo hi");
        Files.delete(exe.path());
        assertThrows(
                OperationException.class,
                () -> runner(10_000).run(exe, List.of(), tmp, Duration.ofSeconds(5), Map.of()));
        assertEquals(List.of("process.refused"), types());
    }

    @Test
    void aWorkingFolderDeletedUnderTheAgentEndsTheRunWithAnEvent() throws Exception {
        Path gone = Files.createDirectories(tmp.resolve("gone"));
        Executable exe = fixture("echo hi");
        Files.delete(gone);
        assertThrows(
                UncheckedIOException.class,
                () -> runner(10_000).run(exe, List.of(), gone, Duration.ofSeconds(5), Map.of()));
        assertEquals(List.of("process.started", "process.completed"), types(), "every start has its end");
        Event done = events.getLast();
        assertEquals(-1, done.body().get("exitCode").asInt());
        assertTrue(
                done.body().get("error").asText().startsWith("cannot start fixture"),
                done.body().toString());
    }

    @Test
    void aLiveChildKilledFromOutsideIsSeenAndClosedOnce() throws Exception {
        ProcessRunner.Live live = runner(10_000)
                .start(fixture("echo up; kill -9 $$"), List.of(), tmp, Map.of(), ChildSandbox.Grants.NONE);
        assertEquals(137, live.awaitExit(Duration.ofSeconds(10)));
        assertFalse(live.alive());
        assertEquals(-1, live.stdout().read(new byte[64]) > 0 ? live.stdout().read() : -1, "stdout ends");
        live.close();
        live.close();
        assertEquals(List.of("process.started", "process.completed"), types());
        assertEquals(137, events.getLast().body().get("exitCode").asInt());
    }

    @Test
    void aLiveChildThatIgnoresSigtermIsKilledOnClose() throws Exception {
        Path marker = tmp.resolve("live-survived");
        ProcessRunner.Live live = runner(10_000)
                .start(
                        fixture("trap '' TERM INT HUP; sleep 3; touch " + marker),
                        List.of(),
                        tmp,
                        Map.of(),
                        ChildSandbox.Grants.NONE);
        long t0 = System.nanoTime();
        live.close();
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(6).toNanos());
        assertFalse(live.alive());
        Thread.sleep(3500); // real time: past the moment it would have written its file
        assertFalse(Files.exists(marker), "the child outlived close");
    }

    /**
     * The race behind the linux-aarch64 failure of the test above. Bubblewrap clones its sandbox child shortly after it
     * starts, and that child sets no parent-death signal until its setup is done; the tree's snapshot takes milliseconds.
     * A kill whose snapshot missed the fresh child, landing during that setup, left it running the program to its end.
     * Here the window is wide every time: bubblewrap reads its arguments from stdin ({@code --args 0}), so it clones only
     * once they arrive, 200 ms in; 1,000 extra mounts make the child's setup slow; and the kill sends its signals as soon as
     * the child exists. Without waiting for the child before the snapshot, every run's snapshot misses it.
     */
    @Test
    void aKillWhileBubblewrapIsStillStartingStopsTheSandboxedProgram() throws Exception {
        ChildSandbox sandbox = TestSandboxes.in(tmp);
        org.junit.jupiter.api.Assumptions.assumeTrue(
                sandbox.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "bubblewrap only");
        List<Path> markers = new java.util.ArrayList<>();
        for (int i = 0; i < 5; i++) {
            Path marker = tmp.resolve("killed-early-" + i);
            markers.add(marker);
            Executable exe = fixture("trap '' TERM INT HUP; sleep 1; touch " + marker);
            List<String> argv = new java.util.ArrayList<>(
                    sandbox.wrap(List.of(exe.launchPath().toString()), tmp));
            for (int m = 0; m < 1000; m++) {
                argv.addAll(argv.indexOf("--"), List.of("--tmpfs", "/tmp/slow-" + m));
            }
            StringBuilder rest = new StringBuilder();
            int split = argv.indexOf("--");
            argv.subList(1, split).forEach(a -> rest.append(a).append('\0'));
            List<String> command = new java.util.ArrayList<>(List.of(argv.getFirst(), "--args", "0"));
            command.addAll(argv.subList(split, argv.size()));
            Process p = new ProcessBuilder(command).directory(tmp.toFile()).start();
            Thread feeder = Thread.ofPlatform().start(() -> {
                try (var in = p.getOutputStream()) {
                    Thread.sleep(200); // real time: bwrap must still be starting when the kill comes
                    in.write(rest.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                } catch (Exception e) {
                    // The kill ended it first.
                }
            });
            ProcessRunner.killTree(p, true, () -> {
                while (p.isAlive() && p.children().findAny().isEmpty()) {
                    Thread.onSpinWait();
                }
            });
            feeder.join();
            assertFalse(p.isAlive());
        }
        Thread.sleep(1500); // real time: past the moment the last one would have written its file
        for (Path m : markers) {
            assertFalse(Files.exists(m), "the sandboxed program outlived the kill: " + m.getFileName());
        }
    }
}
