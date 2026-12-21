package dev.jharness.sandbox;

import com.github.difflib.DiffUtils;
import com.github.difflib.UnifiedDiffUtils;
import com.github.difflib.patch.ChangeDelta;
import com.github.difflib.patch.Chunk;
import com.github.difflib.patch.DeleteDelta;
import com.github.difflib.patch.InsertDelta;
import com.github.difflib.patch.Patch;
import java.util.Arrays;
import java.util.List;

/** Unified diffs for review (US-2.3), cut at {@link #MAX_LINES}. Lines are counted as git counts them (spec 124). */
public final class Diffs {

    public static final int MAX_LINES = 200;
    /**
     * Spec 169: past this many changed lines (after the lines both sides share at the start and end) the diff is one
     * hunk replacing them, not a minimal diff: the Myers diff takes time and memory in the lines times the changes, so a
     * rewritten large file pinned a CPU for minutes. The review shows only the first {@link #MAX_LINES} lines anyway.
     */
    static final int MAX_EXACT_LINES = 10_000;
    /**
     * Spec 169: the most characters of a line a diff shows. A file of one long line (minified code, data) put the whole
     * line in the diff, so its event, its approval and the session log each held the file.
     */
    public static final int MAX_LINE_CHARS = 2_000;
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
        Patch<String> patch = patch(a, b);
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
                lines.add(cut(l.substring(0, l.length() - UNTERMINATED.length())));
                lines.add(NO_NEWLINE);
            } else {
                lines.add(cut(l));
            }
        }
        if (lines.size() > MAX_LINES) {
            int more = lines.size() - MAX_LINES;
            lines = new java.util.ArrayList<>(lines.subList(0, MAX_LINES));
            lines.add("[" + more + " more diff lines]");
        }
        return String.join("\n", lines) + "\n";
    }

    /** A diff line cut after its sign and {@link #MAX_LINE_CHARS} characters, saying how many more there were. */
    private static String cut(String l) {
        int keep = MAX_LINE_CHARS + 1;
        return l.length() <= keep ? l : l.substring(0, keep) + "… [" + (l.length() - keep) + " more characters]";
    }

    /** The minimal patch, or one hunk for the changed middle when it is over {@link #MAX_EXACT_LINES} lines. */
    private static Patch<String> patch(List<String> a, List<String> b) {
        int head = 0;
        int most = Math.min(a.size(), b.size());
        while (head < most && a.get(head).equals(b.get(head))) {
            head++;
        }
        int tail = 0;
        while (tail < most - head && a.get(a.size() - 1 - tail).equals(b.get(b.size() - 1 - tail))) {
            tail++;
        }
        int removed = a.size() - head - tail;
        int added = b.size() - head - tail;
        if (removed + added <= MAX_EXACT_LINES) {
            return DiffUtils.diff(a, b);
        }
        Chunk<String> from = new Chunk<>(head, a.subList(head, head + removed));
        Chunk<String> to = new Chunk<>(head, b.subList(head, head + added));
        Patch<String> p = new Patch<>();
        p.addDelta(
                removed == 0
                        ? new InsertDelta<>(from, to)
                        : added == 0 ? new DeleteDelta<>(from, to) : new ChangeDelta<>(from, to));
        return p;
    }

    /** A file's lines as git sees them: a newline ends a line, so "new\n" is one line and "" none. */
    private static List<String> lines(String text) {
        if (text == null || text.isEmpty()) {
            return List.of();
        }
        boolean ended = text.endsWith("\n");
        List<String> l = new java.util.ArrayList<>(
                Arrays.asList((ended ? text.substring(0, text.length() - 1) : text).split("\n", -1)));
        if (!ended) {
            l.set(l.size() - 1, l.getLast() + UNTERMINATED);
        }
        return l;
    }
}
