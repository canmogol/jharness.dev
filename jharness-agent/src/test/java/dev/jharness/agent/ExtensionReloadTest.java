package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 175 (D-211), AC-03 and AC-04: which extensions pick up changes by themselves, and what {@code /extensions reload}
 * does with the rest: commands live, hooks named for a restart, tools, MCP servers and instruction files read again on the
 * reload thread, after the main turn when one runs.
 */
class ExtensionReloadTest {

    @TempDir
    Path tmp;

    ReplayProvider replay;

    interface During {
        void run(Session s) throws Exception;
    }

    Path home() throws Exception {
        return Files.createDirectories(tmp.resolve("home"));
    }

    Path ws() throws Exception {
        return Files.createDirectories(tmp.resolve("ws"));
    }

    List<JsonNode> session(boolean trusted, During during) throws Exception {
        Path log;
        try (Session s = Session.open(
                home(),
                ws(),
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(trusted),
                (bus, tc) -> replay = ReplayProvider.ofReplies(List.of("one", "two", "three"), bus, tc))) {
            during.run(s);
            assertTrue(s.awaitReload(Duration.ofSeconds(90)));
            log = s.logPath();
        }
        return SessionLog.read(log);
    }

    static List<JsonNode> of(List<JsonNode> events, String type) {
        return events.stream().filter(e -> e.get("type").asText().equals(type)).toList();
    }

    static List<String> what(List<ExtensionChange> cs) {
        return cs.stream().map(c -> c.kind() + ":" + c.name() + ":" + c.what()).toList();
    }

    static List<String> changes(JsonNode reloaded) {
        List<String> out = new java.util.ArrayList<>();
        reloaded.get("changes")
                .forEach(c -> out.add(c.get("kind").asText() + ":"
                        + c.get("name").asText() + ":" + c.get("what").asText()));
        return out;
    }

    @Test
    void aCommandAddedByHandWorksWithoutAReload() throws Exception {
        session(false, s -> {
            assertTrue(s.commands().commands().isEmpty());
            Path d = Files.createDirectories(home().resolve(".jharness/commands"));
            Files.writeString(d.resolve("ship.md"), "Ship it: $ARGUMENTS\n");
            assertTrue(s.commands().commands().containsKey("ship"), "read again since the folder changed");
            assertTrue(s.extensions("commands").rows().stream()
                    .anyMatch(r -> r.getFirst().equals("/c-ship")));
        });
    }

    @Test
    void hooksAreNamedForARestartAndNotLoaded() throws Exception {
        List<JsonNode> events = session(false, s -> {
            assertEquals(List.of(), s.extensionChanges("hooks"));
            Path d = Files.createDirectories(home().resolve(".jharness/hooks"));
            Files.writeString(d.resolve("guard.js"), "function preTool(c) { return null; }\n");
            assertEquals(List.of("hooks:guard:start-only"), what(s.extensionChanges("hooks")));
            assertEquals(
                    "Hook guard (user) changed since start; hooks load only at start, so restart jharness to use it.",
                    s.extensionChanges("hooks").getFirst().pending());
            Session.Reload r = s.reloadExtensions("terminal");
            assertFalse(r.waits());
            assertEquals(List.of("hooks:guard:start-only"), what(r.now()));
            assertTrue(s.extensions("hooks").rows().isEmpty(), "still not loaded");
        });
        assertEquals(1, of(events, "hooks.loaded").size(), "hooks loaded once, at start");
    }

    @Test
    void toolDefinitionsAreReadAgainAndTheNextPromptListsThem() throws Exception {
        List<JsonNode> events = session(false, s -> {
            Path tools = home().resolve(".jharness/tools");
            assertTrue(Files.exists(tools.resolve("gofmt.json")), "seeded");
            assertEquals(List.of(), s.extensionChanges("tools"));
            Files.delete(tools.resolve("gofmt.json"));
            String go = Files.readString(tools.resolve("go.json"));
            Files.writeString(
                    tools.resolve("go.json"),
                    go.replaceFirst("\"description\": \"[^\"]*\"", "\"description\": \"Go, edited\""));
            assertEquals(List.of("tools:go:changed", "tools:gofmt:removed"), what(s.extensionChanges("tools")));
            assertFalse(s.reloadExtensions("terminal").waits());
            assertTrue(s.awaitReload(Duration.ofSeconds(60)));
            assertEquals(List.of(), s.extensionChanges("tools"), "loaded now");
            s.turn("hi", d -> {});
        });
        JsonNode reloaded = of(events, "extensions.reloaded").getFirst();
        assertEquals(List.of("tools:go:changed", "tools:gofmt:removed"), changes(reloaded));
        assertTrue(reloaded.get("prompt").asBoolean(), "the tools text changed");
        assertFalse(replay.requests().getLast().system().contains("gofmt"), "the next request's prompt has no gofmt");
    }

