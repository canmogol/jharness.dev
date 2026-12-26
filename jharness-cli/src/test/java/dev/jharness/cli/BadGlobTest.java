package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 234: a {@code files.deny} glob that isn't valid ends the start like any other bad setting, without a crash report. */
class BadGlobTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    Path replay;

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
        replay = Files.writeString(tmp.resolve("r.jsonl"), "{\"reply\":\"ok\"}\n");
    }

    private void refused(Path settings, String keys, String... more) throws Exception {
        Files.writeString(settings, "{\"files\":{\"deny\":[\"*.{key,{pem,crt}}\"]}}");
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        Main m = new Main();
        m.out = new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);
        m.err = new PrintStream(err, true, StandardCharsets.UTF_8);
        if (keys != null) {
            Terminal t = new DumbTerminal(
                    "test",
                    "dumb",
                    new ByteArrayInputStream(keys.getBytes(StandardCharsets.UTF_8)),
                    new ByteArrayOutputStream(),
                    StandardCharsets.UTF_8);
            m.terminal = t;
        }
        List<String> args = new java.util.ArrayList<>(
                List.of("--home", home.toString(), "--cwd", ws.toString(), "--replay", replay.toString()));
        args.addAll(List.of(more));
        assertEquals(2, Main.run(m, args.toArray(String[]::new)));
        String said = err.toString(StandardCharsets.UTF_8);
        assertTrue(
                said.contains(settings + ": files.deny: \"*.{key,{pem,crt}}\" is not a valid glob: Cannot nest groups"),
                said);
        assertFalse(said.contains("crash report"), said);
        assertFalse(Files.exists(home.resolve(".jharness/crash")));
        Files.delete(settings);
    }

    @Test
    void headless() throws Exception {
        refused(ws.resolve(".jharness/settings.json"), null, "-p", "hi");
        refused(home.resolve(".jharness/settings.json"), null, "-p", "hi");
    }

    /** The project's list is read only once the trust question is answered, either way. */
    @Test
    void inTheTerminalAfterTheTrustQuestion() throws Exception {
        for (String answer : List.of("n\n", "y\n")) {
            refused(ws.resolve(".jharness/settings.json"), answer);
            Files.deleteIfExists(home.resolve(".jharness/trust.json"));
        }
        refused(home.resolve(".jharness/settings.json"), "y\n");
    }

    @Test
    void withAnAgentWhoseDefinitionNeedsTheList() throws Exception {
        refused(ws.resolve(".jharness/settings.json"), null, "--agent", "reviewer", "-p", "hi");
    }
}
