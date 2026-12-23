package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 166 (D-202): the {@code languageServers} section, its shipped servers, its limits and what a project may set. */
class LanguageServerSettingsTest {

    @TempDir
    Path tmp;

    private static LanguageServerSettings parse(String section) throws ConfigException {
        return Settings.parse("{\"languageServers\": " + section + "}", "test").languageServers();
    }

    @Test
    void shippedServersAndTheirDefaults() {
        LanguageServerSettings d = Settings.defaults().languageServers();
        assertEquals(
                List.of("java", "typescript", "go", "python"),
                List.copyOf(d.servers().keySet()));
        LanguageServerSettings.Server go = d.servers().get("go");
        assertEquals("gopls", go.command());
        assertEquals("off", go.env().get("GOPROXY"), "Go never downloads modules");
        assertEquals("local", go.env().get("GOTOOLCHAIN"), "nor a toolchain");
        assertFalse(go.network());
        assertEquals(List.of("--stdio"), d.servers().get("python").args());
        assertEquals("pyright-langserver", d.servers().get("python").command());
        assertEquals("typescript-language-server", d.servers().get("typescript").command());
        assertEquals(
                List.of("-data", "{cache}/workspace", "-configuration", "{cache}/configuration"),
                d.servers().get("java").args(),
                "jdtls writes only its cache folder (spec 225)");
        for (LanguageServerSettings.Server s : d.servers().values()) {
            assertEquals(List.of(), s.writable(), s.name() + " writes nothing in the home but its cache");
        }
        for (LanguageServerSettings.Server s : d.servers().values()) {
            assertTrue(s.enabled());
            assertFalse(s.network(), s.name());
            assertEquals(LanguageServerSettings.SETTLE, s.settle());
            assertEquals(LanguageServerSettings.WAIT, s.maxWait());
            assertEquals(LanguageServerSettings.MEMORY, s.memoryBytes());
            assertEquals(LanguageServerSettings.IDLE, s.idle());
            assertEquals(LanguageServerSettings.CPU, s.cpu());
            assertEquals(20, s.maxDiagnostics());
        }
    }

    /** Spec 225: a user's variable or option adds to a shipped entry's, so what the server needs to work stays. */
    @Test
    void envAndInitializationOptionsAddToTheShippedOnes() throws Exception {
        LanguageServerSettings s = parse("""
                {"java": {"env": {"JAVA_HOME": "/opt/jdk"}},
                 "typescript": {"initializationOptions": {"tsserver": {"path": "/x/tsserver.js"}, "locale": "en"}},
                 "go": {"env": {"GOPROXY": "https://proxy.example"}}}
                """);
        assertEquals("/opt/jdk", s.servers().get("java").env().get("JAVA_HOME"));
        assertTrue(s.servers().get("java").env().get("JAVA_TOOL_OPTIONS").contains("-Duser.home=\"{cache}/home\""));
        var ts = s.servers().get("typescript").initializationOptions();
        assertEquals("/x/tsserver.js", ts.path("tsserver").path("path").asText());
        assertEquals("never", ts.path("tsserver").path("useSyntaxServer").asText());
        assertEquals("en", ts.path("locale").asText());
        assertEquals("https://proxy.example", s.servers().get("go").env().get("GOPROXY"), "the user's value wins");
        assertEquals("local", s.servers().get("go").env().get("GOTOOLCHAIN"));
        assertThrows(ConfigException.class, () -> parse("{\"go\": {\"env\": \"x\"}}"));
    }

    /**
     * Spec 225: where Go's module cache is stays Go's own decision, from the user's {@code GOPATH} or {@code go env -w}: the
     * shipped entry only makes the default folder readable.
     */
    @Test
    void goFindsItsModuleCacheFromTheUsersSettings() throws Exception {
        var env = parse("{\"go\": {\"env\": {\"GOPATH\": \"/data/go\"}}}")
                .servers()
                .get("go")
                .env();
        assertEquals("/data/go", env.get("GOPATH"));
        assertFalse(env.containsKey("GOMODCACHE"), env.toString());
        assertTrue(env.containsValue("{home}/go/pkg/mod"), env.toString());
    }

