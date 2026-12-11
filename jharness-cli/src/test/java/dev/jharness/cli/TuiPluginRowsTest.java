package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import dev.jharness.events.Event;
import dev.jharness.events.Json;

/** Spec 128 AC-10: the plugins' rows under the input. */
class TuiPluginRowsTest {

    @TempDir
    Path tmp;

    static Event display(String plugin, String line) {
        return new Event("e", Instant.now(), "s", "plugin-" + plugin, 1, "host", "plugins.display", Json.object().put("plugin", plugin).put("line", line));
    }

    @Test
    void rowsInNameOrderAtMostThreeThenMore() {
        PluginRows r = new PluginRows(3);
        assertTrue(r.render(40, 80).isEmpty());
        for (String n : List.of("delta", "alpha", "charlie", "bravo")) {
            assertTrue(r.onEvent(display(n, n + " line")));
        }
        assertFalse(r.onEvent(display("alpha", "alpha line")), "the same line changes nothing");
        assertEquals(List.of("alpha", "bravo", ""), r.render(40, 80).stream().map(PluginRows.Row::name).toList());
        assertEquals("+2 more · /plugins", r.render(40, 80).get(2).text());
        assertEquals(1, r.render(12, 80).size(), "under 16 rows: one");
        assertEquals("+4 more · /plugins", r.render(12, 80).getFirst().text());
        assertTrue(r.render(9, 80).isEmpty(), "under 10 rows: none");
        assertTrue(new PluginRows(0).render(40, 80).isEmpty(), "ui.pluginRows 0");
    }

    @Test
    void cutToTheWidthOneLineAndHiddenWhileAsking() {
        PluginRows r = new PluginRows(3);
        r.onEvent(display("p", "a\nb " + "x".repeat(200)));
        PluginRows.Row row = r.render(40, 40).getFirst();
        assertTrue(row.text().length() <= 40 - 1 - 4, row.text());
        assertTrue(row.text().startsWith("a b ") && row.text().endsWith("…"));
        r.asking(true);
        assertTrue(r.render(40, 80).isEmpty());
        r.asking(false);
        assertEquals(1, r.render(40, 80).size());
        r.onEvent(display("p", ""));
        assertTrue(r.render(40, 80).isEmpty(), "an empty line removes the row");
    }

    @Test
    void failuresAndTurnOffsShow() {
        PluginRows r = new PluginRows(3);
        r.onEvent(new Event("e", Instant.now(), "s", "plugin-p", 1, "host", "plugins.failed", Json.object().put("plugin", "p").put("error", "boom")));
        assertEquals("failed: boom", r.render(40, 80).getFirst().text());
        assertEquals("error", r.render(40, 80).getFirst().tone());
        r.onEvent(new Event("e", Instant.now(), "s", "plugin-p", 1, "host", "plugins.toggled",
                Json.object().put("plugin", "p").put("on", false).put("by", "host").put("reason", "3 runs failed")));
        assertEquals("off: 3 runs failed", r.render(40, 80).getFirst().text());
        r.onEvent(new Event("e", Instant.now(), "s", "plugin-p", 1, "host", "plugins.toggled", Json.object().put("plugin", "p").put("on", true).put("by", "terminal")));
        assertTrue(r.render(40, 80).isEmpty());
    }

    @Test
    void controlCharactersInARowAreEscaped() throws Exception {
        PluginRows r = new PluginRows(3);
        r.onEvent(display("p", "ok \u001b[2Jcleared"));
        assertFalse(TerminalSafe.escape(r.render(40, 80).getFirst().text()).contains("\u001b"));
        assertTrue(Files.exists(tmp));
    }

    /** A line shown before the rows followed the events is drawn; a later event's line wins. */
    @Test
    void linesShownBeforeTheRowsExistAreDrawn() {
        PluginRows r = new PluginRows(3);
        r.onEvent(display("bravo", "bravo now"));
        r.seed(java.util.Map.of("alpha", "alpha ready", "bravo", "bravo old", "charlie", ""));
        assertEquals(List.of("alpha ready", "bravo now"), r.render(40, 80).stream().map(PluginRows.Row::text).toList());
    }
}
