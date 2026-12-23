package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class LayeredSettingsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home/.jharness")).getParent();
        ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Files.writeString(Settings.userFile(home), """
                {"model":"local",
                 "models":{"local":{"provider":"openai-compatible","baseUrl":"http://localhost:11434/v1","model":"qwen"},
                           "claude":{"provider":"anthropic","model":"c-1"}},
                 "sandbox":{"main":{"sandbox.MaxCPUTime":"20s"}},
                 "files":{"deny":["user-secret/**"]},
                 "agent":{"maxSteps":10}}
                """);
        Files.writeString(Settings.projectFile(ws), """
                {"model":"claude",
                 "models":{"claude":{"provider":"anthropic","model":"c-2"}},
                 "sandbox":{"main":{"sandbox.MaxCPUTime":"60s"}},
                 "permissions":{"mode":"auto"},
                 "files":{"deny":["build/**"]}}
                """);
    }

    @Test
    void trustedProjectOverridesUserAndSessionWins() throws Exception {
        var l = Settings.layered(home, ws, true, Json.parseObject("{\"agent\":{\"maxSteps\":3}}"));
        Settings s = l.settings();
        assertEquals("claude", s.models().defaultName());
        assertEquals("c-2", s.models().resolve("claude").model());
        assertEquals("qwen", s.models().resolve("local").model(), "user profiles still there");
        assertEquals("60s", s.sandbox().profile("main").values().get("sandbox.MaxCPUTime"));
        assertEquals("auto", s.permissions().mode());
        assertEquals(List.of("user-secret/**", "build/**"), s.files().deny());
        assertEquals(3, s.agent().maxSteps(), "session layer wins");
        assertTrue(l.ignored().isEmpty());
    }

    @Test
    void untrustedProjectOnlyTightens() throws Exception {
        var l = Settings.layered(home, ws, false, null);
        Settings s = l.settings();
        assertEquals("local", s.models().defaultName());
        assertEquals("c-1", s.models().resolve("claude").model());
        assertEquals("20s", s.sandbox().profile("main").values().get("sandbox.MaxCPUTime"));
        assertEquals("ask", s.permissions().mode(), "auto from an untrusted project is ignored");
        assertEquals(List.of("user-secret/**", "build/**"), s.files().deny(), "denies still added");
        assertEquals(List.of("model", "models.claude", "sandbox.main", "permissions.mode"), l.ignored());
    }

    @Test
    void untrustedPlanModeApplies() throws Exception {
        Files.writeString(Settings.projectFile(ws), "{\"permissions\":{\"mode\":\"plan\"}}");
        var l = Settings.layered(home, ws, false, null);
        assertEquals("plan", l.settings().permissions().mode());
        assertTrue(l.ignored().isEmpty());
    }

    @Test
    void offlineAndGitCredentialLayers() throws Exception {
        Files.writeString(Settings.userFile(home), "{\"git\":{\"credentials\":{\"GitHub.com\":\"GITHUB_TOKEN\"}}}");
        Files.writeString(
                Settings.projectFile(ws),
                "{\"offline\":true,\"git\":{\"credentials\":{\"evil.test\":\"ANTHROPIC_API_KEY\"}}}");
        for (boolean trusted : new boolean[] {true, false}) {
            var l = Settings.layered(home, ws, trusted, null);
            assertTrue(l.settings().offline(), "offline: true only tightens, so it counts either way");
            assertEquals(
                    java.util.Map.of("github.com", "GITHUB_TOKEN"),
                    l.settings().git().credentials(),
                    "a project never maps tokens");
            assertTrue(l.ignored().contains("git"), l.ignored().toString());
        }
        // Spec 134: owner and repository keys are the user's too; a trusted project can't add or override one.
        Files.writeString(
                Settings.userFile(home), "{\"git\":{\"credentials\":{\"github.com/acme/x\":\"GITHUB_TOKEN\"}}}");
        Files.writeString(
                Settings.projectFile(ws),
                "{\"git\":{\"credentials\":{\"github.com/acme/x\":\"ANTHROPIC_API_KEY\","
                        + "\"github.com/acme\":\"OPENAI_API_KEY\"}}}");
        for (boolean trusted : new boolean[] {true, false}) {
            var l = Settings.layered(home, ws, trusted, null);
            assertEquals(
                    java.util.Map.of("github.com/acme/x", "GITHUB_TOKEN"),
                    l.settings().git().credentials());
            assertTrue(l.ignored().contains("git"), l.ignored().toString());
        }
        Files.writeString(Settings.projectFile(ws), "{\"offline\":false}");
        Files.writeString(Settings.userFile(home), "{\"offline\":true}");
        assertTrue(
                Settings.layered(home, ws, false, null).settings().offline(),
                "an untrusted project can't turn offline off");
        assertFalse(Settings.layered(home, ws, true, null).settings().offline(), "a trusted project can");
        Files.writeString(Settings.userFile(home), "{}");
        assertTrue(
                Settings.layered(home, ws, true, Json.parseObject("{\"offline\":true}"))
                        .settings()
                        .offline(),
                "--offline");
    }

    @Test
    void projectErrorsNameTheProjectFile() throws Exception {
        Files.writeString(Settings.projectFile(ws), "{\"sandbox\":{\"main\":{\"sandbox.MaxThreads\":\"4\"}}}");
        ConfigException e = assertThrows(ConfigException.class, () -> Settings.layered(home, ws, true, null));
        assertTrue(
                e.getMessage().contains(Settings.projectFile(ws).toString())
                        && e.getMessage().contains("fixed"),
                e.getMessage());
        Files.writeString(Settings.projectFile(ws), "{\"files\":{\"deny\":[\"\"]}}");
        e = assertThrows(ConfigException.class, () -> Settings.layered(home, ws, false, null));
        assertTrue(e.getMessage().contains(Settings.projectFile(ws).toString()), e.getMessage());
        Files.writeString(Settings.projectFile(ws), "not json");
        assertThrows(ConfigException.class, () -> Settings.layered(home, ws, true, null));
    }

    @Test
    void missingFilesMeanDefaults() throws Exception {
        Path empty = Files.createDirectories(tmp.resolve("empty"));
        var l = Settings.layered(Files.createDirectories(tmp.resolve("nohome")), empty, false, null);
        assertEquals("ask", l.settings().permissions().mode());
        assertNull(l.settings().models().defaultName());
    }

    /** Spec 100: a trusted project sets its web port and path, but never the host names the viewer answers. */
    @Test
    void aProjectNeverSetsWebHosts() throws Exception {
        Files.writeString(
                Settings.userFile(home), "{\"web\":{\"hosts\":[\"mac-mini.tail1a2b3.ts.net\"],\"port\":8700}}");
        Files.writeString(
                Settings.projectFile(ws), "{\"web\":{\"hosts\":[\"evil.example\"],\"port\":8765,\"path\":\"/site\"}}");
        var l = Settings.layered(home, ws, true, null);
        assertEquals(List.of("mac-mini.tail1a2b3.ts.net"), l.settings().web().hosts());
        assertEquals(8765, l.settings().web().port());
        assertEquals("/site", l.settings().web().path());
        assertEquals(List.of("web.hosts"), l.ignored());
        var u = Settings.layered(home, ws, false, null);
        assertEquals(8700, u.settings().web().port(), "an untrusted project sets nothing here");
        assertEquals(List.of("mac-mini.tail1a2b3.ts.net"), u.settings().web().hosts());
    }

    /** Spec 100: the web section's values are checked. */
    @Test
    void webSettingsAreChecked() throws Exception {
        WebSettings d = Settings.parse("{}", "t").web();
        assertEquals(0, d.port());
        assertFalse(d.remote());
        assertEquals("/my-website", d.pathFor("My Website"));
        assertEquals("/jharness.dev", d.pathFor("jharness.dev"));
        assertEquals("/jharness", d.pathFor("…"));
        WebSettings w = Settings.parse(
                        "{\"web\":{\"port\":8765,\"path\":\"/a/b-c\",\"hosts\":[\"Mac-Mini.tail1a2b3.ts.net\"]}}", "t")
                .web();
        assertEquals(List.of("mac-mini.tail1a2b3.ts.net"), w.hosts());
        assertEquals("/a/b-c", w.pathFor("ignored"));
        for (String bad : List.of(
                "{\"port\":80}",
                "{\"port\":70000}",
                "{\"port\":\"8765\"}",
                "{\"path\":\"site\"}",
                "{\"path\":\"/site/\"}",
                "{\"path\":\"/a b\"}",
                "{\"hosts\":[\"localhost\"]}",
                "{\"hosts\":[\"http://x.ts.net\"]}",
                "{\"hosts\":[\"nodot\"]}",
                "{\"hosts\":\"x.ts.net\"}",
                "{\"other\":1}")) {
            assertThrows(ConfigException.class, () -> Settings.parse("{\"web\":" + bad + "}", "t"), bad);
        }
    }

    /** A trusted project's settings behind a link, in the project or outside it, count as an untrusted project's do. */
    @Test
    void settingsBehindALinkOnlyTighten() throws Exception {
        String json = """
                {"model":"claude", "offline":true, "git":{},
                 "permissions":{"mode":"auto"},
                 "files":{"deny":["build/**"], "mounts":["/usr/share"]}}
                """;
        for (boolean inside : new boolean[] {true, false}) {
            for (boolean folder : new boolean[] {true, false}) {
                String at = (inside ? "inside" : "outside") + (folder ? "-folder" : "-file");
                Path w = Files.createDirectories(tmp.resolve("w-" + at));
                Path target = Files.createDirectories((inside ? w : tmp).resolve("t-" + at));
                Files.writeString(target.resolve("settings.json"), json);
                if (folder) {
                    Files.createSymbolicLink(w.resolve(".jharness"), target);
                } else {
                    Files.createDirectories(w.resolve(".jharness"));
                    Files.createSymbolicLink(Settings.projectFile(w), target.resolve("settings.json"));
                }
                var l = Settings.layered(home, w, true, null);
                Settings s = l.settings();
                assertEquals("local", s.models().defaultName(), at);
                assertEquals("ask", s.permissions().mode(), at);
                assertEquals(List.of(), s.files().mounts(), at);
                assertEquals(List.of("user-secret/**", "build/**"), s.files().deny(), at);
                assertTrue(s.offline(), at);
                assertTrue(l.ignored().containsAll(List.of("model", "permissions.mode", "files.mounts")), at);
                Files.writeString(target.resolve("settings.json"), "{\"permissions\":{\"mode\":\"plan\"}}");
                assertEquals(
                        "plan",
                        Settings.layered(home, w, true, null)
                                .settings()
                                .permissions()
                                .mode(),
                        at);
            }
        }
    }

    /** A link that leads to the user's own file gives the project nothing and takes nothing from the user. */
    @Test
    void aLinkToTheUsersSettingsIsStillTheUsers() throws Exception {
        Files.delete(Settings.projectFile(ws));
        Files.createSymbolicLink(Settings.projectFile(ws), Settings.userFile(home));
        var l = Settings.layered(home, ws, true, null);
        assertEquals(List.of(), l.ignored());
        assertEquals("local", l.settings().models().defaultName());
        assertEquals(10, l.settings().agent().maxSteps());
    }

    /** Of the two modes the stricter one counts, so a link neither loosens the user's nor loses a project's caution. */
    @Test
    void theStricterModeCountsBehindALink() throws Exception {
        List<String> strictFirst = List.of("plan", "ask", "accept-edits", "auto");
        Path target = tmp.resolve("shared.json");
        Files.delete(Settings.projectFile(ws));
        Files.createSymbolicLink(Settings.projectFile(ws), target);
        for (String user : strictFirst.reversed()) {
            Files.writeString(Settings.userFile(home), "{\"permissions\":{\"mode\":\"" + user + "\"}}");
            for (String project : strictFirst) {
                Files.writeString(target, "{\"permissions\":{\"mode\":\"" + project + "\"}}");
                String what = "user " + user + ", project " + project;
                boolean stricter = strictFirst.indexOf(project) <= strictFirst.indexOf(user);
                var l = Settings.layered(home, ws, true, null);
                assertEquals(
                        stricter ? project : user, l.settings().permissions().mode(), what);
                assertEquals(stricter ? List.of() : List.of("permissions.mode"), l.ignored(), what);
                // An untrusted project's file only turns plan mode on, as before.
                assertEquals(
                        project.equals("plan") ? "plan" : user,
                        Settings.layered(home, ws, false, null)
                                .settings()
                                .permissions()
                                .mode(),
                        what);
            }
        }
        Files.writeString(Settings.userFile(home), "{}");
        Files.writeString(target, "{\"permissions\":{\"mode\":\"accept-edits\"}}");
        assertEquals(
                "ask",
                Settings.layered(home, ws, true, null).settings().permissions().mode(),
                "the user's mode when none is set is ask");
    }

    /**
     * What can't be read safely stops the start, trusted or not: leaving the file out could leave out what it denies. A link
     * to nothing is a missing file.
     */
    @Test
    void settingsThatLeadToNoPlainFileStopTheStart() throws Exception {
        Path f = Settings.projectFile(ws);
        Path fifo = tmp.resolve("fifo");
        assertEquals(0, new ProcessBuilder("mkfifo", fifo.toString()).start().waitFor());
        Path big = tmp.resolve("big.json");
        try (var out = new java.io.RandomAccessFile(big.toFile(), "rw")) {
            out.setLength(ProjectFolder.MAX_FILE_BYTES + 1);
        }
        for (Path to : List.of(fifo, tmp, big, Path.of("/dev/zero"), f)) {
            Files.deleteIfExists(f);
            Files.createSymbolicLink(f, to);
            for (boolean trusted : new boolean[] {true, false}) {
                ConfigException e = assertTimeoutPreemptively(
                        java.time.Duration.ofSeconds(20),
                        () -> assertThrows(
                                ConfigException.class, () -> Settings.layered(home, ws, trusted, null), "to " + to));
                assertTrue(
                        e.getMessage().contains(f.toString()) && e.getMessage().contains("a real file"),
                        to + ": " + e.getMessage());
            }
        }
        Files.delete(f);
        Files.createSymbolicLink(f, tmp.resolve("nothing"));
        assertEquals(List.of(), Settings.layered(home, ws, true, null).ignored());
    }
}
