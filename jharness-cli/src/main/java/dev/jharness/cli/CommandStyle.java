package dev.jharness.cli;

import dev.jharness.agent.AgentLoop;
import dev.jharness.sandbox.Checkpoints;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 195: the colors of the built-in slash commands' output, from the theme's roles through {@link Styler}. Each
 * method returns text for {@link Tui#raw}: {@link Styler} escapes what it paints, and with color off the text is the same
 * as the plain line {@link Tui#out} would print.
 *
 * <ul>
 *   <li>heading: section titles and a line's label ({@code Mode:});
 *   <li>code: names, the current value, a {@code /help} row's command or key;
 *   <li>dim: notes and "nothing to do";
 *   <li>step: something done;
 *   <li>warning: not done, a usage line, a nearly full context;
 *   <li>error: a failure.
 * </ul>
 */
final class CommandStyle {

    private CommandStyle() {}

    /** A {@code /help} row: two spaces, the command or key, then the description after two or more spaces. */
    private static final Pattern ROW = Pattern.compile("^( {2})(\\S.*?)(\\s{2,}\\S.*)?$");
    /** A row without two spaces before its description, such as {@code /network reload re-read …}: its first word. */
    private static final Pattern FIRST_WORD = Pattern.compile("^( {2})(\\S+)( .*)$");

    /** {@code /help}'s text, already wrapped: titles in the heading color, each row's command or key in the code color. */
    static String help(Styler s, String text) {
        StringBuilder b = new StringBuilder(text.length() + 512);
        String[] lines = text.split("\n", -1);
        for (int i = 0; i < lines.length; i++) {
            if (i > 0) {
                b.append('\n');
            }
            b.append(helpLine(s, lines[i]));
        }
        return b.toString();
    }

    /** One line of {@code /help}: a title, a row or a continuation (more than two spaces in, left as it is). */
    static String helpLine(Styler s, String line) {
        if (line.isEmpty()) {
            return line;
        }
        if (!line.startsWith(" ")) {
            return s.heading(line);
        }
        if (line.startsWith("   ")) {
            return s.plain(line);
        }
        Matcher m = ROW.matcher(line);
        if (m.matches() && m.group(3) != null) {
            return m.group(1) + s.code(m.group(2)) + s.plain(m.group(3));
        }
        Matcher w = FIRST_WORD.matcher(line);
        if (w.matches()) {
            return w.group(1) + s.code(w.group(2)) + s.plain(w.group(3));
        }
        return line.length() > 2 ? "  " + s.code(line.substring(2)) : line;
    }

    /** {@code Label: value (note)}: the label in the heading color, the value in the code color, the note dim. */
    static String field(Styler s, String label, String value, String note) {
        return s.heading(label) + " " + s.code(value) + s.dim(note);
    }

    /** A line such as {@code Instructions: AGENTS.md}: the label up to the first {@code ": "} in the heading color. */
    static String labeled(Styler s, String line) {
        int at = line.indexOf(": ");
        if (at < 0) {
            return s.plain(line);
        }
        return s.heading(line.substring(0, at + 1)) + s.plain(line.substring(at + 1));
    }

    /**
     * Spec 195: a context is nearly full from the point where automatic compaction starts for the window (D-077's
     * threshold), whether or not compaction is on; a price tier's lower threshold (spec 204) isn't the window filling up.
     */
    static boolean nearlyFull(AgentLoop.ContextUsage c) {
        return c.tokens() >= c.windowThreshold();
    }

    /** {@code /context}'s first line: the count in the warning color when {@link #nearlyFull}, the compaction note dim. */
    static String context(Styler s, AgentLoop.ContextUsage c) {
        String count = String.format(
                "%s%,d of %,d tokens (%d%%)",
                c.estimated() ? "about " : "", c.tokens(), c.window(), (int)
                        Math.round(100.0 * c.tokens() / c.window()));
        String note = c.autoCompact() ? " · " + CommandRouter.compactsAt(c) : " · automatic compaction is off";
        return s.heading("Context:") + " " + (nearlyFull(c) ? s.warn(count) : s.plain(count)) + s.dim(note);
    }

    /** One {@code /model} row: the current profile's name in the heading color, the others' in the code color. */
    static String profile(Styler s, String line, boolean current) {
        // As CommandRouter.profileLine builds it: the mark, the name, then two spaces before the provider.
        String mark = line.substring(0, 2);
        int end = line.indexOf("  ", 2);
        String name = end < 0 ? line.substring(2) : line.substring(2, end);
        String rest = end < 0 ? "" : line.substring(end);
        int extra = rest.indexOf("  prompt cache ");
        if (extra < 0) {
            extra = rest.indexOf("  bodies logged");
        }
        String main = extra < 0 ? rest : rest.substring(0, extra);
        String tail = extra < 0 ? "" : rest.substring(extra);
        return (current ? s.heading(mark + name) : mark + s.code(name)) + s.plain(main) + s.dim(tail);
    }

    /** The message of {@code /undo} or {@code /rewind}: done in full in the step color, partly or not at all in the warning color. */
    static String restore(Styler s, Checkpoints.Restore r) {
        String m = r.message();
        if (r.turns().isEmpty()) {
            return s.dim(m);
        }
        boolean clean = r.done()
                && r.again().isEmpty()
                && r.blocked().isEmpty()
                && r.notRestorable().isEmpty()
                && r.gitOps().isEmpty();
        return clean ? s.step(m) : s.warn(m);
    }

    /** {@code /compact}'s result: compacted in the step color, nothing to do dim, a failure in the error color. */
    static String compacted(Styler s, String said) {
        if (said.startsWith("Compacted")) {
            return s.step(said);
        }
        return said.startsWith("Nothing") ? s.dim(said) : s.error(said);
    }
}
