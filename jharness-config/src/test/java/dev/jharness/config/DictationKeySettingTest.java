package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/** Spec 147 (D-182): ui.dictationKey is text; the TUI checks it against its key map, so any name parses. */
class DictationKeySettingTest {

    @Test
    void defaultIsCtrlG() {
        assertEquals("Ctrl+G", Settings.defaults().ui().dictationKey());
        assertEquals("Ctrl+G", UiSettings.defaults().dictationKey());
    }

    @Test
    void anyNameParsesAndTheTuiDecides() throws Exception {
        assertEquals(
                "Ctrl+T",
                Settings.parse("{\"ui\": {\"dictationKey\": \"Ctrl+T\"}}", "t")
                        .ui()
                        .dictationKey());
        assertEquals(
                "F5",
                Settings.parse("{\"ui\": {\"dictationKey\": \"F5\"}}", "t").ui().dictationKey(),
                "the TUI warns and uses Ctrl+G");
    }

    @Test
    void notTextIsRefused() {
        var e = assertThrows(ConfigException.class, () -> Settings.parse("{\"ui\": {\"dictationKey\": 7}}", "t"));
        assertTrue(e.getMessage().contains("ui.dictationKey"), e.getMessage());
        assertThrows(
                ConfigException.class,
                () -> Settings.parse("{\"ui\": {\"dictationKey\": \"" + "x".repeat(65) + "\"}}", "t"));
    }
}
