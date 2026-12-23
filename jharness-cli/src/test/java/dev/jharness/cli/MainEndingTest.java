package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

import dev.jharness.events.Json;
import java.io.BufferedReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** Spec 228: a session that a signal ends stops its work and removes its temp folder, as one that ends by itself. */
class MainEndingTest {

    @TempDir
    Path tmp;

    private Process p;

    /** A headless run whose code loops for a minute; returns when it does. */
    private BufferedReader start(List<String> before) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path temp = Files.createDirectories(tmp.resolve("temp"));
        Path replay = tmp.resolve("r.jsonl");
        Files.writeString(
                replay,
                Json.write(Json.object()
                                .put(
                                        "reply",
                                        "```js\nconst t = Date.now(); while (Date.now() - t < 60000) {} 'end'\n```"))
                        + "\n" + Json.write(Json.object().put("reply", "Done.")) + "\n");
        List<String> argv = new ArrayList<>(before);
        argv.add(Path.of(System.getProperty("java.home"), "bin", "java").toString());
        argv.addAll(List.of("--enable-native-access=ALL-UNNAMED", "-cp", System.getProperty("java.class.path")));
        argv.addAll(List.of(Main.class.getName(), "--home", home.toString(), "--cwd", ws.toString()));
        argv.addAll(List.of("--replay", replay.toString(), "--output", "stream-json", "-p", "loop"));
        ProcessBuilder pb = new ProcessBuilder(argv).redirectErrorStream(true);
        pb.environment().put("JDK_JAVA_OPTIONS", "-Djava.io.tmpdir=" + temp);
        p = pb.start();
        BufferedReader out = p.inputReader(StandardCharsets.UTF_8);
        StringBuilder said = new StringBuilder();
        String line;
        while ((line = out.readLine()) != null && !line.contains("\"sandbox.run_started\"")) {
            said.append(line).append('\n');
        }
        assertNotNull(line, "no code ran: " + said);
        assertEquals(1, folders(), "the session's temp folder is there");
        return out;
    }

    private long folders() throws Exception {
        try (var l = Files.list(tmp.resolve("temp"))) {
            return l.filter(f -> f.getFileName().toString().startsWith("jharness-"))
                    .count();
        }
    }

    private void signal(String name) throws Exception {
        assertEquals(
                0,
                new ProcessBuilder("/bin/kill", "-s", name, String.valueOf(p.pid()))
                        .start()
                        .waitFor());
    }

    /** Three hangups: a shell in the closed window sends its own to its jobs, on top of the system's. */
    @ParameterizedTest
    @CsvSource(textBlock = """
            HUP, 129, 1
            HUP, 129, 3
            TERM, 143, 1
            INT, 130, 1
            """)
    void aSignalEndsTheSessionInOrder(String name, int code, int times) throws Exception {
        assumeFalse(ignoredHere(code - 128), "this JVM was started with " + name + " ignored, as a shell's & does");
        try (BufferedReader out = start(List.of())) {
            for (int i = 0; i < times; i++) {
                signal(name);
            }
            String rest = String.join("\n", out.lines().toList());
            assertTrue(p.waitFor(30, TimeUnit.SECONDS));
            assertEquals(code, p.exitValue(), rest);
            assertTrue(rest.contains("\"turn.completed\""), "the turn ended: " + rest);
            assertEquals(0, folders(), "its temp folder is gone");
        } finally {
            p.destroyForcibly();
        }
    }

    /** Whether a process started here gets signal {@code number} ignored; where {@code /proc} says so. */
    private static boolean ignoredHere(int number) throws Exception {
        Path status = Path.of("/proc/self/status");
        if (!Files.exists(status)) {
            return false;
        }
        String set = Files.readAllLines(status).stream()
                .filter(l -> l.startsWith("SigIgn:"))
                .findFirst()
                .orElseThrow()
                .substring(7)
                .strip();
        return (Long.parseUnsignedLong(set, 16) >> (number - 1) & 1) == 1;
    }

    /** {@code nohup jharness -p … &} goes on when the window closes. */
    @Test
    void anIgnoredHangupStaysIgnored() throws Exception {
        try (BufferedReader out = start(List.of("/bin/sh", "-c", "trap '' HUP; exec \"$@\"", "sh"))) {
            signal("HUP");
            assertFalse(p.waitFor(2, TimeUnit.SECONDS), "it goes on");
            signal("TERM");
            out.lines().forEach(l -> {});
            assertTrue(p.waitFor(30, TimeUnit.SECONDS));
            assertEquals(143, p.exitValue());
        } finally {
            p.destroyForcibly();
        }
    }

    /** A main thread that doesn't finish holds the program up for so long and no longer; a second Ctrl+C ends it at once. */
    @Test
    void theEndIsBounded() throws Exception {
        LinkedBlockingQueue<Integer> exits = new LinkedBlockingQueue<>();
        Ending e = new Ending(() -> null, () -> {}, exits::add, Duration.ofMillis(300), Duration.ofMillis(300));
        e.end(143);
        assertEquals(143, exits.poll(10, TimeUnit.SECONDS));
        Ending slow = new Ending(() -> null, () -> {}, exits::add, Duration.ofMinutes(5), Duration.ofMinutes(5));
        slow.end(143);
        assertNull(exits.poll(200, TimeUnit.MILLISECONDS));
        slow.end(129);
        assertNull(exits.poll(200, TimeUnit.MILLISECONDS), "a closing window's hangups come more than once");
        slow.end(130);
        assertEquals(130, exits.poll());
        slow.finished();
    }
}
