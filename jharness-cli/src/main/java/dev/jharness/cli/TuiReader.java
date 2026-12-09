package dev.jharness.cli;

import java.util.Map;

import org.jline.reader.impl.LineReaderImpl;
import org.jline.terminal.Size;
import org.jline.terminal.Terminal;
import org.jline.utils.Status;

/**
 * JLine's line reader with a hook before it handles a resize while it reads (spec 058): JLine replaces the terminal's
 * WINCH handler during {@code readLine}, so the TUI's own handler doesn't run then.
 */
final class TuiReader extends LineReaderImpl {

    volatile Runnable beforeResize;

    /** Spec 067: the prompt to draw after a resize, whose line above the input follows the new width; null keeps it. */
    volatile java.util.function.Supplier<String> promptOnResize;

    TuiReader(Terminal terminal, String appName, Map<String, Object> variables) {
        super(terminal, appName, variables);
    }

    @Override
    protected synchronized void handleSignal(Terminal.Signal signal) {
        // The hook and the clearing write to the terminal, so they take the lock JLine draws under (see outputLock).
        lock.lock();
        try {
            Runnable r = beforeResize;
            if (signal == Terminal.Signal.WINCH && r != null) {
                r.run();
            }
            java.util.function.Supplier<String> p = promptOnResize;
            if (signal == Terminal.Signal.WINCH && p != null && isReading()) {
                setPrompt(p.get());
            }
            if (signal == Terminal.Signal.WINCH && isReading() && gridChanged() && statusShown()) {
                clearBelowPrompt();
            }
            super.handleSignal(signal);
        } finally {
            lock.unlock();
        }
    }

    /**
     * The lock JLine holds while it draws, which every other write to the terminal takes too. JLine's display writes its
     * bytes straight into the terminal's output buffer, past the terminal's writer and its lock, and that buffer isn't
     * thread-safe: a flush from another thread while a draw waited on a slow terminal (a small pty buffer, as on macOS)
     * sent the buffer a second time, so the prompt showed twice, the second copy after the first one's {@code > }.
     */
    java.util.concurrent.locks.Lock outputLock() {
        return lock;
    }

    private boolean gridChanged() {
        Size now = terminal.getBufferSize();
        return now.getRows() != size.getRows() || now.getColumns() != size.getColumns();
    }

    private boolean statusShown() {
        Status s = Status.getStatus(terminal, false);
        return s != null && s.size() > 0;
    }

    /**
     * Spec 117 (F-10): when the window narrows, the terminal rewraps the old prompt, so its thin line takes two rows. JLine
     * then moves up to the prompt's start and draws it again, but doesn't clear the rows under what it draws: the old
     * {@code > } line stayed on screen, and so did an empty row the rewrapped status line left. Clearing from the cursor's
     * row to the end of the screen first removes them; all of it is drawn again, the prompt by JLine and the status rows by
     * the status area's resize, which come next.
     */
    private void clearBelowPrompt() {
        terminal.writer().print("\r\u001b[J");
        terminal.writer().flush();
    }

    /**
     * Spec 112: the status area was just drawn with {@code rows} rows while the prompt reads, from a widget. Status keeps
     * the cursor on its line when the area grows or shrinks, so the next redisplay mustn't take the change for a scroll:
     * JLine then returns to the line's start and draws the whole prompt from there, which with the two-line prompt (the
     * thin line, then {@code > }) left a copy of the thin line on screen each time the waiting line came or went.
     */
    void statusDrawn(int rows) {
        lastStatusSize = rows;
    }

    /**
     * Draws the status area while the prompt doesn't read, and keeps a prompt from starting meanwhile; false, drawing
     * nothing, when it reads, so the caller draws through a widget. The size drawn is the one the next prompt starts from:
     * otherwise JLine takes rows that came between two reads (the waiting line, as a turn starts) for a scroll, returns to
     * the line's start and draws the whole prompt again, leaving a copy of its thin line.
     */
    boolean whenNotReading(Runnable draw) {
        lock.lock();
        try {
            if (reading) {
                return false;
            }
            draw.run();
            Status s = Status.getStatus(terminal, false);
            lastStatusSize = s == null ? 0 : s.size();
            return true;
        } finally {
            lock.unlock();
        }
    }
}
