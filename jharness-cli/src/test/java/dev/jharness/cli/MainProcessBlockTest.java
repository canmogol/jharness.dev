package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/** Spec 228: on macOS nothing of the environment or arguments a running JHarness was started with is there to read. */
@EnabledOnOs(OS.MAC)
class MainProcessBlockTest {

    static final String CANARY = "MADE-UP-CANARY-228";

    @TempDir
    Path tmp;

    @Test
    void aRunningSessionShowsNeitherItsEnvironmentNorItsArguments() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path replay = tmp.resolve("r.jsonl");
        Files.writeString(
                replay,
                Json.write(Json.object()
                                .put(
                                        "reply",
                                        "```js\nconst t = Date.now(); while (Date.now() - t < 8000) {} 'end'\n```"))
                        + "\n" + Json.write(Json.object().put("reply", "Done.")) + "\n");
        ProcessBuilder pb = new ProcessBuilder(
                        Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                        "--enable-native-access=ALL-UNNAMED",
                        "-cp",
                        System.getProperty("java.class.path"),
                        Main.class.getName(),
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        replay.toString(),
                        "--output",
                        "stream-json",
                        "-p",
                        "a made-up question")
                .redirectErrorStream(true);
        pb.environment().put("ANTHROPIC_API_KEY", CANARY);
        Process p = pb.start();
        try (var out = p.inputReader(StandardCharsets.UTF_8)) {
            StringBuilder said = new StringBuilder();
            String line;
            while ((line = out.readLine()) != null && !line.contains("\"session.started\"")) {
                said.append(line).append('\n');
            }
            assertNotNull(line, "no session: " + said);
            Process ps = new ProcessBuilder("/bin/ps", "-Eww", "-o", "command=", "-p", String.valueOf(p.pid())).start();
            String block = new String(ps.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            assertEquals(0, ps.waitFor(), block);
            assertTrue(block.contains("java"), block);
            assertFalse(block.contains(CANARY) || block.contains("a made-up question"), block);
        } finally {
            p.destroyForcibly();
            assertTrue(p.waitFor(20, TimeUnit.SECONDS));
        }
    }
}
