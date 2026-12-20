package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 129: the prompt's history is kept per project, under {@code ~/.jharness/projects/<folder>/history}. */
class ProjectHistoryTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();

    private int run(Path home, Path ws, String input) throws Exception {
        Path r = tmp.resolve("r.jsonl");
        Files.writeString(
                r,
                Json.write(Json.object().put("reply", "Noted.")) + "\n"
                        + Json.write(Json.object().put("reply", "Noted.")) + "\n");
        screen.reset();
        Terminal t = new DumbTerminal(
                "test",
                "dumb",
                new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)),
                screen,
                StandardCharsets.UTF_8);
        t.setSize(org.jline.terminal.Size.of(200, 50));
        Main m = new Main();
        m.out = new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);
        m.err = new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);
        m.terminal = t;
        return Main.run(m, "--home", home.toString(), "--cwd", ws.toString(), "--replay", r.toString());
    }

    private static String mode(Path p) throws Exception {
        return PosixFilePermissions.toString(Files.getPosixFilePermissions(p));
    }

    /** AC-01, AC-02, AC-03, AC-04. */
    @Test
    void eachProjectHasItsOwnHistory() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path a = Files.createDirectories(tmp.resolve("a")).toRealPath();
        Path b = Files.createDirectories(tmp.resolve("b")).toRealPath();
        Path shared = home.resolve(".jharness/history");

        assertEquals(0, run(home, a, "y\nprompt in a\n/exit\n"));
        Path ha = home.resolve(".jharness/projects")
                .resolve(SessionLog.projectFolder(a))
                .resolve("history");
        assertEquals(ha, Tui.historyFile(home, a));
        assertTrue(Files.readString(ha).contains("prompt in a"), Files.readString(ha));
        assertFalse(
                Files.readString(ha).lines().anyMatch(l -> l.endsWith(":y")),
                "the trust answer isn't history: " + Files.readString(ha));
        assertEquals("rw-------", mode(ha));
        assertEquals("rwx------", mode(ha.getParent()), "a new project folder is owner-only");
        assertFalse(Files.exists(shared), "no shared history file");

        // An old shared file from an earlier version is neither read nor changed.
        Files.writeString(shared, "1700000000000:old shared prompt\n");
        assertEquals(0, run(home, b, "y\nprompt in b\n/exit\n"));
        Path hb = Tui.historyFile(home, b);
        assertNotEquals(ha, hb);
        assertTrue(Files.readString(hb).contains("prompt in b"), Files.readString(hb));
        assertFalse(Files.readString(hb).contains("prompt in a"), "a's prompt isn't in b's history");
        assertFalse(Files.readString(hb).contains("old shared prompt"), "the shared file isn't read");
        assertFalse(Files.readString(ha).contains("prompt in b"), "b's prompt isn't in a's history");
        assertEquals("rw-------", mode(hb));
        assertEquals("1700000000000:old shared prompt\n", Files.readString(shared), "the shared file is left alone");

        // Back in a: a's history is loaded, b's isn't.
        assertEquals(0, run(home, a, "again in a\n/exit\n"));
        String la = Files.readString(ha);
        assertTrue(la.contains("prompt in a") && la.contains("again in a"), la);
        assertFalse(la.contains("prompt in b") || la.contains("old shared prompt"), la);
    }

    /** AC-02: an existing history file with loose permissions is tightened to 0600. */
    @Test
    void anExistingHistoryFileIsTightened() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path a = Files.createDirectories(tmp.resolve("a")).toRealPath();
        Path h = Tui.historyFile(home, a);
        Files.createDirectories(h.getParent());
        Files.writeString(h, "");
        Files.setPosixFilePermissions(h, PosixFilePermissions.fromString("rw-r--r--"));
        assertEquals(0, run(home, a, "y\n/exit\n"));
        assertEquals("rw-------", mode(h));
    }
}
