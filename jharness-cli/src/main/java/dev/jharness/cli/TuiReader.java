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

    /**
     * Spec 123 (release test F-06): which sent lines leave the screen when Enter sends them: a message that will wait in
     * the queue, which the TUI shows again when it goes. Null keeps every line.
     */
    volatile java.util.function.Predicate<String> eraseSent;

    private volatile boolean erased;

    /** Whether the last line sent was erased from the screen; asking clears it. */
    boolean takeErased() {
        boolean e = erased;
        erased = false;
        return e;
    }

    /** Spec 067: the prompt to draw after a resize, whose line above the input follows the new width; null keeps it. */
    volatile java.util.function.Supplier<String> promptOnResize;

    TuiReader(Terminal terminal, String appName, Map<String, Object> variables) {
        super(terminal, appName, variables);
        // Spec 123 (release test F-05): JLine 4 reads in raw mode with ISIG off, and for Ctrl-C its system terminal
        // both
        // raises INT, which the read takes as an interrupt, and passes the character on, which the read binds to the
        // same
        // interrupt. One key ended two reads: the typed line, then the next prompt, empty, which printed the quit hint.
        // The
        // read has just set its INT handler when this runs; ignoring INT leaves the character, so each Ctrl-C ends one
        // read. The read puts the handler from before it back when it ends.
        getWidgets().put(CALLBACK_INIT, () -> {
            terminal.handle(Terminal.Signal.INT, Terminal.SignalHandler.SIG_IGN);
            return true;
        });
    }

    /**
     * Spec 123 (release test F-05): a line Ctrl-C dropped ends with {@code ^C}, as in a shell, so it doesn't look like a
     * message that was sent. Other reads end as JLine ends them.
     */
    @Override
    protected void cleanup() {
        java.util.function.Predicate<String> erase = eraseSent;
        if (state == State.DONE && erase != null && !isSet(Option.ERASE_LINE_ON_FINISH) && erase.test(buf.toString())) {
            // As ERASE_LINE_ON_FINISH does: the prompt drawn empty, which erases its rows; the line is still returned.
            org.jline.reader.Buffer typed = buf.copy();
            org.jline.utils.AttributedString shown = prompt;
            buf.clear();
            prompt = org.jline.utils.AttributedString.EMPTY;
            doCleanup(false);
            prompt = shown;
            buf.copyFrom(typed);
            erased = true;
            return;
        }
        if (state != State.INTERRUPT || buf.length() == 0 || isSet(Option.ERASE_LINE_ON_FINISH)) {
            super.cleanup();
            return;
        }
        doCleanup(false);
        terminal.writer().print(" ^C\r\n");
        terminal.writer().flush();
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
                if (terminal.getBufferSize().getRows() > size.getRows()) {
                    forgetOldStatusRows(terminal, Status.getStatus(terminal, false));
                }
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
     * Spec 123 (release test F-01): before a taller window's status resize. JLine's {@code Status.resize} clears the rows
     * from where the old status area was down to the new one, taking them by row number. Terminals such as tmux, iTerm2
     * and Terminal bring scrolled-off lines back into view when the window grows, so the screen's content moved down and
     * those rows now held the last lines of the conversation, which were lost from the screen and the scrollback.
     * Resetting the status area first makes the resize clear only its new rows at the bottom; the old status rows, wherever
     * the terminal moved them, are below the cursor, and the caller erases them from there. The reset sets the scroll
     * region, which moves the cursor, so the cursor is saved and restored around it.
     */
    static void forgetOldStatusRows(Terminal terminal, Status status) {
        if (status == null) {
            return;
        }
        terminal.writer().print("\u001b7");
        terminal.writer().flush();
        status.reset();
        terminal.writer().print("\u001b8");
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
