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

/** Spec 175 (D-211), AC-01 and AC-02: {@code /plugins reload} and the messages for plugins on disk that aren't running. */
class PluginReloadTest {

    @TempDir
    Path tmp;

    static final String JSON = "{\"description\": \"d\", \"events\": [\"turn.completed\"]}";

    Path home() throws Exception {
        return Files.createDirectories(tmp.resolve("home"));
    }

    Path ws() throws Exception {
        return Files.createDirectories(tmp.resolve("ws"));
    }

    static void write(Path folder, String name, String json, String code) throws Exception {
        Path d = Files.createDirectories(folder.resolve(name));
        Files.writeString(d.resolve("plugin.json"), json);
        Files.writeString(d.resolve("plugin.js"), code);
    }

    static String show(String line) {
        return "function init() { return {display: {line: '" + line + "'}}; }\nfunction onEvents(e, s) { return {}; }";
    }

    interface During {
        void run(Session s) throws Exception;
    }

    List<JsonNode> session(boolean trusted, boolean plugins, During during) throws Exception {
        Path log;
        try (Session s = Session.open(
                home(),
                ws(),
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE)
                        .trusted(trusted)
                        .plugins(plugins),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("done"), bus, tc))) {
            if (s.pluginRunner() != null) {
                assertTrue(s.pluginRunner().awaitIdle(Duration.ofSeconds(30)));
            }
            during.run(s);
            if (s.pluginRunner() != null) {
                assertTrue(s.pluginRunner().awaitIdle(Duration.ofSeconds(30)));
            }
            log = s.logPath();
        }
        return SessionLog.read(log);
    }

    static List<JsonNode> of(List<JsonNode> events, String type) {
        return events.stream().filter(e -> e.get("type").asText().equals(type)).toList();
    }

    static List<String> what(List<ExtensionChange> cs) {
        return cs.stream().map(c -> c.name() + ":" + c.what()).toList();
    }

    @Test
    void theDiffNamesNewChangedRemovedBrokenAndUntrusted() {
        var m = new PluginLibrary.Manifest("d", List.of("*"), java.util.Set.of());
        var a = new PluginLibrary.Plugin("a", "user", tmp, m, JSON, "x");
        var a2 = new PluginLibrary.Plugin("a", "user", tmp, m, JSON, "y");
        var b = new PluginLibrary.Plugin("b", "project", tmp, m, JSON, "x");
        var c = new PluginLibrary.Plugin("c", "user", tmp, m, JSON, "x");
        var d = new PluginLibrary.Plugin("d", "user", tmp, m, JSON, "x");
        var disk = new PluginLibrary.Loaded(
                List.of(a2, b, d), java.util.Map.of("~/.jharness/plugins/e/", "plugin.js is missing"));
        var diff = PluginRunner.diff(List.of(a, c, d), disk, List.of("f"));
        assertEquals(List.of("a:changed", "b:added", "e:broken", "c:removed", "f:untrusted"), what(diff));
        assertEquals("project", diff.get(1).scope());
        assertEquals("plugin.js is missing", diff.get(2).detail());
        assertTrue(
                PluginRunner.diff(List.of(a), new PluginLibrary.Loaded(List.of(a), java.util.Map.of()), List.of())
                        .isEmpty(),
                "same files: nothing");
        assertEquals(
                List.of("a:broken"),
                what(PluginRunner.diff(
                        List.of(a),
                        new PluginLibrary.Loaded(
                                List.of(), java.util.Map.of("~/.jharness/plugins/a/", "plugin.json is not JSON")),
                        List.of())),
                "a running one now broken is named once");
    }

    @Test
    void reloadStartsNewRestartsChangedStopsRemovedAndKeepsTheRest() throws Exception {
        Path user = PluginLibrary.userFolder(home());
        write(
                user,
                "keep",
                JSON,
                "function init() { return {state: 1, display: {line: 'kept'}}; }\nfunction onAction(id, s) { return {state: s + 1, display: {line: 'kept ' + (s + 1)}}; }");
        write(user, "edit", JSON, show("old"));
        write(user, "gone", JSON, show("gone"));
        List<JsonNode> events = session(false, true, s -> {
            assertEquals(List.of(), s.pluginChanges(), "nothing changed yet");
            write(user, "fresh", JSON, show("fresh"));
            Files.writeString(user.resolve("edit/plugin.js"), show("new"));
            Files.delete(user.resolve("gone/plugin.json"));
            Files.delete(user.resolve("gone/plugin.js"));
            Files.delete(user.resolve("gone"));
            assertEquals(
                    List.of("edit:changed", "fresh:added", "gone:removed"),
                    what(s.pluginChanges()).stream().sorted().toList());
            assertEquals(
                    "New plugin fresh (user) added after start, not loaded yet; /plugins reload loads it.",
                    s.pluginNotLoaded("fresh"));
            int keptRuns = s.plugins().stream()
                    .filter(p -> p.name().equals("keep"))
                    .findFirst()
                    .orElseThrow()
                    .runs();
            List<ExtensionChange> done = s.reloadPlugins("terminal");
            assertEquals(
                    List.of(
                            "changed plugin edit (user), restarted",
                            "new plugin fresh (user), loaded",
                            "removed plugin gone (user), stopped"),
                    done.stream().map(ExtensionChange::done).sorted().toList());
            assertTrue(s.pluginRunner().awaitIdle(Duration.ofSeconds(30)));
            assertEquals(
                    List.of("edit", "fresh", "keep"),
                    s.plugins().stream().map(Session.Plugin::name).sorted().toList());
            assertEquals(
                    keptRuns,
                    s.plugins().stream()
                            .filter(p -> p.name().equals("keep"))
                            .findFirst()
                            .orElseThrow()
                            .runs(),
                    "an unchanged plugin isn't restarted");
            assertEquals(
                    "new",
                    s.plugins().stream()
                            .filter(p -> p.name().equals("edit"))
                            .findFirst()
                            .orElseThrow()
                            .line());
            assertEquals(List.of(), s.pluginChanges(), "nothing left to load");
            assertEquals(List.of(), s.reloadPlugins("terminal"), "a second reload changes nothing");
            assertNull(s.pluginNotLoaded("fresh"), "it runs now");
        });
        assertEquals(
                List.of("edit:changed", "gone:removed"),
                of(events, "plugins.unloaded").stream()
                        .map(e ->
                                e.get("plugin").asText() + ":" + e.get("reason").asText())
                        .sorted()
                        .toList());
        JsonNode reloaded = of(events, "plugins.reloaded").getFirst();
        assertEquals("terminal", reloaded.get("by").asText());
        assertEquals(3, reloaded.get("plugins").size());
        assertEquals(3, reloaded.get("changes").size());
        assertTrue(
                of(events, "plugins.display").stream()
                        .anyMatch(e -> e.get("plugin").asText().equals("fresh")
                                && e.get("line").asText().equals("fresh")),
                "the new plugin's init ran");
        assertFalse(
                events.stream()
                        .anyMatch(e -> e.get("agent").asText().equals("plugin-gone")
                                && events.indexOf(e)
                                        > events.indexOf(of(events, "plugins.unloaded").stream()
                                                .filter(u ->
                                                        u.get("plugin").asText().equals("gone"))
                                                .findFirst()
                                                .orElseThrow())
                                && !e.get("type").asText().equals("plugins.unloaded")),
                "a stopped plugin does nothing after it stopped");
    }

    @Test
    void brokenFoldersAreNamedWithTheirErrorAndLoadOnceFixed() throws Exception {
        Path user = PluginLibrary.userFolder(home());
        write(user, "syntax", JSON, "function (");
        session(false, true, s -> {
            assertTrue(
                    s.pluginErrors().get("~/.jharness/plugins/syntax/").contains("doesn't run"),
                    s.pluginErrors().toString());
            String why = s.pluginNotLoaded("syntax");
            assertTrue(
                    why.startsWith("Plugin syntax (user) can't load: plugin.js doesn't run")
                            && why.endsWith("Fix it, then /plugins reload."),
                    why);
            assertEquals(List.of(), s.pluginNotes(), "/plugins already lists the start's error once");
            write(user, "json", "{nope", show("x"));
            assertEquals(List.of("json:broken"), what(s.pluginNotes()));
            assertTrue(s.pluginNotLoaded("json").contains("plugin.json is not JSON"), s.pluginNotLoaded("json"));
            List<ExtensionChange> done = s.reloadPlugins("terminal");
            assertEquals(
                    List.of("json:broken", "syntax:broken"),
                    what(done).stream().sorted().toList());
            Files.writeString(user.resolve("syntax/plugin.js"), show("fixed"));
            Files.writeString(user.resolve("json/plugin.json"), JSON);
            assertEquals(
                    List.of("json:added", "syntax:added"),
                    what(s.pluginChanges()).stream().sorted().toList());
            assertEquals(
                    List.of("json:added", "syntax:added"),
                    what(s.reloadPlugins("terminal")).stream().sorted().toList());
            assertTrue(s.pluginErrors().isEmpty(), s.pluginErrors().toString());
        });
    }

    @Test
    void anUntrustedProjectLoadsNoneOfItsPluginsAndSaysSo() throws Exception {
        write(PluginLibrary.projectFolder(ws()), "changes", JSON, show("p"));
        session(false, true, s -> {
            assertEquals(List.of("changes:untrusted"), what(s.pluginChanges()));
            assertEquals(
                    "Plugin changes (project) isn't loaded: this project isn't trusted.", s.pluginNotLoaded("changes"));
            assertEquals(
                    List.of("plugin changes (project) not loaded: this project isn't trusted"),
                    s.reloadPlugins("terminal").stream()
                            .map(ExtensionChange::done)
                            .toList());
            assertTrue(s.plugins().isEmpty());
        });
    }

    @Test
    void aPluginAddedToATrustedProjectAfterStartLoadsWithoutANewQuestion() throws Exception {
        ws();
        List<JsonNode> events = session(true, true, s -> {
            assertTrue(s.plugins().isEmpty());
            write(PluginLibrary.projectFolder(ws()), "changes", JSON, show("p"));
            assertEquals(
                    "New plugin changes (project) added after start, not loaded yet; /plugins reload loads it.",
                    s.pluginNotLoaded("changes"));
            assertEquals(
                    List.of("new plugin changes (project), loaded"),
                    s.reloadPlugins("terminal").stream()
                            .map(ExtensionChange::done)
                            .toList());
        });
        assertTrue(of(events, "permission.asked").isEmpty(), "no question");
        assertEquals(
                "changes",
                of(events, "plugins.reloaded")
                        .getFirst()
                        .get("plugins")
                        .get(0)
                        .get("name")
                        .asText());
    }

    @Test
    void withPluginsOffNothingLoadsAndTheMessageSaysWhy() throws Exception {
        write(PluginLibrary.userFolder(home()), "changes", JSON, show("p"));
        session(true, false, s -> {
            assertTrue(s.plugins().isEmpty());
            assertEquals(
                    "Plugin changes (~/.jharness/plugins/changes/) isn't loaded: plugins are off for this session (--no-plugins, or a -p run).",
                    s.pluginNotLoaded("changes"));
            var e = assertThrows(IllegalStateException.class, () -> s.reloadPlugins("terminal"));
            assertEquals(
                    "Plugins are off for this session (--no-plugins, or a -p run); nothing loads.", e.getMessage());
            assertEquals(List.of(), s.pluginChanges());
            assertNull(s.pluginNotLoaded("nope"), "no folder: no message");
        });
    }

    @Test
    void aPluginInPluginsDisabledSaysSo() throws Exception {
        write(PluginLibrary.userFolder(home()), "changes", JSON, show("p"));
        Path log;
        try (Session s = Session.open(
                home(),
                ws(),
                Settings.parse("{\"plugins\": {\"disabled\": [\"changes\"]}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).plugins(true),
                (bus, tc) -> ReplayProvider.ofReplies(List.of("done"), bus, tc))) {
            assertTrue(s.pluginNotLoaded("changes").contains("\"disabled\""), s.pluginNotLoaded("changes"));
            assertEquals(List.of(), s.reloadPlugins("terminal"), "a disabled plugin stays out");
            log = s.logPath();
        }
        assertFalse(SessionLog.read(log).isEmpty());
    }
}
