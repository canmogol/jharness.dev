package dev.jharness.cli;

import java.io.PrintStream;

/**
 * Spec 087: a download's progress. On a terminal it is one line redrawn in place, {@code 125 of 449 MB (27%)}; elsewhere,
 * such as a log file, one line at each tenth, so the output stays readable.
 */
final class Progress {

    private final PrintStream to;
    private final boolean terminal;
    private final long total;
    private long shown = -1;
    private boolean drawn;

    /**
     * @param to the unescaped stream: the line is only numbers, and the escaping stream would drop the carriage return
     * @param terminal redraw in place
     * @param total the size in bytes
     */
    Progress(PrintStream to, boolean terminal, long total) {
        this.to = to;
        this.terminal = terminal;
        this.total = total;
    }

    /** Called with the bytes so far; draws when the shown value changes: each MB or percent on a terminal, each tenth elsewhere. */
    void update(long bytes) {
        long mb = bytes / 1_000_000;
        int percent = total <= 0 ? 0 : (int) Math.min(100, bytes * 100 / total);
        long step = terminal ? mb * 101 + percent : percent / 10;
        if (step == shown) {
            return;
        }
        shown = step;
        String line = "  " + mb + " of " + total / 1_000_000 + " MB (" + percent + "%)";
        if (terminal) {
            to.print("\r" + line);
            drawn = true;
        } else {
            to.println(line);
        }
        to.flush();
    }

    /** Ends the redrawn line, so what follows starts on a line of its own. */
    void done() {
        if (drawn) {
            to.println();
            drawn = false;
        }
        to.flush();
    }
}