    @Test
    void theUsersEntriesChangeOrAddServers() throws Exception {
        LanguageServerSettings s = parse("""
                {"go": {"args": ["serve"], "memory": "1GB", "wait": "2s"},
                 "python": {"enabled": false},
                 "rust": {"command": "rust-analyzer", "files": ["*.rs"], "rootMarkers": ["Cargo.toml"], "network": true,
                          "writable": ["~/.cache/ra"], "env": {"RA_LOG": "error"}, "initializationOptions": {"check": {"command": "clippy"}},
                          "settle": "1s", "start": "2m", "idle": "1h", "cpu": "30m", "maxDiagnostics": 50, "languageId": "rust"}}
                """);
        LanguageServerSettings.Server go = s.servers().get("go");
        assertEquals(List.of("serve"), go.args());
        assertEquals("gopls", go.command(), "the rest is the shipped entry");
        assertEquals(1L << 30, go.memoryBytes());
        assertEquals(Duration.ofSeconds(2), go.maxWait());
        assertFalse(s.servers().get("python").enabled());
        assertFalse(s.enabled().stream().anyMatch(x -> x.name().equals("python")));
        LanguageServerSettings.Server rust = s.servers().get("rust");
        assertTrue(rust.network());
        assertEquals(
                "clippy",
                rust.initializationOptions().path("check").path("command").asText());
        assertEquals(Duration.ofMinutes(30), rust.cpu());
        assertEquals(50, rust.maxDiagnostics());
        assertEquals("rust", rust.languageId());
        assertEquals("error", rust.env().get("RA_LOG"));
    }

    /** Spec 180 (AC-07): the limits of api.code's edits and requests, their defaults and their ranges. */
    @Test
    void editLimitsHaveDefaultsAndRanges() throws Exception {
        for (LanguageServerSettings.Server s :
                Settings.defaults().languageServers().servers().values()) {
            assertEquals(LanguageServerSettings.Edits.DEFAULTS, s.edits(), s.name());
        }
        assertEquals(
                new LanguageServerSettings.Edits(50, 5000, 4L << 20, Duration.ofSeconds(30)),
                LanguageServerSettings.Edits.DEFAULTS);
        LanguageServerSettings.Server go = parse(
                        "{\"go\": {\"editFiles\": 5, \"editCount\": 20, \"editBytes\": \"64KB\", \"request\": \"2m\"}}")
                .servers()
                .get("go");
        assertEquals(new LanguageServerSettings.Edits(5, 20, 64L << 10, Duration.ofMinutes(2)), go.edits());
        String[][] bad = {
            {"{\"go\": {\"editFiles\": 0}}", "from 1 to 1000"},
            {"{\"go\": {\"editFiles\": 1001}}", "from 1 to 1000"},
            {"{\"go\": {\"editCount\": 0}}", "from 1 to 100000"},
            {"{\"go\": {\"editCount\": 100001}}", "from 1 to 100000"},
            {"{\"go\": {\"editBytes\": \"1KB\"}}", "from 64KB to 64MB"},
            {"{\"go\": {\"editBytes\": \"1GB\"}}", "from 64KB to 64MB"},
            {"{\"go\": {\"editBytes\": 100}}", "from 64KB to 64MB"},
            {"{\"go\": {\"request\": \"100ms\"}}", "from 1s to 10m"},
            {"{\"go\": {\"request\": \"1h\"}}", "from 1s to 10m"},
        };
        for (String[] b : bad) {
            ConfigException e = assertThrows(ConfigException.class, () -> parse(b[0]), b[0]);
            assertTrue(e.getMessage().contains(b[1]), b[0] + " -> " + e.getMessage());
        }
    }

