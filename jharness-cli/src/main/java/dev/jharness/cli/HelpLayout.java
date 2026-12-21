package dev.jharness.cli;

import java.util.ArrayList;
import java.util.List;
import picocli.CommandLine;
import picocli.CommandLine.Help;
import picocli.CommandLine.Help.Ansi;
import picocli.CommandLine.Help.Column;
import picocli.CommandLine.Help.TextTable;
import picocli.CommandLine.Model.UsageMessageSpec;

/**
 * Spec 087: how {@code --help} is laid out. Each section after the synopsis starts after a blank line with a heading,
 * and a command whose first argument is one of a few actions lists them in an "Actions:" section, one per line, in
 * place of the argument list.
 */
final class HelpLayout {

    static final String ACTIONS = "actions";

    /** A command whose first argument picks what it does, such as {@code jharness models pull NAME}. */
    interface Actions {
        /** Each action: its usage, such as {@code "pull NAME"}, then what it does. */
        List<String[]> actions();
    }

    private HelpLayout() {}

    /** Sets the headings and the actions section on {@code cl} and every subcommand. */
    static void apply(CommandLine cl) {
        UsageMessageSpec u = cl.getCommandSpec().usageMessage();
        u.descriptionHeading("%n");
        u.parameterListHeading("%nArguments:%n");
        u.optionListHeading("%nOptions:%n");
        u.commandListHeading("%nCommands:%n");
        if (cl.getCommand() instanceof Actions a) {
            List<String> keys = new ArrayList<>(cl.getHelpSectionKeys());
            int at = keys.indexOf(UsageMessageSpec.SECTION_KEY_PARAMETER_LIST_HEADING);
            keys.remove(UsageMessageSpec.SECTION_KEY_PARAMETER_LIST_HEADING);
            keys.remove(UsageMessageSpec.SECTION_KEY_PARAMETER_LIST);
            keys.add(at, ACTIONS);
            cl.getHelpSectionMap().put(ACTIONS, help -> render(help, a.actions()));
            cl.setHelpSectionKeys(keys);
        }
        cl.getSubcommands().values().forEach(HelpLayout::apply);
    }

    /** The section: "Actions:", then each action's usage in the first column and what it does, wrapped, in the second. */
    static String render(Help help, List<String[]> actions) {
        Help.ColorScheme scheme = help.colorScheme();
        int labelWidth = actions.stream().mapToInt(a -> a[0].length()).max().orElse(0);
        int width = help.commandSpec().usageMessage().width();
        TextTable table = TextTable.forColumns(
                scheme,
                new Column(labelWidth + 2, 2, Column.Overflow.SPAN),
                new Column(width - labelWidth - 2, 2, Column.Overflow.WRAP));
        for (String[] a : actions) {
            table.addRowValues(label(scheme, a[0]), scheme.text(a[1]));
        }
        return String.format("%nActions:%n") + table;
    }

    /** The action's name as a command, its arguments as parameters: {@code pull} bold, {@code NAME} yellow. */
    private static Ansi.Text label(Help.ColorScheme scheme, String usage) {
        String[] words = usage.split(" ");
        Ansi.Text t = scheme.commandText(words[0]);
        for (int i = 1; i < words.length; i++) {
            t = t.concat(" ").concat(scheme.parameterText(words[i]));
        }
        return t;
    }
}
