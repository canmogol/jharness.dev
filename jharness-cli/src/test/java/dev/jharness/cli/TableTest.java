package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 081: /extensions tables: Markdown, the name in yellow, the description cut or widened to fit (spec 088), cells escaped. */
class TableTest {

    @Test
    void aMarkdownTable() {
        List<String> t = Table.render(
                List.of("Function", "Description", "File"),
                List.of(List.of("fn.show(path, from, to)", "numbered lines of a file", ".jharness/functions/show.js")),
                87,
                false);
        assertEquals(
                List.of(
                        "| Function                | Description                | File                        |",
                        "| ----------------------- | -------------------------- | --------------------------- |",
                        "| fn.show(path, from, to) | numbered lines of a file   | .jharness/functions/show.js |"),
                t);
    }

    /** Spec 088: a narrow table's description is widened to the terminal's width, one column short. */
    @Test
    void everyTableIsAsWideAsTheTerminal() {
        for (int width : new int[] {60, 100, 200}) {
            List<String> hooks = Table.render(
                    List.of("Hook", "Runs on", "Where"), List.of(List.of("audit", "preTool", "user")), width, false);
            List<String> agents = Table.render(
                    List.of("Agent", "Description", "Model", "Where"),
                    List.of(List.of("default", "the built-in agent", "sonnet", "built in")),
                    width,
                    false);
            for (String l : hooks) {
                assertEquals(width - 1, l.length(), l);
            }
            for (String l : agents) {
                assertEquals(width - 1, l.length(), l);
            }
            assertTrue(
                    hooks.get(2).startsWith("| audit | preTool ")
                            && hooks.get(2).endsWith(" | user  |"),
                    hooks.get(2));
        }
    }

    @Test
    void theNameIsYellowAndTheHeaderIsNot() {
        List<String> t = Table.render(
                List.of("Hook", "Runs on", "Where"), List.of(List.of("audit", "preTool", "user")), 80, true);
        assertFalse(t.get(0).contains(Table.YELLOW));
        assertTrue(t.get(2).startsWith("| " + Table.YELLOW + "audit" + Table.RESET + " |"), t.get(2));
    }

    @Test
    void theDescriptionIsCutToFit() {
        String long_ = "word ".repeat(60).strip();
        List<String> t = Table.render(
                List.of("Command", "Description", "Where"), List.of(List.of("/c-review", long_, "project")), 60, false);
        for (String l : t) {
            assertTrue(l.length() <= 59, l.length() + ": " + l);
        }
        assertTrue(t.get(2).contains("…"), t.get(2));
        assertTrue(
                t.get(2).startsWith("| /c-review |") && t.get(2).endsWith("| project |"),
                "only the description is cut: " + t.get(2));
    }

    @Test
    void cellsAreEscaped() {
        List<String> t =
                Table.render(List.of("A", "B", "C"), List.of(List.of("x|y", "two\nlines \u001b[2J", "z")), 100, false);
        assertTrue(
                t.get(2).contains("x\\|y")
                        && t.get(2).contains("two lines")
                        && !t.get(2).contains("\u001b[2J"),
                t.get(2));
    }
}
