package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.Test;

/** Spec 081: /extensions tables: Markdown, the name in yellow, the description cut to fit, cells escaped. */
class TableTest {

    @Test
    void aMarkdownTable() {
        List<String> t = Table.render(List.of("Function", "Description", "File"),
                List.of(List.of("fn.show(path, from, to)", "numbered lines of a file", ".jharness/functions/show.js")), 120, false);
        assertEquals(List.of(
                "| Function                | Description              | File                        |",
                "| ----------------------- | ------------------------ | --------------------------- |",
                "| fn.show(path, from, to) | numbered lines of a file | .jharness/functions/show.js |"), t);
    }

    @Test
    void theNameIsYellowAndTheHeaderIsNot() {
        List<String> t = Table.render(List.of("Hook", "Runs on", "Where"), List.of(List.of("audit", "preTool", "user")), 80, true);
        assertFalse(t.get(0).contains(Table.YELLOW));
        assertTrue(t.get(2).startsWith("| " + Table.YELLOW + "audit" + Table.RESET + " |"), t.get(2));
    }

    @Test
    void theDescriptionIsCutToFit() {
        String long_ = "word ".repeat(60).strip();
        List<String> t = Table.render(List.of("Command", "Description", "Where"), List.of(List.of("/c-review", long_, "project")), 60, false);
        for (String l : t) {
            assertTrue(l.length() <= 59, l.length() + ": " + l);
        }
        assertTrue(t.get(2).contains("…"), t.get(2));
        assertTrue(t.get(2).startsWith("| /c-review |") && t.get(2).endsWith("| project |"), "only the description is cut: " + t.get(2));
    }

    @Test
    void cellsAreEscaped() {
        List<String> t = Table.render(List.of("A", "B", "C"), List.of(List.of("x|y", "two\nlines \u001b[2J", "z")), 100, false);
        assertTrue(t.get(2).contains("x\\|y") && t.get(2).contains("two lines") && !t.get(2).contains("\u001b[2J"), t.get(2));
    }
}
