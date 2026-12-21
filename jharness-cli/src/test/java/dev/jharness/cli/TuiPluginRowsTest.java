package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 128 AC-10: the plugins' rows under the input. */
class TuiPluginRowsTest {

    @TempDir
    Path tmp;

    static Event display(String plugin, String line) {
        return new Event(
                "e",
                Instant.now(),
                "s",
                "plugin-" + plugin,
                1,
                "host",
                "plugins.display",
                Json.object().put("plugin", plugin).put("line", line));
    }

    @Test
    void rowsInNameOrderAtMostThreeThenMore() {
        PluginRows r = new PluginRows(3);
        assertTrue(r.render(40, 80).isEmpty());
        for (String n : List.of("delta", "alpha", "charlie", "bravo")) {
            assertTrue(r.onEvent(display(n, n + " line")));
        }
        assertFalse(r.onEvent(display("alpha", "alpha line")), "the same line changes nothing");
        assertEquals(
                List.of("alpha", "bravo", ""),
                r.render(40, 80).stream().map(PluginRows.Row::name).toList());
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
        r.onEvent(new Event(
                "e",
                Instant.now(),
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.failed",
                Json.object().put("plugin", "p").put("error", "boom")));
        assertEquals("failed: boom", r.render(40, 80).getFirst().text());
        assertEquals("error", r.render(40, 80).getFirst().tone());
        r.onEvent(new Event(
                "e",
                Instant.now(),
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.toggled",
                Json.object()
                        .put("plugin", "p")
                        .put("on", false)
                        .put("by", "host")
                        .put("reason", "3 runs failed")));
        assertEquals("off: 3 runs failed", r.render(40, 80).getFirst().text());
        r.onEvent(new Event(
                "e",
                Instant.now(),
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.toggled",
                Json.object().put("plugin", "p").put("on", true).put("by", "terminal")));
        assertTrue(r.render(40, 80).isEmpty());
    }

    /** Spec 175: a plugin a reload stopped loses its row. */
    @Test
    void anUnloadedPluginLosesItsRow() {
        PluginRows r = new PluginRows(3);
        r.onEvent(display("p", "here"));
        assertTrue(r.onEvent(new Event(
                "e",
                Instant.now(),
                "s",
                "plugin-p",
                1,
                "host",
                "plugins.unloaded",
                Json.object().put("plugin", "p").put("reason", "removed").put("by", "terminal"))));
        assertTrue(r.render(40, 80).isEmpty());
        assertFalse(r.onEvent(new Event(
                "e",
                Instant.now(),
                "s",
                "plugin-q",
                1,
                "host",
                "plugins.unloaded",
                Json.object().put("plugin", "q"))));
    }

    @Test
    void controlCharactersInARowAreEscaped() throws Exception {
        PluginRows r = new PluginRows(3);
        r.onEvent(display("p", "ok \u001b[2Jcleared"));
        assertFalse(TerminalSafe.escape(r.render(40, 80).getFirst().text()).contains("\u001b"));
        assertTrue(Files.exists(tmp));
    }

    /**
     * Spec 151 (D-187): a plugin's row comes under one already drawn, as when alpha's init ends before bravo's. JLine's
     * status area grows by scrolling the rows above it up, but compares the new rows with the old ones by their place in
     * the list, so alpha's row, unchanged at the top, was taken as drawn and left blank where it moved to. The order is
     * fixed: bravo's line comes only once alpha's row is on screen.
     */
    @Test
    void aRowAddedUnderOneAlreadyDrawnLeavesNoBlankRow() throws Exception {
        int cols = 80;
        int rows = 24;
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        Tui[] tui = new Tui[1];
        var seen = new java.util.concurrent.atomic.AtomicReference<List<String>>(List.of());
        java.util.function.Supplier<List<String>> screen = () -> {
            byte[] b;
            synchronized (out) {
                b = out.toByteArray();
            }
            return Vt.play(cols, rows, b);
        };
        java.util.function.Function<String, java.util.function.BooleanSupplier> shows =
                text -> () -> screen.get().stream().anyMatch(l -> l.contains(text));
        java.util.function.BooleanSupplier ready = () -> tui[0] != null && tui[0].reading();
        java.util.function.BooleanSupplier alpha = () -> {
            tui[0].screen.plugins = new PluginRows(3);
            tui[0].onEvent(display("alpha", "alpha ready"));
            return true;
        };
        java.util.function.BooleanSupplier bravo = () -> {
            tui[0].onEvent(display("bravo", "bravo ready"));
            return true;
        };
        java.util.function.BooleanSupplier look = () -> {
            seen.set(screen.get());
            return true;
        };
        Keys keys = new Keys(
                Keys.pause(300),
                ready,
                alpha,
                shows.apply("alpha · alpha ready"),
                bravo,
                shows.apply("bravo · bravo ready"),
                Keys.pause(300),
                look,
                "/exit\r");
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        java.io.OutputStream screenOut = new java.io.OutputStream() {
            @Override
            public void write(int b) {
                synchronized (out) {
                    out.write(b);
                }
            }

            @Override
            public void write(byte[] b, int off, int len) {
                synchronized (out) {
                    out.write(b, off, len);
                }
            }
        };
        tui[0] = new Tui(
                new org.jline.terminal.impl.ExternalTerminal(
                        null,
                        "test",
                        "xterm-256color",
                        keys,
                        screenOut,
                        java.nio.charset.StandardCharsets.UTF_8,
                        org.jline.terminal.Terminal.SignalHandler.SIG_DFL,
                        false,
                        raw,
                        org.jline.terminal.Size.of(cols, rows)),
                null,
                java.util.Map.of());
        Path ws = Files.createDirectories(tmp.resolve("ws-grow"));
        try (dev.jharness.agent.Session s = dev.jharness.agent.Session.open(
                tmp.resolve("home-grow"),
                ws,
                dev.jharness.config.Settings.defaults(),
                dev.jharness.agent.Session.Access.prompter(tui[0].prompter()),
                (bus, turns) -> dev.jharness.llm.ReplayProvider.ofReplies(List.of(), bus, turns))) {
            tui[0].run(s);
        }
        keys.check();
        int b = seen.get().indexOf("bravo · bravo ready");
        assertTrue(b > 0, "bravo's row is drawn: " + seen.get());
        assertEquals(
                "alpha · alpha ready",
                seen.get().get(b - 1),
                "alpha's row stays drawn right above bravo's: " + seen.get());
        assertTrue(b >= rows - 3, "the rows are at the bottom, above the status line: " + seen.get());
    }

    /** A line shown before the rows followed the events is drawn; a later event's line wins. */
    @Test
    void linesShownBeforeTheRowsExistAreDrawn() {
        PluginRows r = new PluginRows(3);
        r.onEvent(display("bravo", "bravo now"));
        r.seed(java.util.Map.of("alpha", "alpha ready", "bravo", "bravo old", "charlie", ""));
        assertEquals(
                List.of("alpha ready", "bravo now"),
                r.render(40, 80).stream().map(PluginRows.Row::text).toList());
    }
}
