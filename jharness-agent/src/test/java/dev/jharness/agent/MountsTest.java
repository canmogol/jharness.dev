package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 082: read-only mounts added and removed during a session, by the user or after the user's yes. */
class MountsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    Path other;
    ReplayProvider replay;
    final List<Operation> asked = new ArrayList<>();
    Prompter.Answer answer = Prompter.Answer.ONCE;

    @org.junit.jupiter.api.BeforeEach
    void folders() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws"));
        other = Files.createDirectories(tmp.resolve("lgateway"));
        Files.writeString(other.resolve("README.md"), "AgentClinic\n");
    }

    private Session open(String settings, boolean trusted, String... replies) throws Exception {
        return Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> {
                            asked.add(op);
                            return answer;
                        })
                        .trusted(trusted),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    private String read() {
        return js("try { api.readFile('" + other.resolve("README.md") + "') } catch (e) { e.message }");
    }

    /** AC-01 to AC-04: /mount works at once, is saved in the project, told to the model; /unmount takes it back. */
    @Test
    void theUserMountsAndUnmounts() throws Exception {
        Path log;
        try (Session s = open("{}", true, read(), "no", read(), "yes", read(), "gone")) {
            Files.createDirectories(ws.resolve(".jharness"));
            Files.writeString(ws.resolve(".jharness/settings.json"), "{\"agent\":{\"maxSteps\":50}}");
            log = s.logPath();
            s.loop().turn("read it", d -> {});
            assertTrue(
                    resultOf(1).contains("is outside the workspace and every mount")
                            && resultOf(1).contains("api.requestMount"),
                    resultOf(1));
            MountStore m = s.mounts();
            assertEquals(MountStore.Scope.PROJECT, m.defaultScope());
            String said =
                    m.add(m.check(other.toString()), m.defaultScope(), "user").said();
            assertEquals("Mounted " + other.toRealPath() + " read-only, saved in .jharness/settings.json.", said);
            String saved = Files.readString(ws.resolve(".jharness/settings.json"));
            assertTrue(
                    saved.contains("\"maxSteps\" : 50")
                            && saved.contains(other.toRealPath().toString()),
                    "other settings kept: " + saved);
            assertEquals(List.of(new MountStore.Mount(other.toRealPath(), MountStore.Scope.PROJECT)), m.list());
            s.loop().turn("read it now", d -> {});
            assertTrue(resultOf(3).contains("AgentClinic"), "readable at once: " + resultOf(3));
            assertTrue(
                    replay.requests()
                            .get(2)
                            .messages()
                            .getLast()
                            .content()
                            .contains("[The user mounted " + other.toRealPath() + " read-only"),
                    "the model is told once: "
                            + replay.requests().get(2).messages().getLast().content());
            assertTrue(m.remove(other.toString(), "user").contains("removed from .jharness/settings.json"));
            assertFalse(Files.readString(ws.resolve(".jharness/settings.json"))
                    .contains(other.toRealPath().toString()));
            s.loop().turn("and now", d -> {});
            assertTrue(resultOf(5).contains("outside the workspace"), resultOf(5));
            assertTrue(m.list().isEmpty());
        }
        var changes = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("files.mount_changed"))
                .toList();
        assertEquals(
                List.of("added", "removed"),
                changes.stream().map(e -> e.get("change").asText()).toList());
        assertEquals("project", changes.getFirst().get("scope").asText());
    }

    /** AC-02: what can't be mounted. */
    @Test
    void checks() throws Exception {
        try (Session s = open("{}", true, "done")) {
            MountStore m = s.mounts();
            Files.writeString(tmp.resolve("file.txt"), "x");
            Files.createDirectories(ws.resolve("sub"));
            Files.createDirectories(home.resolve(".jharness/functions"));
            for (String[] c : new String[][] {
                {"relative/path", "absolute"},
                {tmp.resolve("missing").toString(), "not a folder"},
                {tmp.resolve("file.txt").toString(), "not a folder"},
                {"/", "whole file system"},
                {home.toString(), "home folder"},
                {tmp.toString(), "home folder"},
                {ws.resolve("sub").toString(), "in the workspace"},
                {home.resolve(".jharness/functions").toString(), "JHarness's own folder"},
                {"", "absolute path"}
            }) {
                var e = assertThrows(IllegalArgumentException.class, () -> m.check(c[0]), c[0]);
                assertTrue(e.getMessage().contains(c[1]), c[0] + ": " + e.getMessage());
            }
            assertEquals(other.toRealPath(), m.check(other + "/"));
        }
    }

    /** Spec 230: of a folder macOS shows at two paths, both are the same to a mount, and to the settings that hold it. */
    @Test
    void aFolderShownAtTwoPathsIsOneMount() throws Exception {
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(home.resolve(".ssh"));
        Files.createDirectories(ws.resolve("sub"));
        Path top = tmp.toRealPath();
        try (var second = new dev.jharness.events.SecondPath(top)) {
            second.show();
            java.util.function.Function<Path, Path> at = p -> second.of(top.resolve(tmp.relativize(p)));
            try (Session s = open("{}", true, "done")) {
                MountStore m = s.mounts();
                for (Object[] c : new Object[][] {
                    {at.apply(home), "holds your home folder"},
                    {second.volume(), "holds your home folder"},
                    {at.apply(home.resolve(".jharness")), "JHarness's own folder"},
                    {at.apply(home.resolve(".ssh")), "credential file or folder"},
                    {at.apply(ws), "in the workspace"},
                    {at.apply(ws.resolve("sub")), "in the workspace"}
                }) {
                    var e = assertThrows(IllegalArgumentException.class, () -> m.check(c[0].toString()), c[0] + "");
                    assertTrue(e.getMessage().contains((String) c[1]), c[0] + ": " + e.getMessage());
                }
                Path real = other.toRealPath();
                assertEquals(real, m.check(at.apply(other).toString()));
                m.add(real, MountStore.Scope.PROJECT, "user");
                assertTrue(m.remove(at.apply(other).toString(), "user").contains("removed from .jharness"));
                assertTrue(m.list().isEmpty());
                // A settings file that names it by the other path.
                Files.writeString(
                        ws.resolve(".jharness/settings.json"),
                        "{\"files\": {\"mounts\": [\"" + at.apply(other) + "\"]}}");
                m.add(real, MountStore.Scope.SESSION, "user");
                assertEquals(List.of(new MountStore.Mount(real, MountStore.Scope.PROJECT)), m.list());
                assertTrue(m.remove(real.toString(), "user").contains("removed from .jharness"));
            }
            Settings from = Settings.parse("{\"files\": {\"mounts\": [\"" + at.apply(other) + "\"]}}", "t");
            assertEquals(List.of(other.toRealPath()), from.files().mounts());
        }
    }

    /**
     * Spec 212 (D-248) AC-04: a folder in or holding JHarness's own folder is never mounted, where its link leads and in
     * another case too.
     */
    @Test
    void aJharnessFolderIsNeverMountedThroughALinkOrAnotherCase() throws Exception {
        Path target = Files.createDirectories(tmp.resolve("dotfiles/jh/functions"));
        Files.createSymbolicLink(home.resolve(".jharness"), target.getParent());
        Files.createDirectories(home.resolve(".JHARNESS"));
        try (Session s = open("{}", true, "done")) {
            MountStore m = s.mounts();
            for (String[] c : new String[][] {
                {target.getParent().toString(), "is in JHarness's own folder"},
                {target.toString(), "is in JHarness's own folder"},
                {tmp.resolve("dotfiles").toString(), "holds JHarness's own folder"},
                {home.resolve(".JHARNESS").toString(), "JHarness's own folder"}
            }) {
                var e = assertThrows(IllegalArgumentException.class, () -> m.check(c[0]), c[0]);
                assertTrue(e.getMessage().contains(c[1]), c[0] + ": " + e.getMessage());
            }
            assertEquals(other.toRealPath(), m.check(other.toString()));
        }
    }

    /** Spec 228: a credential folder of the home, or a folder in one, isn't mounted, in any spelling. */
    @Test
    void aCredentialFolderIsNeverMounted() throws Exception {
        Files.createDirectories(home.resolve(".ssh/keys"));
        Files.createDirectories(home.resolve("Library/Keychains/made-up"));
        Files.createDirectories(home.resolve("Library/Caches"));
        Files.createSymbolicLink(home.resolve("kc"), home.resolve("Library/Keychains"));
        try (Session s = open("{}", true, "done")) {
            MountStore m = s.mounts();
            for (String x : List.of(".ssh", ".ssh/keys", "Library/Keychains", "Library/Keychains/made-up", "kc")) {
                String p = home.resolve(x).toString();
                var e = assertThrows(IllegalArgumentException.class, () -> m.check(p), x);
                assertTrue(e.getMessage().contains("credential"), x + ": " + e.getMessage());
            }
            assertEquals(
                    home.resolve("Library/Caches").toRealPath(),
                    m.check(home.resolve("Library/Caches").toString()));
        }
    }

    /** AC-02: an untrusted project mounts for the session by default, or in the user's settings; never in its own. */
    @Test
    void untrustedProjects() throws Exception {
        try (Session s = open("{}", false, "done")) {
            MountStore m = s.mounts();
            assertEquals(MountStore.Scope.SESSION, m.defaultScope());
            assertThrows(
                    IllegalArgumentException.class,
                    () -> m.add(m.check(other.toString()), MountStore.Scope.PROJECT, "user"));
            assertEquals(
                    "Mounted " + other.toRealPath() + " read-only for this session.",
                    m.add(m.check(other.toString()), MountStore.Scope.SESSION, "user")
                            .said());
            assertFalse(Files.exists(ws.resolve(".jharness/settings.json")));
            m.remove(other.toString(), "user");
            m.add(m.check(other.toString()), MountStore.Scope.USER, "user");
            assertTrue(Files.readString(home.resolve(".jharness/settings.json"))
                    .contains(other.toRealPath().toString()));
            assertEquals(MountStore.Scope.USER, m.list().getFirst().scope());
        }
    }

    /** AC-05: api.requestMount always asks, then the folder is readable in the next block; bad requests never ask; no means no. */
    @Test
    void theModelAsks() throws Exception {
        try (Session s = open(
                "{\"permissions\":{\"mode\":\"auto\"}}",
                true,
                js(
                        "const out = [];\nfor (const q of [{path: 'rel'}, {path: '" + other + "'}, {path: '" + other
                                + "', reason: 'x', extra: 1}]) {\n"
                                + "  try { api.requestMount(q); out.push('ok'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')"),
                js("JSON.parse(api.requestMount({path: '" + other
                        + "', reason: 'The README you asked about is there.'})).result"),
                read(),
                js("try { api.requestMount({path: '" + other + "', reason: 'again'}) } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("read lgateway's README", d -> {});
            String bad = resultOf(1);
            assertTrue(bad.contains("\"reason\" says why") && bad.contains("unknown field \"extra\""), bad);
            assertEquals(1, asked.size(), "only the good request asked");
            Operation q = asked.getFirst();
            assertEquals(Operation.Kind.CONFIG, q.kind(), "auto mode still asks");
            assertEquals("mount " + other.toRealPath() + " read-only (saved in .jharness/settings.json)", q.summary());
            assertTrue(q.detail().path("text").asText().contains("The README you asked about is there."));
            assertTrue(resultOf(2).contains("Mounted " + other.toRealPath()), resultOf(2));
            assertTrue(resultOf(3).contains("AgentClinic"), resultOf(3));
            assertTrue(resultOf(4).contains("already mounted"), resultOf(4));
        }
        answer = Prompter.Answer.DENY;
        asked.clear();
        try (Session s = open(
                "{}",
                true,
                js("try { api.requestMount({path: '" + other + "', reason: 'need it'}) } catch (e) { e.message }"),
                "done")) {
            s.loop().turn("go", d -> {});
            assertTrue(resultOf(1).contains("denied by the user"), resultOf(1));
            assertTrue(s.mounts().list().isEmpty());
        }
    }

    /** Spec 230: a path that starts with a name the system reserves at the top of the disk is no mount, in any of three ways. */
    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs(org.junit.jupiter.api.condition.OS.MAC)
    void aPathThatStartsWithAReservedNameIsNoMount() throws Exception {
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(home.resolve(".aws"));
        List<Path> all = new ArrayList<>(List.of(Path.of("/.nofollow"), Path.of("/.vol")));
        for (Path p : List.of(home, home.resolve(".jharness"), home.resolve(".aws"), other)) {
            all.addAll(dev.jharness.events.OtherNames.of(p.toRealPath()));
        }
        for (Path p : all) {
            String js = js("try { api.requestMount({path: '" + p + "', reason: 'to read'}) } catch (e) { 'refused' }");
            try (Session s = open("{}", true, js, "done")) {
                assertThrows(IllegalArgumentException.class, () -> s.mounts().check(p.toString()), p + "");
                s.loop().turn("mount it", d -> {});
                assertTrue(resultOf(1).contains("refused"), p + ": " + resultOf(1));
                assertTrue(s.mounts().list().isEmpty(), p + "");
            }
            assertThrows(
                    dev.jharness.config.ConfigException.class,
                    () -> Settings.parse("{\"files\": {\"mounts\": [\"" + p + "\"]}}", "t"),
                    p + "");
        }
    }
}
