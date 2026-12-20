package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 201: the {@code posix_spawn} start path behaves as the JDK's process where {@link ProcessRunner} uses it. */
class DescriptorSpawnTest {

    @TempDir
    Path tmp;

    @BeforeEach
    void linuxOnly() {
        assumeTrue(
                DescriptorSpawn.unsupported().isEmpty(),
                "no descriptor spawn here: " + DescriptorSpawn.unsupported().orElse(""));
    }

    private static final Map<String, String> ENV = Map.of("PATH", "/usr/bin:/bin");

    private static Process sh(String script, boolean pipeStdin, boolean merge, int... inherited) throws Exception {
        return DescriptorSpawn.start(List.of("/bin/sh", "-c", script), Path.of("/"), ENV, pipeStdin, merge, inherited);
    }

    private static String out(Process p) throws Exception {
        return new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
    }

    @Test
    void exitCodesAndSignals() throws Exception {
        assertEquals(0, sh("true", false, true).waitFor());
        assertEquals(7, sh("exit 7", false, true).waitFor());
        Process killed = sh("kill -9 $$", false, true);
        assertEquals(128 + 9, killed.waitFor());
        assertFalse(killed.isAlive());
        assertEquals(137, killed.exitValue());
        assertEquals(137, DescriptorSpawn.SpawnedProcess.exitCode(9));
        assertEquals(3, DescriptorSpawn.SpawnedProcess.exitCode(3 << 8));
        // Signals the JVM blocks or ignores are back at their defaults in the child.
        assertEquals(128 + 13, sh("kill -PIPE $$", false, true).waitFor());
    }

    @Test
    void pipesCarryInputAndOutput() throws Exception {
        Process cat = DescriptorSpawn.start(List.of("/bin/cat"), Path.of("/"), ENV, true, false, new int[0]);
        cat.getOutputStream().write("hello\n".getBytes(StandardCharsets.UTF_8));
        cat.getOutputStream().close();
        assertEquals("hello\n", out(cat));
        assertEquals(0, cat.waitFor());

        Process apart = sh("echo out; echo err >&2", false, false);
        assertEquals("out\n", out(apart));
        assertEquals("err\n", new String(apart.getErrorStream().readAllBytes(), StandardCharsets.UTF_8));
        Process merged = sh("echo out; echo err >&2", false, true);
        assertEquals("out\nerr\n", out(merged));
        assertEquals(-1, merged.getErrorStream().read());

        Process noInput = sh("cat; echo done", false, true);
        assertEquals("done\n", out(noInput), "stdin is /dev/null");
    }

    @Test
    void onlyTheGivenDescriptorsReachTheChild() throws Exception {
        Path leak = Files.writeString(tmp.resolve("held-open-by-jharness.txt"), "x");
        List<Path> dirs = new ArrayList<>();
        List<Integer> fds = new ArrayList<>();
        try (FileInputStream held = new FileInputStream(leak.toFile())) {
            // Enough that some are numbered below 3 + their count, so the spawn moves them before the copies.
            for (int i = 0; i < 40; i++) {
                Path d = Files.createDirectories(tmp.resolve("d" + i)).toRealPath();
                dirs.add(d);
                fds.add(ReadsDescriptors.open(d));
            }
            int[] inherited = fds.stream().mapToInt(Integer::intValue).toArray();
            Process p = sh("for f in /proc/$$/fd/*; do echo \"${f##*/} $(readlink $f)\"; done", false, true, inherited);
            String o = out(p);
            assertEquals(0, p.waitFor(), o);
            assertFalse(
                    o.contains(leak.getFileName().toString()), "a descriptor JHarness holds reached the child: " + o);
            for (int i = 0; i < dirs.size(); i++) {
                assertTrue(
                        o.contains("\n" + (3 + i) + " " + dirs.get(i) + "\n"),
                        (3 + i) + " is " + dirs.get(i) + ": " + o);
            }
            long others = o.lines()
                    .map(l -> Integer.parseInt(l.split(" ")[0]))
                    .filter(n -> n > 2 + dirs.size())
                    .count();
            assertTrue(others <= 1, "only the shell's own loop may open one more: " + o);
            assertTrue(held.read() >= 0, "JHarness's own descriptor is untouched");
        } finally {
            fds.forEach(Libc::close);
        }
    }