    @Test
    void aProjectToolNotConfirmedKeepsEveryToolAsItIs() throws Exception {
        ws();
        Path log;
        try (Session s = Session.open(
                home(),
                ws(),
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE)
                        .trusted(true)
                        .projectTools(true),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("one"), bus, tc))) {
            Path d = Files.createDirectories(ws().resolve(".jharness/tools"));
            Files.copy(home().resolve(".jharness/tools/gofmt.json"), d.resolve("fmt.json"));
            assertEquals(List.of("tools:fmt:unconfirmed"), what(s.extensionChanges("tools")));
            Files.delete(home().resolve(".jharness/tools/gofmt.json"));
            s.reloadExtensions("terminal");
            assertTrue(s.awaitReload(Duration.ofSeconds(60)));
            log = s.logPath();
        }
        JsonNode reloaded = of(SessionLog.read(log), "extensions.reloaded").getFirst();
        assertEquals(List.of("tools:fmt:unconfirmed"), changes(reloaded), "gofmt's removal waits too");
        assertFalse(reloaded.get("prompt").asBoolean());
    }

    /**
     * Review S3 and S5 of PR #308: a reload that adds an MCP server whose writable folder holds a user tool's {@code reads}
     * entry drops that tool before the server starts, even while a project tool file waits for confirmation (so the tools
     * aren't read again); the session's server writes follow the new settings.
     */
    @Test
    void aReloadedServersWritableFolderDropsAToolThatReadsThere() throws Exception {
        ws();
        Files.createDirectories(home().resolve(".jharness/tools"));
        Files.writeString(
                home().resolve(".jharness/tools/mine.json"),
                "{\"executable\": \"mytool\", \"proxy\": \"none\", \"reads\": [\"~/.cache/docs/token\"], \"operations\": {\"x\": {\"args\": [\"x\"]}}}");
        Path log;
        try (Session s = Session.open(
                home(),
                ws(),
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE)
                        .trusted(true)
                        .projectTools(true),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("one"), bus, tc))) {
            assertTrue(
                    s.tools().tools().containsKey("mine"),
                    "loaded at start: " + s.tools().errors());
            Path d = Files.createDirectories(ws().resolve(".jharness/tools"));
            Files.writeString(
                    d.resolve("fmt.json"),
                    "{\"executable\": \"gofmt\", \"proxy\": \"none\", \"operations\": {\"x\": {\"args\": [\"x\"]}}}");
            assertEquals(List.of("tools:fmt:unconfirmed"), what(s.extensionChanges("tools")));
            Path settings = home().resolve(".jharness/settings.json");
            Files.writeString(
                    settings,
                    "{\"mcp\": {\"servers\": {\"docs\": {\"command\": \"jharness-no-such-server\", \"writable\": [\"~/.cache/docs\"]}}}}");
            Files.setPosixFilePermissions(
                    settings, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
            // The tool is loaded at start already, so the reload's own check is what drops it.
            assertTrue(dev.jharness.process.ToolDefinitions.serverWrites(Settings.userMcp(home()), null)
                    .contains(new dev.jharness.process.ToolDefinitions.Writes("the MCP server docs", "~/.cache/docs")));
            s.reloadExtensions("terminal");
            assertTrue(s.awaitReload(Duration.ofSeconds(60)));
            assertFalse(s.tools().tools().containsKey("mine"), "dropped");
            log = s.logPath();
        }
        JsonNode reloaded = of(SessionLog.read(log), "extensions.reloaded").getFirst();
        List<String> c = changes(reloaded);
        assertTrue(c.contains("tools:mine:broken"), c.toString());
        assertTrue(reloaded.toString().contains("which the MCP server docs may write"), reloaded.toString());
        assertTrue(c.contains("tools:fmt:unconfirmed"), c.toString());
    }

    @Test
    void mcpServersFromTheUserSettingsAreStartedAndStopped() throws Exception {
        List<JsonNode> events = session(false, s -> {
            assertEquals(List.of(), s.extensionChanges("mcp"));
            Files.writeString(
                    home().resolve(".jharness/settings.json"),
                    "{\"mcp\": {\"servers\": {\"docs\": {\"url\": \"http://127.0.0.1:9/mcp\"}}}}");
            assertEquals(List.of("mcp:docs:added"), what(s.extensionChanges("mcp")));
            s.reloadExtensions("terminal");
            assertTrue(s.awaitReload(Duration.ofSeconds(90)));
            assertEquals(List.of(), s.extensionChanges("mcp"));
            assertTrue(
                    s.describeMcp().getFirst().startsWith("docs  http  unavailable: "),
                    s.describeMcp().toString());
            Files.writeString(home().resolve(".jharness/settings.json"), "{}");
            assertEquals(List.of("mcp:docs:removed"), what(s.extensionChanges("mcp")));
            s.reloadExtensions("terminal");
            assertTrue(s.awaitReload(Duration.ofSeconds(90)));
            assertTrue(s.describeMcp().isEmpty());
            Files.writeString(home().resolve(".jharness/settings.json"), "{\"mcp\": {\"servers\": {\"Bad\": {}}}}");
            assertEquals("broken", s.extensionChanges("mcp").getFirst().what());
        });
        List<JsonNode> reloads = of(events, "extensions.reloaded");
        assertEquals(List.of("mcp:docs:broken"), changes(reloads.get(0)), "it didn't connect, and says why");
        assertEquals(List.of("mcp:docs:removed"), changes(reloads.get(1)));
        assertEquals(
                "removed", of(events, "mcp.stopped").getFirst().get("reason").asText());
        assertEquals(1, of(events, "mcp.connected").size());
    }

    /** Review R4 (spec 193): a server a reload starts names its secret too short to redact, as start-up does. */
    @Test
    void aReloadedServersShortSecretIsNamed() throws Exception {
        Path f = Files.createDirectories(home().resolve(".jharness")).resolve("secrets");
        Files.writeString(f, "DOCS_PIN_193=12\n");
        Files.setPosixFilePermissions(f, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        List<JsonNode> events = session(false, s -> {
            Files.writeString(
                    home().resolve(".jharness/settings.json"),
                    "{\"mcp\": {\"servers\": {\"docs\": {\"url\": \"http://127.0.0.1:9/mcp\", \"tokenSecret\": \"DOCS_PIN_193\"}}}}");
            s.reloadExtensions("terminal");
            assertTrue(s.awaitReload(Duration.ofSeconds(90)));
        });
        List<JsonNode> warned = of(events, "secrets.short");
        assertEquals(1, warned.size(), events.toString());
        assertEquals("[\"DOCS_PIN_193\"]", warned.getFirst().get("names").toString());
        assertFalse(warned.getFirst().get("names").toString().contains("12"), "named, not shown");
    }

    @Test
    void instructionFilesAreReadAgainAfterTheTurnEnds() throws Exception {
        List<JsonNode> events = session(true, s -> {
            Files.writeString(ws().resolve("AGENTS.md"), "Always answer in haiku.\n");
            assertEquals(List.of("instructions:AGENTS.md:added"), what(s.extensionChanges("instructions")));
            // A main turn runs: the reload waits for it.
            s.mainTurnsForTest().incrementAndGet();
            Session.Reload r = s.reloadExtensions("terminal");
            assertTrue(r.waits());
            assertTrue(s.awaitReload(Duration.ofSeconds(30)));
            assertEquals(List.of("instructions:AGENTS.md:added"), what(s.extensionChanges("instructions")), "not yet");
            s.turnEndedForTest();
            assertTrue(s.awaitReload(Duration.ofSeconds(60)));
            assertEquals(List.of(), s.extensionChanges("instructions"));
            s.turn("hi", d -> {});
        });
        assertEquals(
                List.of("AGENTS.md"),
                EventsText.texts(of(events, "instructions.changed").getFirst().get("listed")).stream()
                        .filter(n -> n.equals("AGENTS.md"))
                        .toList());
        assertEquals(
                List.of("instructions:AGENTS.md:added"),
                changes(of(events, "extensions.reloaded").getFirst()));
        assertTrue(replay.requests().getLast().system().contains("Always answer in haiku."));
    }

    /** JSON arrays as strings. */
    static final class EventsText {
        static List<String> texts(JsonNode a) {
            List<String> l = new java.util.ArrayList<>();
            a.forEach(x -> l.add(x.asText()));
            return l;
        }
    }
}
