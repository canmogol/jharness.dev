package dev.jharness.cli;

import java.util.Map;
import org.jline.utils.AttributedStyle;

/**
 * Spec 121: a theme's colors as terminal escape sequences: 24-bit when the terminal says it takes them
 * ({@code COLORTERM=truecolor} or {@code 24bit}), else the nearest of xterm's 256 colors.
 */
final class TermColors {

    private TermColors() {}

    static boolean truecolor(Map<String, String> env) {
        String c = env.get("COLORTERM");
        return c != null && (c.equalsIgnoreCase("truecolor") || c.equalsIgnoreCase("24bit"));
    }

    /** The SGR sequence that sets the foreground to {@code rgb}. */
    static String fg(int rgb, boolean truecolor) {
        if (truecolor) {
            return "\u001b[38;2;" + (rgb >> 16 & 0xff) + ";" + (rgb >> 8 & 0xff) + ";" + (rgb & 0xff) + "m";
        }
        return "\u001b[38;5;" + nearest256(rgb) + "m";
    }

    /** The same color for JLine's status rows. */
    static AttributedStyle style(int rgb, boolean truecolor) {
        return truecolor
                ? AttributedStyle.DEFAULT.foregroundRgb(rgb)
                : AttributedStyle.DEFAULT.foreground(nearest256(rgb));
    }

    private static final int[] LEVELS = {0, 95, 135, 175, 215, 255};

    /**
     * The nearest of xterm's colors 16 to 255: the 6×6×6 cube and the 24 grays. Colors 0 to 15 are left out, since terminals
     * change them with their own themes.
     */
    static int nearest256(int rgb) {
        int r = rgb >> 16 & 0xff;
        int g = rgb >> 8 & 0xff;
        int b = rgb & 0xff;
        int ri = level(r);
        int gi = level(g);
        int bi = level(b);
        int cube = 16 + 36 * ri + 6 * gi + bi;
        int cubeDist = dist(r, g, b, LEVELS[ri], LEVELS[gi], LEVELS[bi]);
        int grayIndex = Math.clamp(Math.round(((r + g + b) / 3 - 8) / 10.0f), 0, 23);
        int gray = 8 + 10 * grayIndex;
        return dist(r, g, b, gray, gray, gray) < cubeDist ? 232 + grayIndex : cube;
    }

    private static int level(int v) {
        int best = 0;
        for (int i = 1; i < LEVELS.length; i++) {
            if (Math.abs(LEVELS[i] - v) < Math.abs(LEVELS[best] - v)) {
                best = i;
            }
        }
        return best;
    }

    /** A weighted distance: the eye tells green apart best, then red, then blue. */
    private static int dist(int r1, int g1, int b1, int r2, int g2, int b2) {
        int dr = r1 - r2;
        int dg = g1 - g2;
        int db = b1 - b2;
        return 3 * dr * dr + 4 * dg * dg + 2 * db * db;
    }
}
