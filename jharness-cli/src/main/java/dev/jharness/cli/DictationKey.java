package dev.jharness.cli;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jline.keymap.KeyMap;
import org.jline.reader.Binding;
import org.jline.reader.Reference;

/**
 * Spec 147, D-182: the terminal's dictation key, {@code ui.dictationKey}. Only Ctrl+letter keys: every terminal sends
 * them as one byte on macOS and Linux. Function keys are not offered: macOS gives the F-row to its media keys unless Fn is
 * held, and terminals take F1, F10 and F11 for themselves. A key is refused when the terminal or a terminal multiplexer
 * uses it ({@link #TERMINAL}), when it starts longer keys in the prompt's key map (Ctrl+X), or when JHarness binds it to
 * another of its own widgets; the last two are read from the live key map, so a key JHarness binds later is refused too.
 * Any other key replaces the prompt's editing function on it (such as Ctrl+R's history search).
 */
final class DictationKey {

    static final String DEFAULT = "Ctrl+G";
    /** The widget the key runs. */
    static final String WIDGET = "jharness-dictate";

    /** Keys the terminal, the line discipline or a multiplexer takes, with what they do there. */
    static final Map<Character, String> TERMINAL = terminal();

    private static Map<Character, String> terminal() {
        Map<Character, String> m = new LinkedHashMap<>();
        m.put('A', "screen's prefix key");
        m.put('B', "tmux's prefix key");
        m.put('C', "the interrupt key");
        m.put('D', "end of input (it quits on an empty prompt)");
        m.put('H', "Backspace in many terminals");
        m.put('I', "Tab");
        m.put('J', "a new line");
        m.put('M', "Enter");
        m.put('Q', "flow control (XON)");
        m.put('S', "flow control (XOFF)");
        m.put('Z', "the suspend key");
        return java.util.Collections.unmodifiableMap(m);
    }

    /** A chosen key: its letter, its name ({@code Ctrl+G}) and, when the setting couldn't be used, the start-up warning. */
    record Choice(char letter, String name, String warning) {
        /** The byte the terminal sends. */
        String sequence() {
            return KeyMap.ctrl(letter);
        }
    }

    private static final Pattern FORM = Pattern.compile("(?:ctrl\\s*[+-]\\s*|c-|\\^)([a-z])", Pattern.CASE_INSENSITIVE);

    private DictationKey() {}

    /**
     * The Ctrl+letter keys that can't be the dictation key, with why: {@link #TERMINAL}, then what {@code map} says: a
     * prefix of longer keys, or another {@code jharness-} widget.
     */
    static Map<Character, String> taken(KeyMap<Binding> map) {
        Map<Character, String> out = new LinkedHashMap<>();
        Map<String, Binding> bound = map.getBoundKeys();
        for (char c = 'A'; c <= 'Z'; c++) {
            String seq = KeyMap.ctrl(c);
            if (TERMINAL.containsKey(c)) {
                out.put(c, TERMINAL.get(c));
                continue;
            }
            boolean prefix = bound.keySet().stream().anyMatch(k -> k.length() > 1 && k.startsWith(seq));
            if (prefix) {
                out.put(c, "the start of longer keys in the prompt (such as Ctrl+" + c + " Ctrl+U)");
                continue;
            }
            Binding b = map.getBound(seq);
            if (b instanceof Reference r
                    && r.name().startsWith("jharness-")
                    && !r.name().equals(WIDGET)) {
                out.put(c, "JHarness's " + r.name().substring("jharness-".length()) + " key");
            }
        }
        return out;
    }

    /** The keys that may be chosen, in order: {@code Ctrl+E, Ctrl+F, ...}. */
    static List<String> allowed(Map<Character, String> taken) {
        List<String> out = new ArrayList<>();
        for (char c = 'A'; c <= 'Z'; c++) {
            if (!taken.containsKey(c)) {
                out.add("Ctrl+" + c);
            }
        }
        return out;
    }

    /**
     * The key for a {@code ui.dictationKey} value: {@code Ctrl+T}, {@code ctrl-t}, {@code C-t} or {@code ^T}. A value that
     * isn't one, or names a taken key, gives Ctrl+G with a warning naming the allowed keys.
     */
    static Choice choose(String value, Map<Character, String> taken) {
        String v = value == null ? DEFAULT : value.strip();
        Matcher m = FORM.matcher(v);
        String why;
        if (!m.matches()) {
            why =
                    "it isn't a Ctrl+letter key; function keys and others aren't offered, since terminals don't send them alike";
        } else {
            char c = m.group(1).toUpperCase(Locale.ROOT).charAt(0);
            String reason = taken.get(c);
            if (reason == null) {
                return new Choice(c, "Ctrl+" + c, null);
            }
            why = "Ctrl+" + c + " is " + reason;
        }
        String shown = v.length() > 40 ? v.substring(0, 40) + "…" : v;
        return new Choice(
                'G',
                DEFAULT,
                "ui.dictationKey \"" + shown + "\" can't be used: " + why + ". Allowed: "
                        + String.join(", ", allowed(taken)) + ". Using " + DEFAULT + ".");
    }
}
