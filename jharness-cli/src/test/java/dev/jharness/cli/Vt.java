package dev.jharness.cli;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Spec 151: a small terminal screen for tests. It plays the bytes a TUI wrote (as {@code xterm-256color}) onto a grid
 * and gives the rows' text, so a test can see what is on screen rather than which bytes went out. It knows what JLine's
 * line reader and status area send: printable text with autowrap, CR, LF, BS, cursor moves, save and restore, the scroll
 * region, erasing, inserting and deleting lines and characters. Colors and modes are skipped; every character is one
 * column wide. Spec 182: the DEC line-drawing set (JLine's status border) shows as box characters, and
 * {@link #logicalLines()} joins the rows autowrap split, so a frame doesn't depend on where a long path wrapped.
 */
final class Vt {

    private final int cols;
    private final int rows;
    private final char[][] grid;
    private int row;
    private int col;
    private boolean wrapNext;
    private int top;
    private int bottom;
    private int savedRow;
    private int savedCol;
    /** Spec 182: rows that autowrap continued on the next row. */
    private boolean[] wrapped;
    /** Spec 182: G0 is the DEC special graphics set ({@code ESC ( 0}). */
    private boolean graphics;

    static final String DEC_FROM = "jklmnqtuvwx";
    static final String DEC_TO = "┘┐┌└┼─├┤┴┬│";

    Vt(int cols, int rows) {
        this.cols = cols;
        this.rows = rows;
        grid = new char[rows][cols];
        for (char[] r : grid) {
            Arrays.fill(r, ' ');
        }
        bottom = rows - 1;
        wrapped = new boolean[rows];
    }

    /** The screen after {@code bytes} (UTF-8), written from the start onto an empty screen. */
    static List<String> play(int cols, int rows, byte[] bytes) {
        Vt vt = new Vt(cols, rows);
        vt.write(new String(bytes, StandardCharsets.UTF_8));
        return vt.lines();
    }

    /** Spec 182: the screen after {@code bytes} as logical lines: rows autowrap split are joined, trailing spaces removed. */
    static List<String> playLogical(int cols, int rows, byte[] bytes) {
        Vt vt = new Vt(cols, rows);
        vt.write(new String(bytes, StandardCharsets.UTF_8));
        return vt.logicalLines();
    }

    /** Spec 182: the rows' text with each row autowrap continued joined to the next one. */
    List<String> logicalLines() {
        List<String> out = new ArrayList<>();
        StringBuilder line = new StringBuilder();
        for (int r = 0; r < rows; r++) {
            line.append(grid[r]);
            if (!wrapped[r] || r == rows - 1) {
                out.add(line.toString().stripTrailing());
                line.setLength(0);
            }
        }
        return out;
    }

    /** The rows' text, trailing spaces removed. */
    List<String> lines() {
        List<String> out = new ArrayList<>(rows);
        for (char[] r : grid) {
            out.add(new String(r).stripTrailing());
        }
        return out;
    }

    void write(String s) {
        int i = 0;
        while (i < s.length()) {
            char c = s.charAt(i);
            if (c == 0x1b && i + 1 < s.length()) {
                i = escape(s, i + 1);
                continue;
            }
            switch (c) {
                case '\r' -> {
                    col = 0;
                    wrapNext = false;
                }
                case '\n', 0x0b, 0x0c -> lineFeed();
                case '\b' -> {
                    col = Math.max(0, col - 1);
                    wrapNext = false;
                }
                case '\t' -> col = Math.min(cols - 1, (col / 8 + 1) * 8);
                case 0x07, 0x0e, 0x0f, 0x00 -> {
                    // Bell, charset shifts and NUL show nothing.
                }
                default -> put(c);
            }
            i++;
        }
    }

    private void put(char c) {
        if (c < 0x20) {
            return;
        }
        if (wrapNext) {
            col = 0;
            wrapped[row] = true;
            lineFeed();
            wrapNext = false;
        }
        if (graphics && DEC_FROM.indexOf(c) >= 0) {
            c = DEC_TO.charAt(DEC_FROM.indexOf(c));
        }
        grid[row][col] = c;
        if (col == cols - 1) {
            wrapNext = true;
        } else {
            col++;
        }
    }

    private void lineFeed() {
        wrapNext = false;
        if (row == bottom) {
            scrollUp(top, bottom, 1);
        } else if (row < rows - 1) {
            row++;
        }
    }

    private void scrollUp(int from, int to, int n) {
        for (int k = 0; k < n; k++) {
            for (int r = from; r < to; r++) {
                grid[r] = grid[r + 1];
                wrapped[r] = wrapped[r + 1];
            }
            grid[to] = blank();
            wrapped[to] = false;
        }
    }

    private void scrollDown(int from, int to, int n) {
        for (int k = 0; k < n; k++) {
            for (int r = to; r > from; r--) {
                grid[r] = grid[r - 1];
                wrapped[r] = wrapped[r - 1];
            }
            grid[from] = blank();
            wrapped[from] = false;
        }
    }

    private char[] blank() {
        char[] r = new char[cols];
        Arrays.fill(r, ' ');
        return r;
    }

    /** Reads one escape sequence starting after ESC; returns the index after it. */
    private int escape(String s, int i) {
        char c = s.charAt(i);
        switch (c) {
            case '[' -> {
                return csi(s, i + 1);
            }
            case ']' -> {
                // OSC: up to BEL or ESC \.
                int j = i + 1;
                while (j < s.length()
                        && s.charAt(j) != 0x07
                        && !(s.charAt(j) == 0x1b && j + 1 < s.length() && s.charAt(j + 1) == '\\')) {
                    j++;
                }
                return j < s.length() && s.charAt(j) == 0x07 ? j + 1 : j + 2;
            }
            case '7' -> {
                savedRow = row;
                savedCol = col;
            }
            case '8' -> {
                row = savedRow;
                col = savedCol;
                wrapNext = false;
            }
            case 'M' -> {
                if (row == top) {
                    scrollDown(top, bottom, 1);
                } else if (row > 0) {
                    row--;
                }
            }
            case 'D' -> lineFeed();
            case 'E' -> {
                col = 0;
                lineFeed();
            }
            case '(' -> {
                if (i + 1 < s.length()) {
                    graphics = s.charAt(i + 1) == '0';
                }
                return i + 2;
            }
            case ')', '*', '+', '#', '%' -> {
                return i + 2;
            }
            default -> {
                // ESC = and ESC > (keypad modes) and others change nothing on screen.
            }
        }
        return i + 1;
    }

    private int csi(String s, int i) {
        int j = i;
        while (j < s.length() && (s.charAt(j) < 0x40 || s.charAt(j) > 0x7e)) {
            j++;
        }
        if (j >= s.length()) {
            return j;
        }
        String body = s.substring(i, j);
        char cmd = s.charAt(j);
        boolean priv = !body.isEmpty() && "?<=>".indexOf(body.charAt(0)) >= 0;
        if (priv || body.contains(" ") || body.contains("$") || "mnhlt".indexOf(cmd) >= 0) {
            // Colors, reports, private modes (cursor, bracketed paste, synchronized updates) and the like change
            // nothing
            // here, and keep a pending wrap at the right margin.
            return j + 1;
        }
        String[] parts = body.isEmpty() ? new String[0] : body.split(";", -1);
        int[] p = new int[parts.length];
        for (int k = 0; k < parts.length; k++) {
            String part = parts[k].replaceAll("[^0-9].*", "");
            p[k] = part.isEmpty() ? 0 : Integer.parseInt(part);
        }
        int n = Math.max(1, arg(p, 0, 1));
        wrapNext = false;
        switch (cmd) {
            case 'A' -> row = Math.max(row >= top ? top : 0, row - n);
            case 'B' -> row = Math.min(row <= bottom ? bottom : rows - 1, row + n);
            case 'C' -> col = Math.min(cols - 1, col + n);
            case 'D' -> col = Math.max(0, col - n);
            case 'E' -> {
                row = Math.min(rows - 1, row + n);
                col = 0;
            }
            case 'F' -> {
                row = Math.max(0, row - n);
                col = 0;
            }
            case 'G', '`' -> col = clamp(n - 1, cols);
            case 'd' -> row = clamp(n - 1, rows);
            case 'H', 'f' -> {
                row = clamp(arg(p, 0, 1) - 1, rows);
                col = clamp(arg(p, 1, 1) - 1, cols);
            }
            case 'J' -> {
                int m = arg(p, 0, 0);
                if (m == 0) {
                    Arrays.fill(grid[row], col, cols, ' ');
                    for (int r = row + 1; r < rows; r++) {
                        grid[r] = blank();
                        wrapped[r] = false;
                    }
                } else if (m == 1) {
                    Arrays.fill(grid[row], 0, Math.min(cols, col + 1), ' ');
                    for (int r = 0; r < row; r++) {
                        grid[r] = blank();
                        wrapped[r] = false;
                    }
                } else {
                    for (int r = 0; r < rows; r++) {
                        grid[r] = blank();
                        wrapped[r] = false;
                    }
                }
                wrapped[row] = false;
            }
            case 'K' -> {
                wrapped[row] = false;
                int m = arg(p, 0, 0);
                if (m == 0) {
                    Arrays.fill(grid[row], col, cols, ' ');
                } else if (m == 1) {
                    Arrays.fill(grid[row], 0, Math.min(cols, col + 1), ' ');
                } else {
                    grid[row] = blank();
                }
            }
            case 'L' -> {
                if (row >= top && row <= bottom) {
                    scrollDown(row, bottom, Math.min(n, bottom - row + 1));
                }
            }
            case 'M' -> {
                if (row >= top && row <= bottom) {
                    scrollUp(row, bottom, Math.min(n, bottom - row + 1));
                }
            }
            case 'S' -> scrollUp(top, bottom, n);
            case 'T' -> scrollDown(top, bottom, n);
            case 'P' -> {
                char[] r = grid[row];
                int k = Math.min(n, cols - col);
                System.arraycopy(r, col + k, r, col, cols - col - k);
                Arrays.fill(r, cols - k, cols, ' ');
            }
            case '@' -> {
                char[] r = grid[row];
                int k = Math.min(n, cols - col);
                System.arraycopy(r, col, r, col + k, cols - col - k);
                Arrays.fill(r, col, col + k, ' ');
            }
            case 'X' -> Arrays.fill(grid[row], col, Math.min(cols, col + n), ' ');
            case 'r' -> {
                int t = arg(p, 0, 1) - 1;
                int b = Math.min(rows, arg(p, 1, rows)) - 1;
                if (t < b) {
                    top = Math.max(0, t);
                    bottom = b;
                }
                row = 0;
                col = 0;
            }
            case 's' -> {
                savedRow = row;
                savedCol = col;
            }
            case 'u' -> {
                row = savedRow;
                col = savedCol;
            }
            default -> {
                // Others change nothing on screen.
            }
        }
        return j + 1;
    }

    private static int arg(int[] p, int k, int dflt) {
        return k < p.length && p[k] != 0 ? p[k] : dflt;
    }

    private static int clamp(int v, int max) {
        return Math.max(0, Math.min(max - 1, v));
    }
}
