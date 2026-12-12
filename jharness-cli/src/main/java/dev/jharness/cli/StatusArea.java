package dev.jharness.cli;

import java.util.ArrayList;
import java.util.List;

import org.jline.utils.AttributedString;
import org.jline.utils.Status;

/**
 * Spec 151 (D-187): draws the status area's rows through JLine's {@link Status} so that every row ends up on screen.
 *
 * <p>{@code Status.update} only writes a row whose text differs from what its display holds for that row, and it holds the
 * rows by their place in the list. Two cases broke that, and each left a row blank until its text changed:
 *
 * <ol>
 *   <li>Growing. JLine makes room by scrolling the screen above the area up, so the rows already drawn stay where they
 *       were, but it then compares new row {@code i}, drawn {@code n} rows higher, with old row {@code i}. A row that is
 *       the same at the same place in the list, such as alpha's plugin row when bravo's comes under it, was taken as
 *       drawn, and its new place, emptied by the scroll, stayed blank.
 *   <li>A cleared screen. After {@code clear_screen} the display still holds the rows drawn before, so the next update
 *       with the same rows wrote nothing.
 * </ol>
 *
 * <p>Before such an update this first tells the display what really is on screen, with one update that isn't flushed:
 * when growing, the rows drawn before under as many blank rows as are added (where they now are, under the rows the
 * scroll emptied); after a clear, blank rows. The real update then compares with the screen as it is. Every call runs
 * under the line reader's lock, as every write to the terminal does, so nothing comes between the two.
 */
final class StatusArea {

    private final Status status;
    /** The rows of the last update, as {@code Status} keeps them. */
    private List<AttributedString> drawn = List.of();
    private boolean cleared;

    StatusArea(Status status) {
        this.status = status;
    }

    /** Draws {@code lines}, bottom row last; under the line reader's lock. */
    void update(List<AttributedString> lines) {
        if (cleared) {
            cleared = false;
            drawn = blanks(drawn.size());
            status.update(drawn, false);
        }
        int more = lines.size() - drawn.size();
        if (more > 0) {
            List<AttributedString> moved = new ArrayList<>(blanks(more));
            moved.addAll(drawn);
            status.update(moved, false);
        }
        status.update(lines);
        drawn = List.copyOf(lines);
    }

    /** The screen was just cleared, rows and all; under the line reader's lock. */
    void cleared() {
        cleared = true;
    }

    private static List<AttributedString> blanks(int n) {
        List<AttributedString> b = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            b.add(AttributedString.EMPTY);
        }
        return b;
    }
}