    @Test
    void environmentAndFolderAreTheOnesGiven() throws Exception {
        Path cwd = Files.createDirectories(tmp.resolve("cwd")).toRealPath();
        Process p = DescriptorSpawn.start(
                List.of("/bin/sh", "-c", "pwd; env | sort"),
                cwd,
                Map.of("PATH", "/usr/bin:/bin", "A_B", "c d"),
                false,
                true,
                new int[0]);
        String o = out(p);
        assertTrue(o.startsWith(cwd + "\n"), o);
        assertTrue(o.contains("A_B=c d\n"), o);
        assertFalse(o.contains("HOME="), "nothing of JHarness's environment: " + o);
        assertThrows(
                java.io.IOException.class,
                () -> DescriptorSpawn.start(List.of("sh"), cwd, ENV, false, true, new int[0]));
        assertThrows(
                java.io.IOException.class,
                () -> DescriptorSpawn.start(List.of("/bin/true"), cwd, Map.of("A=B", "x"), false, true, new int[0]));
        assertThrows(
                java.io.IOException.class,
                () -> DescriptorSpawn.start(List.of("/nonexistent/program"), cwd, ENV, false, true, new int[0]));
    }

    @Test
    void waitForTimesOutAndDestroyStops() throws Exception {
        Process p = sh("sleep 30 & wait", false, true);
        assertTrue(p.isAlive());
        assertFalse(p.waitFor(100, TimeUnit.MILLISECONDS));
        assertThrows(IllegalThreadStateException.class, p::exitValue);
        dev.jharness.testing.Await.until(
                "the sleep started",
                java.time.Duration.ofSeconds(5),
                () -> p.children().findAny().isPresent());
        assertEquals(1, p.descendants().count(), "the sleep");
        assertEquals(p.pid(), p.toHandle().pid());
        ProcessRunner.killTree(p, false, () -> {});
        assertSame(p, p.onExit().get(5, TimeUnit.SECONDS));
        assertEquals(137, p.exitValue());
        p.destroyForcibly();
        p.destroy();
        assertTrue(p.supportsNormalTermination());
        Process term = sh("sleep 30", false, true);
        term.destroy();
        assertEquals(128 + 15, term.waitFor());
    }

    @Test
    void anUnsupportedPlatformIsNamed() {
        assertNull(Libc.platform("Mac OS X", "aarch64"));
        assertNull(Libc.platform("Linux", "riscv64"));
        assertSame(Libc.LINUX_AMD64, Libc.platform("Linux", "amd64"));
        assertSame(Libc.LINUX_AARCH64, Libc.platform("Linux", "aarch64"));
    }

    /** Review F5: as the JDK does, what the child wrote is kept once it ended, and a grandchild holding the pipe doesn't hold the reader. */
    @Test
    void outputEndsWhenTheChildEnds() throws Exception {
        Process p = sh("(sleep 3; echo late) & echo early", false, true);
        assertEquals(0, p.waitFor());
        long t0 = System.nanoTime();
        assertEquals("early\n", out(p));
        assertTrue(System.nanoTime() - t0 < TimeUnit.MILLISECONDS.toNanos(1500), "the read waited for the grandchild");
    }

    /** Review F5: destroying a child closes its streams, as the JDK's process does. */
    @Test
    void destroyClosesTheStreams() throws Exception {
        Process cat = DescriptorSpawn.start(List.of("/bin/cat"), Path.of("/"), ENV, true, false, new int[0]);
        cat.destroyForcibly();
        assertThrows(java.io.IOException.class, () -> {
            cat.getOutputStream().write('x');
            cat.getOutputStream().flush();
        });
        assertThrows(java.io.IOException.class, () -> cat.getInputStream().read());
        assertEquals(137, cat.waitFor());
    }

    /** Review F7: a child that can't be tracked once started is killed and reaped, not left running. */
    @Test
    void aChildThatCantBeTrackedIsKilled() throws Exception {
        int[] started = {0};
        DescriptorSpawn.afterSpawn = pid -> {
            started[0] = pid;
            throw new IllegalStateException("no thread");
        };
        try {
            assertThrows(IllegalStateException.class, () -> sh("sleep 30", false, true));
        } finally {
            DescriptorSpawn.afterSpawn = pid -> {};
        }
        assertTrue(started[0] > 0);
        assertTrue(ProcessHandle.of(started[0]).isEmpty(), "the child was killed and reaped");
    }
}
