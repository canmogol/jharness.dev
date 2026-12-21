package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.jline.keymap.KeyMap;
import org.jline.reader.Binding;
import org.jline.reader.LineReader;
import org.jline.reader.Reference;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;

/** Spec 147 (D-182): which keys ui.dictationKey may name, read from the TUI's own key map, and the warning for the rest. */
class DictationKeyTest {

    private static Tui tui() throws Exception {
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                new ByteArrayInputStream(new byte[0]),
                new ByteArrayOutputStream(),
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                new org.jline.terminal.Attributes(),
                org.jline.terminal.Size.of(80, 24));
        return new Tui(t, null, Map.of());
    }

    private static KeyMap<Binding> main(Tui tui) {
        return tui.reader.getKeyMaps().get(LineReader.MAIN);
    }

    @Test
    void theTuiKeyMapLeavesTheseKeys() throws Exception {
        Map<Character, String> taken = DictationKey.taken(main(tui()));
        assertEquals(
                List.of(
                        "Ctrl+E", "Ctrl+F", "Ctrl+G", "Ctrl+K", "Ctrl+L", "Ctrl+N", "Ctrl+O", "Ctrl+P", "Ctrl+R",
                        "Ctrl+T", "Ctrl+U", "Ctrl+V", "Ctrl+W", "Ctrl+Y"),
                DictationKey.allowed(taken));
        assertTrue(taken.get('X').contains("longer keys"), "Ctrl+X starts the prompt's Ctrl+X keys: " + taken);
        for (char c : "ABCDHIJMQSZ".toCharArray()) {
            assertTrue(taken.containsKey(c), "Ctrl+" + c + " belongs to the terminal: " + taken);
        }
    }

    @Test
    void everyOtherJHarnessKeyIsTakenAsTheKeyMapSays() throws Exception {
        KeyMap<Binding> map = main(tui());
        // Each Ctrl+letter JHarness binds to one of its own widgets is refused, whatever the letter.
        for (Map.Entry<String, Binding> e : map.getBoundKeys().entrySet()) {
            String k = e.getKey();
            if (k.length() == 1
                    && k.charAt(0) >= 1
                    && k.charAt(0) <= 26
                    && e.getValue() instanceof Reference r
                    && r.name().startsWith("jharness-")
                    && !r.name().equals(DictationKey.WIDGET)) {
                assertTrue(DictationKey.taken(map).containsKey((char) ('A' + k.charAt(0) - 1)), r.name());
            }
        }
        // A key JHarness binds later is refused without a change here.
        map.bind(new Reference("jharness-later"), KeyMap.ctrl('O'));
        assertEquals("JHarness's later key", DictationKey.taken(map).get('O'));
        assertFalse(DictationKey.allowed(DictationKey.taken(map)).contains("Ctrl+O"));
    }

    @Test
    void namesAreReadInTheUsualForms() {
        Map<Character, String> taken = Map.of('C', "the interrupt key");
        for (String v : List.of("Ctrl+T", "ctrl+t", "CTRL-T", "Ctrl + T", "C-t", "^T", " ctrl+t ")) {
            DictationKey.Choice c = DictationKey.choose(v, taken);
            assertEquals('T', c.letter(), v);
            assertEquals("Ctrl+T", c.name());
            assertNull(c.warning());
            assertEquals("\u0014", c.sequence());
        }
        assertEquals("Ctrl+G", DictationKey.choose(null, taken).name());
    }

    @Test
    void aKeyThatCantBeUsedFallsBackToCtrlGWithTheAllowedKeys() throws Exception {
        Map<Character, String> taken = DictationKey.taken(main(tui()));
        DictationKey.Choice c = DictationKey.choose("Ctrl+C", taken);
        assertEquals('G', c.letter());
        assertEquals(
                "ui.dictationKey \"Ctrl+C\" can't be used: Ctrl+C is the interrupt key. Allowed: Ctrl+E, Ctrl+F, Ctrl+G, Ctrl+K, Ctrl+L,"
                        + " Ctrl+N, Ctrl+O, Ctrl+P, Ctrl+R, Ctrl+T, Ctrl+U, Ctrl+V, Ctrl+W, Ctrl+Y. Using Ctrl+G.",
                c.warning());
        assertTrue(DictationKey.choose("F5", taken).warning().contains("isn't a Ctrl+letter key"));
        assertTrue(DictationKey.choose("Alt+G", taken).warning().contains("isn't a Ctrl+letter key"));
        assertTrue(DictationKey.choose("Ctrl+X", taken).warning().contains("Ctrl+X is the start of longer keys"));
        assertTrue(DictationKey.choose("Ctrl+B", taken).warning().contains("tmux"));
        assertTrue(
                DictationKey.choose("x".repeat(60), taken).warning().contains("x".repeat(40) + "…\""),
                "a long value is cut");
    }

    @Test
    void anotherKeyMovesDictationAndCtrlGOnlyBeeps() throws Exception {
        Tui tui = tui();
        KeyMap<Binding> map = main(tui);
        assertEquals(new Reference(DictationKey.WIDGET), map.getBound(KeyMap.ctrl('G')));
        DictationKey.Choice c = tui.keys.useDictationKey("Ctrl+T");
        assertNull(c.warning());
        assertEquals(new Reference(DictationKey.WIDGET), map.getBound(KeyMap.ctrl('T')));
        assertEquals(
                new Reference(LineReader.BEEP),
                map.getBound(KeyMap.ctrl('G')),
                "not JLine's abort, which would empty the typed line");
    }

    @Test
    void aBadKeyLeavesCtrlG() throws Exception {
        Tui tui = tui();
        DictationKey.Choice c = tui.keys.useDictationKey("Ctrl+J");
        assertNotNull(c.warning());
        KeyMap<Binding> map = main(tui);
        assertEquals(new Reference(DictationKey.WIDGET), map.getBound(KeyMap.ctrl('G')));
        assertEquals(
                new Reference("jharness-newline"), map.getBound(KeyMap.ctrl('J')), "Ctrl+J still makes a new line");
    }
}
