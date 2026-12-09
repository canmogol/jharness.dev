package dev.jharness.sandbox;

import java.util.Arrays;
import java.util.List;

import com.github.difflib.DiffUtils;
import com.github.difflib.UnifiedDiffUtils;
import com.github.difflib.patch.Patch;

/** Unified diffs for review (US-2.3), cut at {@link #MAX_LINES}. Lines are counted as git counts them (spec 124). */
public final class Diffs {

    public static final int MAX_LINES = 200;
    /** git's line after a last line that has no newline. */
    static final String NO_NEWLINE = "\\ No newline at end of file";
    /** Marks that last line while diffing, so "a" and "a\n" differ; no text file holds it. */
    private static final String UNTERMINATED = "\u0000" + NO_NEWLINE;

    /** A hunk range of one line, such as "+3,1 ". */
    private static final java.util.regex.Pattern ONE_LINE = java.util.regex.Pattern.compile("([-+][0-9]+),1 ");

    private Diffs() {}

    /**
     * @param before null for a new file
     * @param after null for a removed file
     */
    public static String unified(String path, String before, String after) {
        List<String> a = lines(before);
        List<String> b = lines(after);
        Patch<String> patch = DiffUtils.diff(a, b);
        String from = before == null ? "/dev/null" : "a/" + path;
        String to = after == null ? "/dev/null" : "b/" + path;
        if (patch.getDeltas().isEmpty()) {
            // A new or removed empty file has no lines, but it is still a change.
            return before == null || after == null ? "--- " + from + "\n+++ " + to + "\n" : "";
        }
        List<String> lines = new java.util.ArrayList<>();
        for (String l : UnifiedDiffUtils.generateUnifiedDiff(from, to, a, patch, 3)) {
            if (l.startsWith("@@ ")) {
                lines.add(ONE_LINE.matcher(l).replaceAll("$1 ")); // git writes a one-line range as "+1", not "+1,1"
            } else if (l.endsWith(UNTERMINATED)) {
                lines.add(l.substring(0, l.length() - UNTERMINATED.length()));
                lines.add(NO_NEWLINE);
            } else {
                lines.add(l);
            }
        }
        if (lines.size() > MAX_LINES) {
            int more = lines.size() - MAX_LINES;
            lines = new java.util.ArrayList<>(lines.subList(0, MAX_LINES));
            lines.add("[" + more + " more diff lines]");
        }
        return String.join("\n", lines) + "\n";
    }

    /** A file's lines as git sees them: a newline ends a line, so "new\n" is one line and "" none. */
    private static List<String> lines(String text) {
        if (text == null || text.isEmpty()) {
            return List.of();
        }
        boolean ended = text.endsWith("\n");
        List<String> l = new java.util.ArrayList<>(Arrays.asList((ended ? text.substring(0, text.length() - 1) : text).split("\n", -1)));
        if (!ended) {
            l.set(l.size() - 1, l.getLast() + UNTERMINATED);
        }
        return l;
    }
}
