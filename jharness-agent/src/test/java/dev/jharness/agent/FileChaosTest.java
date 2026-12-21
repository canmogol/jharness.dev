package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.sandbox.Checkpoints;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 163: the file system failing under the agent: a read-only workspace or file, files deleted between turns, a
 * checkpoint that can't be saved and a session state that can't be written. The agent's code gets an error that names
 * the file, nothing is half-changed, and the session goes on.
 */
class FileChaosTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider replay;

    private Session open(String... replies) throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        return Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private static String attempt(String call) {
        return js("try { " + call + "; 'no error' } catch (e) { 'error: ' + e.message }");
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    private static List<JsonNode> of(Path log, String type) throws Exception {
        return SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals(type))
                .toList();
    }

    /** chmod can't stop root, so these checks mean nothing there. */
    private static void assumeNotRoot() {
        assumeFalse("root".equals(System.getProperty("user.name")), "running as root");
    }

    @Test
    void aReadOnlyWorkspaceRefusesTheWriteWithTheReason() throws Exception {
        assumeNotRoot();
        Path log;
        try (Session s = open(
                attempt("api.writeFile('new.txt', 'x')"), "done", attempt("api.writeFile('new.txt', 'x')"), "done")) {
            Files.setPosixFilePermissions(ws, PosixFilePermissions.fromString("r-xr-xr-x"));
            try {
                assertEquals("done", s.loop().turn("write", d -> {}).stopReason());
            } finally {
                Files.setPosixFilePermissions(ws, PosixFilePermissions.fromString("rwx------"));
            }
            String r = resultOf(1);
            assertTrue(r.contains("error: ") && r.contains("new.txt"), r);
            assertFalse(Files.exists(ws.resolve("new.txt")));
            assertEquals("done", s.loop().turn("again", d -> {}).stopReason());
            assertTrue(resultOf(3).contains("no error"), resultOf(3));
            assertEquals("x", Files.readString(ws.resolve("new.txt")));
            log = s.logPath();
        }
        assertEquals(1, of(log, "file.changed").size(), "only the write that worked");
    }

    @Test
    void aReadOnlyFileKeepsItsContent() throws Exception {
        assumeNotRoot();
        try (Session s = open(attempt("api.writeFile('ro.txt', 'new')"), "done")) {
            Path ro = Files.writeString(ws.resolve("ro.txt"), "old");
            Files.setPosixFilePermissions(ro, PosixFilePermissions.fromString("r--r--r--"));
            s.loop().turn("write", d -> {});
            assertTrue(resultOf(1).contains("error: ") && resultOf(1).contains("ro.txt"), resultOf(1));
            assertEquals("old", Files.readString(ro));
        }
    }

    @Test
    void filesDeletedBetweenTurnsGiveErrorsThatNameThem() throws Exception {
        try (Session s = open(
                js("api.readFile('a.txt')"),
                "read",
                js(
                        "const out = [];\nfor (const f of [() => api.readFile('a.txt'), () => api.editFile('a.txt', 'one', 'two'),"
                                + " () => api.listFiles('src'), () => api.deleteFile('a.txt')]) {\n"
                                + "  try { f(); out.push('no error'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                "done")) {
            Files.writeString(ws.resolve("a.txt"), "one");
            Files.createDirectories(ws.resolve("src"));
            assertEquals("done", s.loop().turn("read", d -> {}).stopReason());
            Files.delete(ws.resolve("a.txt"));
            Files.delete(ws.resolve("src"));
            assertEquals("done", s.loop().turn("edit", d -> {}).stopReason());
            String[] errors = resultOf(3).split("\n");
            assertTrue(errors.length >= 4, resultOf(3));
            for (String e : List.of(errors).subList(errors.length - 4, errors.length)) {
                assertFalse(e.contains("no error"), resultOf(3));
                assertTrue(e.contains("a.txt") || e.contains("src"), "names the path: " + resultOf(3));
            }
        }
    }

    @Test
    void aCheckpointThatCannotBeSavedRefusesTheWrite() throws Exception {
        Path log;
        try (Session s = open(attempt("api.writeFile('a.txt', 'new')"), "done")) {
            Files.writeString(ws.resolve("a.txt"), "old");
            // The turn's checkpoint folder is taken by a file: nothing can be saved there.
            Path root = Checkpoints.rootFor(home, ws, s.bus().session());
            Files.createDirectories(root);
            Files.writeString(root.resolve("1"), "in the way");
            assertEquals("done", s.loop().turn("write", d -> {}).stopReason());
            String r = resultOf(1);
            assertTrue(r.contains("error: ") && r.contains("cannot save checkpoint for a.txt"), r);
            assertEquals("old", Files.readString(ws.resolve("a.txt")), "no change without its checkpoint");
            log = s.logPath();
        }
        assertTrue(of(log, "file.changed").isEmpty());
    }

    @Test
    void aSessionStateThatCannotBeSavedIsReportedAndTheSessionGoesOn() throws Exception {
        Path log;
        try (Session s = open("first", "second")) {
            // The state file's name is taken by a folder that isn't empty: the atomic move over it fails.
            Path state =
                    dev.jharness.agent.SessionState.pathFor(home, ws, s.bus().session());
            Files.createDirectories(state.resolve("blocker"));
            assertEquals("first", s.loop().turn("one", d -> {}).reply());
            assertEquals("second", s.loop().turn("two", d -> {}).reply());
            log = s.logPath();
        }
        List<JsonNode> failed = of(log, "session.state_failed");
        assertEquals(2, failed.size(), "each turn's save is reported");
        assertFalse(failed.getFirst().get("error").asText().isBlank());
        assertEquals(2, of(log, "turn.completed").size());
    }
}
