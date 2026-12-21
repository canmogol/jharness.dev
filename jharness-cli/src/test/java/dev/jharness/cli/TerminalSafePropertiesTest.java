package dev.jharness.cli;

import com.fasterxml.jackson.databind.node.TextNode;
import dev.jharness.events.Json;
import dev.jharness.testing.Tries;
import dev.jharness.testing.Tries.Gen;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Spec 103, AC-01: what JHarness prints from the model, files and tools can't steer the terminal. For any text,
 * {@link TerminalSafe#escape} leaves no control or bidi character; {@link TerminalSafe#text} leaves only newlines and
 * tabs; {@link TerminalSafe#escapeJson} keeps a JSON line's value while removing them. Plain JUnit with seeded tries
 * (spec 157).
 */
class TerminalSafePropertiesTest {

    static final String NASTY = Tries.chars(
            0x1b, '\r', '\n', '\t', 0, 7, 0x7f, 0x9b, 0x85, 0x202e, 0x2066, 0x200f, 0x061c, '[', ']', '\\', '"', 'a',
            'u', 0xd83d, 0xde00);

    /** The empty string, each nasty character alone, and texts that mix them the way terminal attacks do. */
    static List<String> edges() {
        List<String> out = new ArrayList<>(List.of(
                "",
                "\u001b[31mred\u001b[0m",
                "\u001b]0;title\u0007",
                "\u009b2J",
                "a\r\nb",
                Tries.chars(0xd83d, 0xde00),
                "\\u001b",
                "\"\\\"",
                Tries.chars(0x202e) + "evil" + Tries.chars(0x202c),
                "\u0000\u0000",
                Tries.chars(0xffff),
                Tries.chars(0xd800),
                Tries.chars(0xdfff)));
        for (int i = 0; i < NASTY.length(); i++) {
            out.add(String.valueOf(NASTY.charAt(i)));
        }
        return out;
    }

    /** Any text up to 60 characters, or up to 40 of the nasty characters, as often as each other. */
    static String text(Gen g) {
        return g.chance(50) ? g.string(60) : g.stringOf(NASTY, 40);
    }

    @Test
    void escapeLeavesNoControlOrBidi() {
        Tries.forAll(
                "escapeLeavesNoControlOrBidi",
                3000,
                edges(),
                TerminalSafePropertiesTest::text,
                s -> check(
                        clean(TerminalSafe.escape(s), false),
                        "escape left a control or bidi character: " + Tries.show(TerminalSafe.escape(s))));
    }

    @Test
    void textLeavesOnlyNewlinesAndTabs() {
        Tries.forAll(
                "textLeavesOnlyNewlinesAndTabs",
                3000,
                edges(),
                TerminalSafePropertiesTest::text,
                s -> check(
                        clean(TerminalSafe.text(s), true),
                        "text left a control or bidi character: " + Tries.show(TerminalSafe.text(s))));
    }

    @Test
    void escapeJsonKeepsTheValue() {
        Tries.forAll("escapeJsonKeepsTheValue", 3000, edges(), TerminalSafePropertiesTest::text, s -> {
            String line = Json.write(TextNode.valueOf(s));
            String out = TerminalSafe.escapeJson(line);
            check(clean(out, false), "escapeJson left a control or bidi character: " + Tries.show(out));
            check(Json.parse(out).asText().equals(s), "escapeJson changed the value: " + Tries.show(out));
        });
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

    private static void check(boolean ok, String message) {
        if (!ok) {
            throw new AssertionError(message);
        }
    }
}
