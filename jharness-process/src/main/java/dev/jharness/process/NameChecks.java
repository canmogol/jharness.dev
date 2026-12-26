package dev.jharness.process;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;

/**
 * Checks the names in git's messages against the file policy within bounds. A server can put any amount of text into them. A
 * name that begins with nothing that is there is answered by the name alone, at little cost; for another one each part of it
 * is looked up on the disk. So answers are remembered, and past a number of parts or of names, the call's time or an interrupt
 * (Esc) a name counts as hidden: what wasn't checked is never shown.
 */
final class NameChecks implements Predicate<String> {

    /** Parts of paths looked up on the disk for the messages of one call: some 10,000 files of an ordinary project. */
    static final int MAX_PARTS = 40_000;

    /**
     * Stretches of text tried as a name for one call, each with every slash in it: several times what the longest output
     * needs in ordinary messages.
     */
    static final int MAX_TRIES = 500_000;

    /** The longest line that is checked, longer than any path git takes. */
    static final int MAX_LINE = 4096;

    /**
     * The most parts of a name that is checked; one with more counts as hidden. Tools and archives keep to the 260
     * characters of a path that Windows takes, which is at most 130 parts; no project comes near.
     */
    static final int MAX_DEPTH = 130;

    /** The answers remembered: enough for messages that repeat themselves, without keeping all of a long text. */
    private static final int REMEMBERED = 50_000;

    private final Predicate<String> hides;
    private final long deadline;
    private final int maxParts;
    private final Predicate<String> isThere;
    private final Map<String, Boolean> known = new HashMap<>();
    private int parts;
    private int tries;
    private boolean missed;

    /**
     * @param deadline when the call's time ends, as {@link System#nanoTime}
     * @param maxParts how many parts of paths may be looked up; with none no name is answered
     * @param isThere whether something is where a name begins, so that the disk has a say in the answer
     */
    NameChecks(Predicate<String> hides, long deadline, int maxParts, Predicate<String> isThere) {
        this.hides = hides;
        this.deadline = deadline;
        this.maxParts = maxParts;
        this.isThere = isThere;
    }

    /** Whether the policy hides this name, or it can't be checked any more ({@link #missed}). */
    @Override
    public boolean test(String name) {
        if (System.nanoTime() - deadline >= 0 || Thread.currentThread().isInterrupted() || maxParts == 0) {
            missed = true;
            return true;
        }
        Boolean had = known.get(name);
        if (had != null) {
            return had;
        }
        int n = partsOf(name);
        if (n > MAX_DEPTH) {
            return true;
        }
        if (isThere.test(name)) {
            if (parts + n > maxParts) {
                missed = true;
                return true;
            }
            parts += n;
        } else {
            tries += n - 1; // its first part was counted with the stretch
        }
        boolean hidden = hides.test(name);
        if (known.size() < REMEMBERED) {
            known.put(name, hidden);
        }
        return hidden;
    }

    /** Whether a name has more parts than any that is checked, those that {@code ..} takes back included. */
    static boolean tooDeep(String name) {
        return partsOf(name) > MAX_DEPTH;
    }

    private static int partsOf(String name) {
        int n = 1;
        for (int i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
            n++;
        }
        return n;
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
     * replaced by their number, and so are the first ones when there is no room for all. The last lines go first: they are the
     * ones the model gets of a long output.
     *
     * @param cutStart whether the text starts inside a line; that line can't be checked, since a name may be cut in two
     * @param cutEnd whether it ends inside one
     * @param max the most characters of the answer
     */
    String lines(String text, boolean cutStart, boolean cutEnd, int max, UnaryOperator<String> shown) {
        String[] all = text.split("(?<=\n)", -1);
        List<String> out = new ArrayList<>();
        int size = 0;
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
            if (s == null) {
                continue;
            }
            // Room for this line, for what stands for those before it, and for the lines above it.
            String more = (ends ? s + "\n" : s) + (unchecked > 0 ? notShown(unchecked) : "");
            boolean last = i == 0;
            if (size + more.length() + (last ? 0 : NOTE) > max) {
                unchecked += i + 1;
                break;
            }
            if (unchecked > 0) {
                out.add(notShown(unchecked));
                unchecked = 0;
            }
            out.add(ends ? s + "\n" : s);
            size += more.length();
        }
        if (unchecked > 0) {
            out.add(notShown(unchecked));
        }
        String joined = String.join("", out.reversed());
        return joined.length() <= max ? joined : joined.substring(0, max);
    }

    /** Whether the line is short enough to check; one that isn't counts as unchecked. */
    boolean fits(String line) {
        missed |= line.length() > MAX_LINE;
        return line.length() <= MAX_LINE;
    }

    private static String notShown(int lines) {
        return "(" + lines + (lines == 1 ? " line" : " lines") + NOT_SHOWN + ")\n";
    }

    /** The most characters of {@link #notShown}. */
    private static final int NOTE = 90;

    /** Ends what stands for lines that couldn't be checked. */
    static final String NOT_SHOWN = " not shown: too much text to check for names of hidden files";
}
