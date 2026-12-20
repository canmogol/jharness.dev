package dev.jharness.cli;

import java.util.ArrayList;
import java.util.List;

/**
 * Spec 081: a Markdown table for the terminal, as {@code /extensions} prints it. The first column (the name or signature)
 * is yellow with colors on; the second (the description) is cut with "…" so the table fits the terminal; the others are
 * cut only when the table still doesn't fit. A narrower table's description is widened, so every table is as wide as the
 * terminal (spec 088). Cells are escaped, newlines become spaces and {@code |} is escaped.
 */
final class Table {

    static final String YELLOW = "\u001b[33m";
    static final String RESET = "\u001b[0m";
    static final int MIN_DESCRIPTION = 20;

    private Table() {}

    /**
     * @param width the terminal's width; the lines are kept one shorter
     * @return the lines, header and separator first
     */
    static List<String> render(List<String> headers, List<List<String>> rows, int width, boolean color) {
        return render(headers, rows, width, color ? YELLOW : null);
    }

    /** Spec 121: the first column in {@code first}, the theme's code color, or plain when it is null. */
    static List<String> render(List<String> headers, List<List<String>> rows, int width, String first) {
        boolean color = first != null;
        int n = headers.size();
        List<List<String>> cells = new ArrayList<>();
        cells.add(headers.stream().map(Table::cell).toList());
        for (List<String> r : rows) {
            List<String> c = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                c.add(cell(i < r.size() ? r.get(i) : ""));
            }
            cells.add(c);
        }
        int[] w = new int[n];
        for (List<String> r : cells) {
            for (int i = 0; i < n; i++) {
                w[i] = Math.max(w[i], Math.max(3, r.get(i).length()));
            }
        }
        // "| a | b | c |": each column adds its width and 3; the line ends with one "|".
        int room = Math.max(40, width) - 1;
        int over = total(w) - room;
        if (over > 0 && n > 1) {
            int cut = Math.min(over, w[1] - MIN_DESCRIPTION);
            if (cut > 0) {
                w[1] -= cut;
                over -= cut;
            }
        }
        for (int i = n - 1; over > 0 && i >= 0; i--) {
            if (i == 1) {
                continue;
            }
            int cut = Math.min(over, w[i] - 12);
            if (cut > 0) {
                w[i] -= cut;
                over -= cut;
            }
        }
        if (over < 0 && n > 1) {
            // Spec 088: the description takes the room left, so every table is as wide as the terminal.
            w[1] -= over;
        }
        List<String> out = new ArrayList<>();
        for (int r = 0; r < cells.size(); r++) {
            StringBuilder b = new StringBuilder("|");
            for (int i = 0; i < n; i++) {
                String t = fit(cells.get(r).get(i), w[i]);
                String padded = t + " ".repeat(w[i] - t.length());
                b.append(' ')
                        .append(color && i == 0 && r > 0 ? first + padded + RESET : padded)
                        .append(" |");
            }
            out.add(b.toString());
            if (r == 0) {
                StringBuilder sep = new StringBuilder("|");
                for (int i = 0; i < n; i++) {
                    sep.append(' ').append("-".repeat(w[i])).append(" |");
                }
                out.add(sep.toString());
            }
        }
        return out;
    }

    private static int total(int[] w) {
        int t = 1;
        for (int x : w) {
            t += x + 3;
        }
        return t;
    }

    private static String cell(String s) {
        return TerminalSafe.escape(s == null ? "" : s.strip().replaceAll("\\s+", " "))
                .replace("|", "\\|");
    }

    private static String fit(String s, int w) {
        return s.length() <= w ? s : s.substring(0, Math.max(0, w - 1)) + "…";
    }
}
