package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 232: a git that is stopped is asked to end first, so that it cleans up, and is killed when it doesn't. The stand-in
 * git here holds a "lock" file as git holds its index lock. Files say how far it has got; nothing depends on timing.
 */
class GitEndingTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-ending");
    final List<Event> events = new CopyOnWriteArrayList<>();

    GitEndingTest() {
        bus.subscribe(events::add);
    }

    private Path file(String name) {
        return tmp.resolve(name);
    }

    private Executable program(String name, String body) throws Exception {
        Path f = file("program-" + System.nanoTime());
        Files.writeString(f, "#!/bin/sh\ncd '" + tmp + "'\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable(name, f);
    }

    /** Removes its lock when it is asked to end, as git does. */
    private static final String CLEANS =
            "trap 'rm lock; : > cleaned; exit 143' TERM; : > lock; : > reached; sleep 60 & wait";

    private ProcessRunner runner() {
        ProcessRunner r = new ProcessRunner(bus, () -> Origin.main(1), 10_000, TestSandboxes.in(tmp));
        r.waiting(GitOutOfTimeTest.outOfTimeAt(file("reached"), a -> true));
        return r;
    }

    private ProcessResult run(ProcessRunner r, Executable exe, ProcessRunner.Ending ending) {
        return r.run(
                exe, List.of(), tmp, Duration.ofSeconds(60), Map.of(), ChildSandbox.Grants.NONE, List.of(), ending);
    }

    @Test
    void aGitOutOfTimeIsAskedFirst() throws Exception {
        ProcessResult r = run(runner(), program("git", CLEANS), ProcessRunner.Ending.ASK_FIRST);
        assertTrue(r.timedOut());
        assertEquals(-1, r.exitCode());
        assertTrue(Files.exists(file("cleaned")));
        assertFalse(Files.exists(file("lock")));
        assertTrue(events.getLast().body().get("timedOut").asBoolean());
    }

    /** What it still prints on its way out is kept. */
    @Test
    void whatItSaysWhileEndingIsKept() throws Exception {
        String says = "trap 'echo ending; exit 143' TERM; echo begun; : > reached; sleep 60 & wait";
        assertEquals(
                "begun\nending\n",
                run(runner(), program("git", says), ProcessRunner.Ending.ASK_FIRST)
                        .output());
    }

    @Test
    void soIsOneWhoseOutputIsReadApart() throws Exception {
        for (boolean streamed : new boolean[] {false, true}) {
            for (String f : List.of("cleaned", "reached")) {
                Files.deleteIfExists(file(f));
            }
            Executable exe = program("git", CLEANS);
            ProcessRunner.Separate r = streamed
                    ? runner().runStreamed(
                                    exe,
                                    List.of(),
                                    tmp,
                                    Duration.ofSeconds(60),
                                    Map.of(),
                                    ChildSandbox.Grants.NONE,
                                    b -> {},
                                    ProcessRunner.Ending.ASK_FIRST)
                    : runner().runSeparate(
                                    exe,
                                    List.of(),
                                    tmp,
                                    Duration.ofSeconds(60),
                                    Map.of(),
                                    ChildSandbox.Grants.NONE,
                                    ProcessRunner.Ending.ASK_FIRST);
            assertTrue(r.timedOut());
            assertTrue(Files.exists(file("cleaned")), "streamed " + streamed);
            assertFalse(Files.exists(file("lock")), "streamed " + streamed);
        }
    }

    /** Esc interrupts the thread; a second Esc while git cleans up doesn't cut that short, and the interrupt is kept. */
    @Test
    void aGitTheUserStopsMayCleanUp() throws Exception {
        Executable exe = program(
                "git",
                "trap ': > asked; while [ ! -e again ]; do sleep 0.05; done; rm lock; : > cleaned; exit 143' TERM;"
                        + " : > lock; : > reached; sleep 60 & wait");
        ProcessRunner r = new ProcessRunner(bus, () -> Origin.main(1), 10_000, TestSandboxes.in(tmp));
        AtomicReference<Throwable> thrown = new AtomicReference<>();
        AtomicBoolean kept = new AtomicBoolean();
        Thread t = Thread.ofPlatform().start(() -> {
            try {
                run(r, exe, ProcessRunner.Ending.ASK_FIRST);
            } catch (Throwable e) {
                thrown.set(e);
                kept.set(Thread.currentThread().isInterrupted());
            }
        });
        await(file("reached"));
        t.interrupt();
        await(file("asked"));
        t.interrupt();
        Files.createFile(file("again"));
        t.join(Duration.ofSeconds(30));
        assertInstanceOf(IllegalStateException.class, thrown.get());
        assertTrue(kept.get(), "the interrupt is kept");
        assertTrue(Files.exists(file("cleaned")));
        assertFalse(Files.exists(file("lock")));
        assertTrue(events.getLast().body().get("cancelled").asBoolean());
    }

    private static void await(Path f) throws InterruptedException {
        long until = System.nanoTime() + Duration.ofSeconds(30).toNanos();
        while (!Files.exists(f)) {
            assertTrue(System.nanoTime() < until, "never made: " + f);
            Thread.sleep(5); // real time: waits for the program's file
        }
    }

    @Test
    void aGitThatDoesntEndIsKilledWithAllItStarted() throws Exception {
        Executable exe = program(
                "git",
                "trap '' TERM INT HUP; (while :; do echo x >> beats; sleep 0.05; done) &"
                        + " while [ ! -s beats ]; do sleep 0.05; done; : > reached; while :; do sleep 1; done");
        long t0 = System.nanoTime();
        ProcessResult r = run(runner(), exe, ProcessRunner.Ending.ASK_FIRST);
        assertTrue(r.timedOut());
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(30).toNanos(), "it isn't waited for without end");
        long beats = Files.size(file("beats"));
        Thread.sleep(500); // real time: enough for more beats if anything were left
        assertEquals(beats, Files.size(file("beats")), "a child outlived the kill");
    }

    /** A git that ends leaves nothing it started behind, though its children weren't asked. */
    @Test
    void whatAGitLeavesRunningIsKilled() throws Exception {
        Executable exe = program(
                "git",
                "(trap '' TERM; while :; do echo x >> beats; sleep 0.05; done) &"
                        + " while [ ! -s beats ]; do sleep 0.05; done; trap 'exit 143' TERM; : > reached; sleep 60 & wait");
        assertTrue(run(runner(), exe, ProcessRunner.Ending.ASK_FIRST).timedOut());
        long beats = Files.size(file("beats"));
        Thread.sleep(500); // real time: enough for more beats if anything were left
        assertEquals(beats, Files.size(file("beats")), "a child outlived git");
    }

    @Test
    void otherToolsAreKilledAtOnce() throws Exception {
        assertTrue(run(runner(), program("tool", CLEANS), ProcessRunner.Ending.AT_ONCE)
                .timedOut());
        assertTrue(Files.exists(file("lock")));
        assertFalse(Files.exists(file("cleaned")));
        assertThrows(
                IllegalArgumentException.class,
                () -> run(runner(), program("tool", CLEANS), ProcessRunner.Ending.ASK_FIRST));
    }

    /** With no sandbox around it, as on macOS, where the started process becomes git. */
    @Test
    void oneWithNothingAroundItIsAskedToo() throws Exception {
        Process p = new ProcessBuilder(program("git", CLEANS).path().toString()).start();
        await(file("reached"));
        assertTrue(ProcessRunner.askThenKill(p, false, 0, ProcessRunner.ASKED, Duration.ofSeconds(30)));
        assertFalse(p.isAlive());
        assertTrue(Files.exists(file("cleaned")));
        assertFalse(Files.exists(file("lock")));
    }

    /** Nothing may be read of a repository whose git may still be at work, so a kill that didn't work is told. */
    @Test
    void oneThatDoesntGoIsTold() {
        Process p = new Process() {
            @Override
            public java.io.OutputStream getOutputStream() {
                return java.io.OutputStream.nullOutputStream();
            }

            @Override
            public java.io.InputStream getInputStream() {
                return java.io.InputStream.nullInputStream();
            }

            @Override
            public java.io.InputStream getErrorStream() {
                return java.io.InputStream.nullInputStream();
            }

            @Override
            public int waitFor() {
                throw new AssertionError("without a limit");
            }

            @Override
            public boolean waitFor(long timeout, java.util.concurrent.TimeUnit unit) {
                return false;
            }

            @Override
            public int exitValue() {
                throw new IllegalThreadStateException();
            }

            @Override
            public boolean isAlive() {
                return true;
            }

            @Override
            public void destroy() {}

            @Override
            public java.util.stream.Stream<ProcessHandle> children() {
                return java.util.stream.Stream.empty();
            }

            @Override
            public java.util.stream.Stream<ProcessHandle> descendants() {
                return java.util.stream.Stream.empty();
            }
        };
        assertFalse(ProcessRunner.askThenKill(p, false, 2, Duration.ofMillis(50), Duration.ofMillis(50)));
    }
}
