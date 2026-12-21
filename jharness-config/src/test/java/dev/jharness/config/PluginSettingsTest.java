package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 128 (D-167): the plugins section, the plugin sandbox profile and ui.pluginRows; limits change, never go. */
class PluginSettingsTest {

    @TempDir
    Path tmp;

    @Test
    void defaults() {
        Settings s = Settings.defaults();
        PluginSettings p = s.plugins();
        assertTrue(p.enabled());
        assertEquals(List.of(), p.disabled());
        assertEquals(Duration.ofMillis(500), p.minInterval());
        assertEquals(20, p.apiCallsPerRun());
        assertEquals(60, p.apiCallsPerMinute());
        assertEquals(120, p.eventsPerMinute());
        assertEquals(3, p.failuresToDisable());
        var plugin = s.sandbox().profile("plugin").values();
        assertEquals("128MB", plugin.get("engine.MaxIsolateMemory"));
        assertEquals("64MB", plugin.get("sandbox.MaxHeapMemory"));
        assertEquals("2s", plugin.get("sandbox.MaxCPUTime"));
        assertEquals("60s", plugin.get("wallClock"));
        assertEquals(3, s.ui().pluginRows());
    }

    @Test
    void valuesChangeWithinBounds() throws Exception {
        Settings s = Settings.parse("""
                {"plugins": {"enabled": false, "disabled": ["changes"], "minInterval": "2s", "apiCallsPerRun": 0, "apiCallsPerMinute": 600,
                 "eventsPerMinute": 5, "failuresToDisable": 10},
                 "sandbox": {"plugin": {"sandbox.MaxCPUTime": "500ms"}}, "ui": {"pluginRows": 0}}
                """, "t");
        assertFalse(s.plugins().enabled());
        assertEquals(List.of("changes"), s.plugins().disabled());
        assertEquals(Duration.ofSeconds(2), s.plugins().minInterval());
        assertEquals(0, s.plugins().apiCallsPerRun(), "0 means none");
        assertEquals("500ms", s.sandbox().profile("plugin").values().get("sandbox.MaxCPUTime"));
        assertEquals(0, s.ui().pluginRows());
    }

    @Test
    void noLimitCanBeRemovedOrWidenedPastItsBound() {
        for (String bad : List.of(
                "{\"plugins\": {\"apiCallsPerRun\": -1}}",
                "{\"plugins\": {\"apiCallsPerRun\": 101}}",
                "{\"plugins\": {\"apiCallsPerMinute\": 601}}",
                "{\"plugins\": {\"eventsPerMinute\": null}}",
                "{\"plugins\": {\"failuresToDisable\": 0}}",
                "{\"plugins\": {\"minInterval\": \"10ms\"}}",
                "{\"plugins\": {\"minInterval\": \"2m\"}}",
                "{\"plugins\": {\"unlimited\": true}}",
                "{\"plugins\": {\"disabled\": [\"Bad Name\"]}}",
                "{\"ui\": {\"pluginRows\": 4}}",
                "{\"sandbox\": {\"plugin\": {\"sandbox.MaxThreads\": \"2\"}}}",
                "{\"sandbox\": {\"plugin\": {\"sandboxPolicy\": \"TRUSTED\"}}}",
                "{\"sandbox\": {\"plugin\": {\"sandbox.MaxCPUTime\": \"0s\"}}}")) {
            assertThrows(ConfigException.class, () -> Settings.parse(bad, "t"), bad);
        }
    }

    @Test
    void aProjectCantSetPlugins() throws Exception {
        Path home = tmp.resolve("home");
        Path ws = tmp.resolve("ws");
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(ws.resolve(".jharness/settings.json"), "{\"plugins\": {\"apiCallsPerRun\": 100}}");
        Settings.Layered l = Settings.layered(home, ws, true, null);
        assertEquals(20, l.settings().plugins().apiCallsPerRun());
        assertTrue(l.ignored().contains("plugins"));
    }
}