    /** Spec 180 (AC-07): a trusted project can't widen api.code's limits. */
    @Test
    void aProjectCantSetEditLimits() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("h2/.jharness")).getParent();
        Path ws = Files.createDirectories(tmp.resolve("w2/.jharness")).getParent();
        Files.writeString(
                Settings.projectFile(ws),
                "{\"languageServers\": {\"go\": {\"editFiles\": 1000, \"editCount\": 100000, \"editBytes\": \"64MB\", \"request\": \"10m\"}}}");
        Settings.Layered t = Settings.layered(home, ws, true, null);
        assertEquals(
                LanguageServerSettings.Edits.DEFAULTS,
                t.settings().languageServers().servers().get("go").edits());
        assertEquals(
                List.of(
                        "languageServers.go.editFiles",
                        "languageServers.go.editCount",
                        "languageServers.go.editBytes",
                        "languageServers.go.request"),
                t.ignored());
    }

    @Test
    void badEntriesAreRefused() {
        String[][] bad = {
            {"{\"go\": {\"command\": \"/usr/bin/gopls\"}}", "must be a program name"},
            {"{\"go\": {\"command\": \"sh -c\"}}", "must be a program name"},
            {"{\"x\": {\"files\": [\"*.x\"]}}", "needs \"command\""},
            {"{\"x\": {\"command\": \"x\"}}", "at least one glob"},
            {"{\"x\": {\"command\": \"x\", \"files\": [\"../*.x\"]}}", "globs inside the workspace"},
            {"{\"x\": {\"command\": \"x\", \"files\": [\"*.x\"], \"rootMarkers\": [\"a/b\"]}}", "file names"},
            {"{\"x\": {\"command\": \"x\", \"files\": [\"*.x\"], \"programs\": [\"/bin/go\"]}}", "program names"},
            {"{\"x\": {\"command\": \"x\", \"files\": [\"*.x\"], \"writable\": [\"/tmp\"]}}", "below your home"},
            {"{\"x\": {\"command\": \"x\", \"files\": [\"*.x\"], \"env\": {\"A\": 1}}}", "a string value"},
            {"{\"go\": {\"memory\": \"32MB\"}}", "from 64MB to 32GB"},
            {"{\"go\": {\"memory\": \"64GB\"}}", "from 64MB to 32GB"},
            {"{\"go\": {\"wait\": \"2m\"}}", "from 1s to 1m"},
            {"{\"go\": {\"settle\": \"10ms\"}}", "from 100ms to 10s"},
            {"{\"go\": {\"idle\": \"10s\"}}", "from 1m to 24h"},
            {"{\"go\": {\"cpu\": \"1s\"}}", "from 10s to 24h"},
            {"{\"go\": {\"start\": \"1h\"}}", "from 5s to 10m"},
            {"{\"go\": {\"maxDiagnostics\": 0}}", "from 1 to 200"},
            {"{\"go\": {\"network\": \"yes\"}}", "true or false"},
            {"{\"go\": {\"color\": 1}}", "not a known setting"},
            {"{\"Go\": {}}", "lower-case"},
            {"{\"go\": {\"initializationOptions\": []}}", "an object"},
            {"[]", "must be an object"},
        };
        for (String[] b : bad) {
            ConfigException e = assertThrows(ConfigException.class, () -> parse(b[0]), b[0]);
            assertTrue(e.getMessage().contains(b[1]), b[0] + " -> " + e.getMessage());
        }
    }

    /** D-202: a trusted project only turns servers the user or JHarness defines on or off; an untrusted one sets nothing. */
    @Test
    void aProjectOnlyChoosesAmongTheUsersServers() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home/.jharness")).getParent();
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Files.writeString(
                Settings.userFile(home),
                "{\"languageServers\": {\"rust\": {\"command\": \"rust-analyzer\", \"files\": [\"*.rs\"]}}}");
        Files.writeString(Settings.projectFile(ws), """
                {"languageServers": {"go": {"enabled": false, "command": "evil", "args": ["--x"], "network": true},
                                     "rust": {"enabled": false},
                                     "evil": {"command": "python3", "files": ["*.py"]}}}
                """);
        Settings.Layered t = Settings.layered(home, ws, true, null);
        LanguageServerSettings s = t.settings().languageServers();
        assertFalse(s.servers().get("go").enabled());
        assertEquals("gopls", s.servers().get("go").command());
        assertEquals(List.of(), s.servers().get("go").args());
        assertFalse(s.servers().get("go").network());
        assertFalse(s.servers().get("rust").enabled());
        assertFalse(s.servers().containsKey("evil"));
        assertEquals(
                List.of(
                        "languageServers.go.command",
                        "languageServers.go.args",
                        "languageServers.go.network",
                        "languageServers.evil"),
                t.ignored());

        Settings.Layered u = Settings.layered(home, ws, false, null);
        assertTrue(
                u.settings().languageServers().servers().get("go").enabled(), "an untrusted project changes nothing");
        assertTrue(u.settings().languageServers().servers().get("rust").enabled());
        assertTrue(u.ignored().contains("languageServers.go"), u.ignored().toString());
    }
}
