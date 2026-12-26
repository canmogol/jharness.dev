package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.SecondPath;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * {@code files.mounts} in the settings never mounts the home, a folder that holds it or the whole file system (D-115), as
 * {@code /mount} doesn't: the session starts without it and says why.
 */
class HomeMountTest {

    private static final String MODELS =
            "\"models\":{\"b\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\"}}";

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    Path other;
    ReplayProvider replay;

    @BeforeEach
    void folders() throws Exception {
        Path top = tmp.toRealPath();
        home = Files.createDirectories(top.resolve("up/home"));
        ws = Files.createDirectories(top.resolve("ws"));
        other = Files.createDirectories(top.resolve("up/lib"));
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(home.resolve("notes.txt"), "HOME-TEXT");
        Files.writeString(other.resolve("guide.md"), "GUIDE-TEXT");
    }

    private void mounts(Path settingsOf, Path... mounts) throws Exception {
        var root = Json.parseObject("{" + MODELS + "}");
        if (settingsOf.equals(ws)) {
            root.remove("models");
        }
        var list = root.putObject("files").putArray("mounts");
        for (Path m : mounts) {
            list.add(m.toString());
        }
        Files.writeString(settingsOf.resolve(".jharness/settings.json"), Json.write(root));
    }

    private Session open(Path workspace, SessionState.Resume from, String... replies) throws Exception {
        return Session.open(
                home,
                workspace,
                Settings.layered(home, workspace, true, null).settings(),
                Session.Access.gate(PermissionGate.allowAll()).trusted(true).resume(from),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static List<String> notices(Session s) {
        return s.takeStartNotices().stream()
                .filter(n -> n.contains("files.mounts"))
                .toList();
    }

    private void withoutTheHome(Session s) {
        assertEquals(
                List.of(other),
                s.mounts().list().stream().map(MountStore.Mount::path).toList());
    }

    @Test
    void theHomeAndWhatHoldsItAreLeftOut() throws Exception {
        Path link = Files.createSymbolicLink(tmp.toRealPath().resolve("lnk"), home);
        Path users = Path.of(System.getProperty("user.home")).toRealPath();
        for (Path settingsOf : List.of(home, ws)) {
            for (Path m : List.of(home, home.getParent(), link, users, Path.of("/"))) {
                Files.deleteIfExists(home.resolve(".jharness/settings.json"));
                Files.deleteIfExists(ws.resolve(".jharness/settings.json"));
                mounts(settingsOf, m, other, m);
                Path log;
                try (Session s = open(
                        ws,
                        null,
                        "```js\nlet a; try { a = api.readFile('" + home + "/notes.txt') } catch (e) { a = e.message }\n"
                                + "a + ' ' + api.readFile('" + other
                                + "/guide.md') + JSON.stringify(api.readContext().mounts)\n```",
                        "done")) {
                    log = s.logPath();
                    List<String> said = notices(s);
                    assertEquals(1, said.size(), m + ": " + said);
                    assertTrue(said.getFirst().contains((m.equals(link) ? home : m).toString()), said.getFirst());
                    assertTrue(
                            said.getFirst().contains(m.getParent() == null ? "whole file system" : "home folder"),
                            said.getFirst());
                    withoutTheHome(s);
                    s.loop().turn("read", d -> {});
                    String got = replay.requests().get(1).messages().getLast().content();
                    assertTrue(got.contains("outside the workspace") && got.contains("GUIDE-TEXT"), got);
                    assertFalse(got.contains("HOME-TEXT"), got);
                }
                assertEquals(
                        1,
                        SessionLog.read(log).stream()
                                .filter(e -> e.get("type").asText().equals("session.log_notice")
                                        && e.path("notice").asText().contains("files.mounts"))
                                .count());
            }
        }
    }

    /** Nothing a session does brings it back, and /unmount takes it out of the settings. */
    @Test
    void itStaysOutForTheSession() throws Exception {
        mounts(home, home, other);
        SessionState.Resume again;
        try (Session s = open(ws, null, "one")) {
            assertEquals(1, notices(s).size());
            s.loop().turn("hi", d -> {});
            LinkedFilesSessionTest.reload(s);
            withoutTheHome(s);
            s.switchModel("b");
            withoutTheHome(s);
            s.clear();
            withoutTheHome(s);
            again = resume(s.bus().session());
        }
        try (Session s = open(ws, again, "two")) {
            assertEquals(1, notices(s).size(), "said at each start");
            withoutTheHome(s);
            var e = assertThrows(
                    IllegalArgumentException.class, () -> s.mounts().check(home.toString()));
            assertTrue(e.getMessage().contains("holds your home folder"), e.getMessage());
            assertTrue(s.mounts().remove(home.toString(), "user").contains("removed from ~/.jharness/settings.json"));
        }
        try (Session s = open(ws, null, "three")) {
            assertEquals(List.of(), notices(s));
            withoutTheHome(s);
        }
    }

    private SessionState.Resume resume(String session) throws Exception {
        return new SessionState.Resume(SessionState.find(home, ws, session), false);
    }

    /** Only a mount is refused: the home, or a folder above it, may be the workspace as before. */
    @Test
    void theHomeAsTheWorkspace() throws Exception {
        mounts(home, other);
        for (Path workspace : List.of(home, home.getParent())) {
            try (Session s = open(workspace, null, "```js\napi.readFile('" + home + "/notes.txt')\n```", "done")) {
                assertEquals(List.of(), notices(s));
                s.loop().turn("read", d -> {});
                String got = replay.requests().get(1).messages().getLast().content();
                assertTrue(got.contains("HOME-TEXT"), workspace + ": " + got);
            }
        }
    }

    /** A path that no link and no known name ties to the home: the disk says that it is the same folder. */
    @Test
    void theHomeShownAgainElsewhere() throws Exception {
        Path top = tmp.toRealPath();
        for (boolean known : new boolean[] {true, false}) {
            try (var second = new SecondPath(top, known)) {
                second.show();
                for (Path p : List.of(home, home.getParent())) {
                    assertTrue(MountStore.tooWide(second.of(p), home).contains("holds your home folder"), p.toString());
                }
                assertNull(MountStore.tooWide(second.of(other), home));
            }
        }
        assertNull(MountStore.tooWide(other, home));
        assertNull(MountStore.tooWide(home.resolve("src"), home));
        assertNull(MountStore.tooWide(top.resolve("up/hom"), home));
    }
}
