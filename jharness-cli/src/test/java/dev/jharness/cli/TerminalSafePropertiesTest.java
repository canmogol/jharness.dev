package dev.jharness.cli;

import net.jqwik.api.Arbitraries;
import net.jqwik.api.Arbitrary;
import net.jqwik.api.ForAll;
import net.jqwik.api.Property;
import net.jqwik.api.Provide;

import com.fasterxml.jackson.databind.node.TextNode;

import dev.jharness.events.Json;

/**
 * Spec 103, AC-01: what JHarness prints from the model, files and tools can't steer the terminal. For any text,
 * {@link TerminalSafe#escape} leaves no control or bidi character; {@link TerminalSafe#text} leaves only newlines and
 * tabs; {@link TerminalSafe#escapeJson} keeps a JSON line's value while removing them.
 */
class TerminalSafePropertiesTest {

    @Provide
    Arbitrary<String> texts() {
        Arbitrary<Character> nasty = Arbitraries.of('\u001b', '\r', '\n', '\t', '\u0000', '\u0007', '\u007f', '\u009b', '\u0085', '\u202e',
                '\u2066', '\u200f', '\u061c', 'a', '[', ']', '\\', '"', 'u', '\ud83d', '\ude00');
        return Arbitraries.oneOf(Arbitraries.strings().all().ofMaxLength(60), nasty.list().ofMaxSize(40).map(TerminalSafePropertiesTest::join));
    }

    static String join(java.util.List<Character> cs) {
        StringBuilder b = new StringBuilder();
        cs.forEach(b::append);
        return b.toString();
    }

    @Property(tries = 3000)
    boolean escapeLeavesNoControlOrBidi(@ForAll("texts") String s) {
        return clean(TerminalSafe.escape(s), false);
    }

    @Property(tries = 3000)
    boolean textLeavesOnlyNewlinesAndTabs(@ForAll("texts") String s) {
        return clean(TerminalSafe.text(s), true);
    }

    @Property(tries = 3000)
    boolean escapeJsonKeepsTheValue(@ForAll("texts") String s) {
        String line = Json.write(TextNode.valueOf(s));
        String out = TerminalSafe.escapeJson(line);
        return clean(out, false) && Json.parse(out).asText().equals(s);
    }

    static boolean clean(String s, boolean newlinesAndTabs) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (newlinesAndTabs && (c == '\n' || c == '\t')) {
                continue;
            }
            if (TerminalSafe.control(c) || TerminalSafe.bidi(c)) {
                return false;
            }
        }
        return true;
    }
}
