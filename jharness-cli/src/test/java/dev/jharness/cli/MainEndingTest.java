package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

import dev.jharness.agent.Opening;
import dev.jharness.events.Json;
import dev.jharness.security.ProjectRules;
import dev.jharness.testing.Await;
import java.io.BufferedReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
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
        return start(before, "loop", "sandbox.run_started");
    }

    /** A headless run with {@code prompt}; returns when it has said {@code event}. */
    private BufferedReader start(List<String> before, String prompt, String event) throws Exception {
        launch(before, prompt);
        BufferedReader out = p.inputReader(StandardCharsets.UTF_8);
        StringBuilder said = new StringBuilder();
        String line;
        while ((line = out.readLine()) != null && !line.contains("\"" + event + "\"")) {
            said.append(line).append('\n');
        }
        assertNotNull(line, "no " + event + ": " + said);
        assertEquals(1, folders(), "the session's temp folder is there");
        return out;
    }

    private void launch(List<String> before, String prompt) throws Exception {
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
        argv.addAll(List.of("--replay", replay.toString(), "--output", "stream-json", "-p", prompt));
        ProcessBuilder pb = new ProcessBuilder(argv).redirectErrorStream(true);
        pb.environment().put("JDK_JAVA_OPTIONS", "-Djava.io.tmpdir=" + temp);
        p = pb.start();
    }

    private Path userFile(String name, String text) throws Exception {
        Path f = tmp.resolve("home/.jharness").resolve(name);
        Files.createDirectories(f.getParent());
        return Files.writeString(f, text);
    }

    /** Ends what runs within a time that leaves no doubt it didn't wait for {@link Ending#FINISH}. */
    private void endsSoon(int code, String said) throws Exception {
        assertTrue(p.waitFor(Ending.FINISH.toMillis() - 2_000, TimeUnit.MILLISECONDS), "it ends soon: " + said);
        assertEquals(code, p.exitValue());
        assertEquals(0, folders(), "its temp folder is gone");
    }

    /** The session waits for an MCP server that never answers, a process of its own or one at an address. */
    @ParameterizedTest
    @CsvSource(textBlock = """
            HUP, 129, true
            TERM, 143, true
            INT, 130, true
            TERM, 143, false
            """)
    void aSignalBreaksASlowOpeningOff(String name, int code, boolean process) throws Exception {
        assumeFalse(ignoredHere(code - 128), "this JVM was started with " + name + " ignored, as a shell's & does");
        try (ServerSocket silent = new ServerSocket(0, 5, InetAddress.getLoopbackAddress())) {
            String server = process
                    ? "{\"command\": \"sleep\", \"args\": [\"600\"]}"
                    : "{\"url\": \"http://127.0.0.1:" + silent.getLocalPort() + "/mcp\"}";
            userFile("settings.json", "{\"mcp\": {\"servers\": {\"slow\": " + server + "}}}");
            launch(List.of(), "loop");
            if (process) {
                Await.until(
                        "the server starts",
                        () -> p.descendants()
                                .anyMatch(h -> h.info().command().orElse("").endsWith("sleep")));
            } else {
                silent.setSoTimeout(60_000);
                silent.accept();
            }
            List<ProcessHandle> children = p.descendants().toList();
            assertEquals(1, folders(), "the session's temp folder is there");
            signal(name);
            endsSoon(code, "a slow opening");
            for (ProcessHandle c : children) {
                Await.until("the server ends", () -> !c.isAlive());
            }
        } finally {
            p.descendants().forEach(ProcessHandle::destroyForcibly);
            p.destroyForcibly();
        }
    }

    @Test
    void anOpeningThatFailsLeavesNoFolder() throws Exception {
        // The saved rules are read when the temp folder is there.
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path rules = ProjectRules.fileFor(
                home, Files.createDirectories(tmp.resolve("ws")).toRealPath());
        Files.createDirectories(rules.getParent());
        Files.writeString(rules, "not JSON");
        launch(List.of(), "loop");
        String said = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue(p.waitFor(30, TimeUnit.SECONDS));
        assertNotEquals(0, p.exitValue(), said);
        assertTrue(said.contains("\"sandbox.os\"") || said.contains("permissions.json"), said);
        assertEquals(0, folders(), said);
    }

    @Test
    void aSignalStopsARunningCommand() throws Exception {
        Path f = userFile("commands/spin.js", "// spins\nfunction run(args) { while (true) {} }\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
        // The first run is the command's check when it loads, the second the command.
        try (BufferedReader out = start(List.of(), "/c-spin", "commands.loaded")) {
            String line;
            do {
                line = out.readLine();
                assertNotNull(line);
            } while (!line.contains("\"sandbox.run_started\""));
            signal("TERM");
            endsSoon(143, line);
        } finally {
            p.destroyForcibly();
        }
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
        Ending e = new Ending(
                () -> null, new Opening(), () -> {}, exits::add, Duration.ofMillis(300), Duration.ofMillis(300));
        e.end(143);
        assertEquals(143, exits.poll(10, TimeUnit.SECONDS));
        Ending slow = new Ending(
                () -> null, new Opening(), () -> {}, exits::add, Duration.ofMinutes(5), Duration.ofMinutes(5));
        slow.end(143);
        assertNull(exits.poll(200, TimeUnit.MILLISECONDS));
        slow.end(129);
        assertNull(exits.poll(200, TimeUnit.MILLISECONDS), "a closing window's hangups come more than once");
        slow.end(130);
        assertEquals(130, exits.poll());
        slow.finished();
    }
}
