package dev.jharness.process;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;

/**
 * Checks the names in git's messages against the file policy within bounds. A server can put any amount of text into them, and
 * each check of a name looks at the disk. So answers are remembered, and past a number of looks, the call's time or an
 * interrupt (Esc) a name counts as hidden: what wasn't checked is never shown.
 */
final class NameChecks implements Predicate<String> {

    /** Looks at the disk for the messages of one call. */
    static final int MAX_LOOKS = 10_000;

    /**
     * Stretches of text tried as a name for one call: some times what the longest output needs that is made of ordinary
     * messages.
     */
    static final int MAX_TRIES = 500_000;

    /** The longest line that is checked, longer than any path git takes. */
    static final int MAX_LINE = 4096;

    private final Predicate<String> hides;
    private final long deadline;
    private final int maxLooks;
    private final Map<String, Boolean> known = new HashMap<>();
    private int tries;
    private boolean missed;

    /** @param deadline when the call's time ends, as {@link System#nanoTime} */
    NameChecks(Predicate<String> hides, long deadline, int maxLooks) {
        this.hides = hides;
        this.deadline = deadline;
        this.maxLooks = maxLooks;
    }

    /** Whether the policy hides this name, or it can't be checked any more ({@link #missed}). */
    @Override
    public boolean test(String name) {
        if (System.nanoTime() - deadline >= 0 || Thread.currentThread().isInterrupted()) {
            missed = true;
            return true;
        }
        Boolean had = known.get(name);
        if (had != null) {
            return had;
        }
        if (known.size() >= maxLooks) {
            missed = true;
            return true;
        }
        boolean hidden = hides.test(name);
        known.put(name, hidden);
        return hidden;
    }

    /** Whether one more stretch of text may be tried as a name; when not, it counts as unchecked. */
    boolean tries() {
        if (tries >= MAX_TRIES) {
            missed = true;
            return false;
        }
        tries++;
        return true;
    }

    /** Whether a name went unchecked. */
    boolean missed() {
        return missed;
    }

    /**
     * The text with every line as {@code shown} gives it, null for one to leave out. Lines that couldn't be checked are
     * replaced by their number. The last lines go first: they are the ones the model gets of a long output.
     *
     * @param cutStart whether the text starts inside a line; that line can't be checked, since a name may be cut in two
     * @param cutEnd whether it ends inside one
     */
    String lines(String text, boolean cutStart, boolean cutEnd, UnaryOperator<String> shown) {
        String[] all = text.split("(?<=\n)", -1);
        List<String> out = new ArrayList<>();
        int unchecked = 0;
        for (int i = all.length - 1; i >= 0; i--) {
            String line = all[i];
            if (line.isEmpty()) {
                continue;
            }
            boolean ends = line.endsWith("\n");
            missed = cutStart && i == 0 || cutEnd && i == all.length - 1 && !ends;
            String s = missed ? null : shown.apply(ends ? line.substring(0, line.length() - 1) : line);
            if (missed) {
                unchecked++;
                continue;
            }
            if (unchecked > 0) {
                out.add(notShown(unchecked));
                unchecked = 0;
            }
            if (s != null) {
                out.add(ends ? s + "\n" : s);
            }
        }
        if (unchecked > 0) {
            out.add(notShown(unchecked));
        }
        return String.join("", out.reversed());
    }

    /** Whether the line is short enough to check; one that isn't counts as unchecked. */
    boolean fits(String line) {
        missed |= line.length() > MAX_LINE;
        return line.length() <= MAX_LINE;
    }

    private static String notShown(int lines) {
        return "(" + lines + (lines == 1 ? " line" : " lines") + NOT_SHOWN + ")\n";
    }

    /** Ends what stands for lines that couldn't be checked. */
    static final String NOT_SHOWN = " not shown: too much text to check for names of hidden files";
}
