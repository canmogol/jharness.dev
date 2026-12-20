package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import picocli.CommandLine;
import picocli.CommandLine.Help.Ansi;
import picocli.CommandLine.Model.CommandSpec;

/** Spec 087: how {@code --help} reads. */
class HelpLayoutTest {

    static final List<String> COMMANDS = List.of("", "log", "models", "tools", "usage", "view");

    private static String help(Ansi ansi, String command) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Main m = new Main();
        m.out = new PrintStream(out, true);
        m.err = new PrintStream(new ByteArrayOutputStream(), true);
        String[] args = command.isEmpty() ? new String[] {"--help"} : new String[] {command, "--help"};
        assertEquals(0, Main.run(m, Map.of(), ansi, args));
        return out.toString(java.nio.charset.StandardCharsets.UTF_8);
    }

    /** AC-01: each action on its own line, its arguments beside it, what it does after them, wrapped under it. */
    @Test
    void actionsAreOnePerLine() {
        String models = help(Ansi.OFF, "models");
        assertActions(models, ModelsCommand.ACTIONS);
        assertActions(help(Ansi.OFF, "tools"), ToolsCommand.ACTIONS);
        assertTrue(models.contains("Usage: jharness models [-hV] [--yes] [ACTION] [NAME]"), models);
        assertFalse(models.contains("Arguments:"), "the actions take the arguments' place: " + models);
    }

    private static void assertActions(String help, List<String[]> actions) {
        List<String> lines = help.lines().toList();
        int at = lines.indexOf("Actions:");
        assertTrue(at > 0 && lines.get(at - 1).isEmpty(), help);
        int column = -1;
        int row = at + 1;
        for (String[] a : actions) {
            String line = lines.get(row);
            assertTrue(line.startsWith("  " + a[0] + "  "), "one action per line: " + line);
            int c = line.indexOf(a[1].split(" ")[0], a[0].length() + 2);
            assertTrue(column < 0 || c == column, "descriptions line up: " + help);
            column = c;
            row++;
            while (row < lines.size() && lines.get(row).startsWith(" ".repeat(column + 2))) {
                row++;
            }
        }
        assertEquals("", lines.get(row), "a blank line ends the section: " + help);
        assertEquals("Options:", lines.get(row + 1), help);
    }

    /** AC-02: a blank line and a heading before each section, on every command. */
    @Test
    void everySectionHasAHeading() {
        for (String c : COMMANDS) {
            String h = help(Ansi.OFF, c);
            List<String> lines = h.lines().toList();
            int options = lines.indexOf("Options:");
            assertTrue(options > 0 && lines.get(options - 1).isEmpty(), c + ": " + h);
            int description = lines.indexOf("") + 1;
            assertFalse(
                    lines.get(description).startsWith(" ")
                            || lines.get(description).endsWith(":"),
                    c + ": the description follows the usage after a blank line: " + h);
            if (Stream.of("log", "usage", "view").anyMatch(c::equals)) {
                int args = lines.indexOf("Arguments:");
                assertTrue(
                        args > 0
                                && lines.get(args - 1).isEmpty()
                                && lines.get(args + 1).contains("[SESSION]"),
                        c + ": " + h);
            }
        }
        String main = help(Ansi.OFF, "");
        int commands = main.lines().toList().indexOf("Commands:");
        assertTrue(commands > 0 && main.lines().toList().get(commands - 1).isEmpty(), main);
    }

    /** AC-03: every line fits 80 columns, and no path, file name or option is split across two lines. */
    @Test
    void nothingIsCutOrSplit() {
        CommandLine cl = new CommandLine(new Main());
        for (String c : COMMANDS) {
            String h = help(Ansi.OFF, c);
            h.lines().forEach(l -> assertTrue(l.length() <= 80, c + ": too wide: " + l));
            CommandSpec spec = c.isEmpty()
                    ? cl.getCommandSpec()
                    : cl.getSubcommands().get(c).getCommandSpec();
            for (String word : words(spec)) {
                assertTrue(h.lines().anyMatch(l -> l.contains(word)), c + ": \"" + word + "\" is split: " + h);
            }
        }
    }

    /** The words of a command's texts that a break inside would garble: those with a dot, slash or dash inside. */
    private static List<String> words(CommandSpec spec) {
        List<String> texts = new ArrayList<>(List.of(spec.usageMessage().description()));
        spec.options().forEach(o -> texts.addAll(List.of(o.description())));
        spec.positionalParameters().forEach(p -> texts.addAll(List.of(p.description())));
        spec.subcommands()
                .values()
                .forEach(s -> texts.add(s.getCommandSpec().usageMessage().description()[0]));
        if (spec.userObject() instanceof HelpLayout.Actions a) {
            a.actions().forEach(x -> texts.add(x[1]));
        }
        List<String> words = new ArrayList<>();
        for (String t : texts) {
            for (String w : t.split("\\s+")) {
                String v = w.replaceAll("^[(\"]+|[.,;:)\"]+$", "");
                if (v.length() > 2 && v.substring(1, v.length() - 1).matches(".*[./-].*")) {
                    words.add(v);
                }
            }
        }
        return words;
    }

    /** AC-01: with colors on, an action's name is bold and its arguments yellow, like commands and parameters. */
    @Test
    void actionsKeepTheColors() {
        String h = help(Ansi.ON, "models");
        assertTrue(h.contains("\u001b[1mpull\u001b[21m\u001b[0m \u001b[33mNAME\u001b[39m\u001b[0m"), h);
    }
}
