package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 193 (D-225, T-34): no part of a secret reaches a result, a read of a background process, a live process's stderr or
 * {@code process.completed}, wherever the output is cut and however it is split across reads. The filler is dots and
 * newlines and the secrets have neither, so whatever is left after removing dots, newlines and the asterisks of masks (whole or cut) is a
 * piece of a secret.
 */
class OutputRedactionTest {

    static final String SECRET = "SECRET-TOKEN-0123456789-ABCDEFGHIJ";
    static final int TAIL = 30_000;

    @TempDir
    Path tmp;

    Path ws;
    EventBus bus;
    final List<Event> events = Collections.synchronizedList(new ArrayList<>());

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws"));
        bus = new EventBus("s-redact");
        bus.subscribe(events::add);
    }

    private ProcessRunner runner(ChildSandbox sandbox) {
        return new ProcessRunner(bus, () -> Origin.main(1), TAIL, sandbox);
    }

    /** A sandbox whose proxy route's password is {@link #SECRET}: every kind of run hides it. */
    private ChildSandbox withPassword() throws Exception {
        Path net = Files.createDirectories(tmp.resolve("net"));
        return TestSandboxes.in(ws)
                .withProxy(new ChildSandbox.ProxyRoute(3128, net.resolve("proxy.sock"), "u", SECRET), List.of());
    }

    private Path script(String name, String body) throws Exception {
        Path f = tmp.resolve(name);
        Files.writeString(f, "#!/bin/sh\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return f;
    }

    /** A script that prints the file {@code name} holding {@code text}. */
    private Executable printing(String name, String text) throws Exception {
        Path data = ws.resolve(name + ".txt");
        Files.writeString(data, text);
        return new Executable("fixture", script(name, "cat '" + data + "'"));
    }

    static String dots(int n) {
        return ".".repeat(n);
    }

    /** What is left of {@code text} that isn't filler or a mask: a piece of a secret if anything. */
    static void noPiece(String where, String text) {
        assertEquals("", text.replaceAll("[.*\\n]", ""), where + " shows part of a secret");
    }

    private String completedOutput() {
        List<Event> done = events.stream()
                .filter(e -> e.type().equals("process.completed"))
                .toList();
        assertEquals(1, done.size(), events.toString());
        return done.getFirst().body().get("output").asText();
    }

    @Test
    void aSecretAcrossTheFullOutputCutLeavesNoPrefix() throws Exception {
        // The secret starts 2 characters before the 1 MiB cut: the old capture kept "SE" at the end of full; now its
        // mask is cut.
        String text = dots(ProcessRunner.FULL_OUTPUT_CHARS - 2) + SECRET + dots(100);
        ProcessResult r = runner(TestSandboxes.in(ws))
                .run(
                        printing("big", text),
                        List.of(),
                        ws,
                        Duration.ofSeconds(30),
                        Map.of(),
                        ChildSandbox.Grants.NONE,
                        List.of(SECRET));
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.fullTruncated());
        assertTrue(r.full().endsWith(".**"), r.full().substring(r.full().length() - 20));
        noPiece("full", r.full());
        noPiece("output", r.output());
        noPiece("process.completed", completedOutput());
    }

    @Test
    void aSecretAcrossTheTailCutLeavesNoSuffix() throws Exception {
        // The tail starts 5 characters before the secret's end: the old capture began the output with "GHIJ" and more.
        String text = dots(50_000) + SECRET + dots(TAIL - 5);
        ProcessResult r = runner(TestSandboxes.in(ws))
                .run(
                        printing("tail", text),
                        List.of(),
                        ws,
                        Duration.ofSeconds(30),
                        Map.of(),
                        ChildSandbox.Grants.NONE,
                        List.of(SECRET));
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.truncated());
        noPiece("output", r.output());
        noPiece("full", r.full());
        noPiece("process.completed", completedOutput());
    }

    @Test
    void aSecretAcrossTheSlidingTailTrimLeavesNoSuffix() throws Exception {
        // The tail buffer trims to its last TAIL characters once it holds twice that; a secret across that trim lost
        // its start.
        String text = dots(2 * TAIL - 10) + SECRET + dots(TAIL - 30);
        ProcessResult r = runner(TestSandboxes.in(ws))
                .run(
                        printing("trim", text),
                        List.of(),
                        ws,
                        Duration.ofSeconds(30),
                        Map.of(),
                        ChildSandbox.Grants.NONE,
                        List.of(SECRET));
        noPiece("output", r.output());
        noPiece("process.completed", completedOutput());
    }

    @Test
    void aSecretSplitAcrossReadsIsReplacedWhole() throws Exception {
        String half = SECRET.substring(0, 13);
        Executable exe = new Executable(
                "fixture",
                script(
                        "split",
                        "printf '...%s' '" + half + "'; sleep 0.5; printf '%s...\\n' '" + SECRET.substring(13) + "'"));
        ProcessResult r = runner(withPassword()).run(exe, List.of(), ws, Duration.ofSeconds(30), Map.of());
        assertEquals("...***...", r.output().strip());
        noPiece("full", r.full());
        noPiece("process.completed", completedOutput());
    }

    @Test
    void aBackgroundProcessHidesASecretSplitAcrossReadsAndCuts() throws Exception {
        Executable exe = new Executable(
                "fixture",
                script(
                        "bg",
                        "printf '%s' '" + dots(990) + SECRET.substring(0, 20) + "'; sleep 0.5; printf '%s' '"
                                + SECRET.substring(20) + dots(40) + "'"));
        var done = new java.util.concurrent.CompletableFuture<ProcessRunner.Background>();
        ProcessRunner.Background b = runner(withPassword())
                .startBackground("p1", exe, List.of(), ws, Map.of(), ChildSandbox.Grants.NONE, 1000, done::complete);
        Await.until("the background process ends", Duration.ofSeconds(20), done::isDone);
        noPiece("read", b.read(0, 10_000));
        noPiece("tail", b.tail(30));
        for (int from = 0; from < 1100; from += 7) {
            noPiece("read from " + from, b.read(from, 9));
        }
        noPiece("process.completed", completedOutput());
        assertTrue(completedOutput().contains("***"), completedOutput());
    }

    @Test
    void aLiveProcessHidesTheProxyPasswordInItsStderr() throws Exception {
        // Spec 037's stderr tail ends up in an MCP or language server's start error; its proxy URL holds the password.
        Executable exe = new Executable(
                "fixture",
                script(
                        "live",
                        "printf 'proxy http://u:%s' '" + SECRET.substring(0, 9) + "' >&2; sleep 0.3; "
                                + "printf '%s@127.0.0.1:3128\\n' '" + SECRET.substring(9) + "' >&2"));
        try (ProcessRunner.Live l =
                runner(withPassword()).start(exe, List.of(), ws, Map.of(), ChildSandbox.Grants.NONE)) {
            assertNotEquals(-1, l.awaitExit(Duration.ofSeconds(20)));
            assertEquals("proxy http://u:***@127.0.0.1:3128", l.stderr().strip());
        }
    }

    @Test
    void aLiveProcessStderrWindowCutsNoSecret() throws Exception {
        // The 4 KB window drops its oldest characters; a secret across that drop used to leave its end behind.
        Executable exe = new Executable(
                "fixture",
                script(
                        "live2",
                        "printf '%s' '" + dots(3000) + SECRET + "' >&2; printf '%s\\n' '" + dots(4096 - 10) + "' >&2"));
        try (ProcessRunner.Live l =
                runner(withPassword()).start(exe, List.of(), ws, Map.of(), ChildSandbox.Grants.NONE)) {
            assertNotEquals(-1, l.awaitExit(Duration.ofSeconds(20)));
            noPiece("stderr", l.stderr());
        }
    }
}
