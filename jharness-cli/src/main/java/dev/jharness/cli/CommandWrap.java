package dev.jharness.cli;

import java.io.IOException;
import java.io.Writer;
import java.util.function.IntSupplier;
import org.jline.terminal.Terminal;
import org.jline.utils.AttributedString;

/**
 * Spec 186 (release test round 3 F-04): the terminal writer under a slash command's output. While {@link #during} a
 * command on its thread, each whole line wider than the window is wrapped at word boundaries, as {@link Tui#wrapText}
 * wraps notices; colors stay with their words, and a continuation keeps the line's indent. Other threads' text (a reply
 * streaming meanwhile) and text outside a command pass through as they are.
 */
final class CommandWrap extends Writer {

    private final Writer down;
    private final IntSupplier columns;
    private final Terminal terminal;
    private volatile Thread owner;
    private final StringBuilder line = new StringBuilder();

    CommandWrap(Writer down, IntSupplier columns, Terminal terminal) {
        this.down = down;
        this.columns = columns;
        this.terminal = terminal;
    }

    /** Runs {@code command} with its output wrapped; what it left without a newline goes out at the end. */
    <T> T during(java.util.function.Supplier<T> command) {
        owner = Thread.currentThread();
        try {
            return command.get();
        } finally {
            owner = null;
            try {
                synchronized (line) {
                    if (!line.isEmpty()) {
                        down.write(line.toString());
                        line.setLength(0);
                    }
                }
                down.flush();
            } catch (IOException e) {
                // The terminal is gone; nothing is left to show.
            }
        }
    }

    @Override
    public void write(char[] buf, int off, int len) throws IOException {
        if (owner != Thread.currentThread()) {
            down.write(buf, off, len);
            return;
        }
        synchronized (line) {
            line.append(buf, off, len);
            int nl;
            while ((nl = line.indexOf("\n")) >= 0) {
                int end = nl > 0 && line.charAt(nl - 1) == '\r' ? nl - 1 : nl;
                down.write(wrap(line.substring(0, end), columns.getAsInt(), terminal));
                down.write(line.substring(end, nl + 1));
                line.delete(0, nl + 1);
            }
        }
    }

    @Override
    public void flush() throws IOException {
        if (owner == Thread.currentThread()) {
            synchronized (line) {
                // A partial line, such as a question's prompt, shows as it is.
                if (!line.isEmpty()) {
                    down.write(line.toString());
                    line.setLength(0);
                }
            }
        }
        down.flush();
    }

    @Override
    public void close() throws IOException {
        flush();
    }

    /**
     * One line, possibly with colors, wrapped at word boundaries for {@code columns}: a word wider than the window stays
     * whole, as in {@link Tui#wrapText}. A line with other escapes than colors (a link, the clipboard) is left as it is.
     */
    static String wrap(String text, int columns, Terminal terminal) {
        int width = columns - 1;
        if (columns <= 0 || text.indexOf('\u001b') >= 0 && text.contains("\u001b]")) {
            return text;
        }
        AttributedString as = AttributedString.fromAnsi(text);
        if (as.columnLength() <= width) {
            return text;
        }
        String plain = as.toString();
        int indent = 0;
        while (indent < plain.length() && plain.charAt(indent) == ' ') {
            indent++;
        }
        StringBuilder out = new StringBuilder();
        int start = -1;
        int last = -1;
        int cols = indent;
        int i = indent;
        while (i < plain.length()) {
            int ws = i;
            while (i < plain.length() && plain.charAt(i) != ' ') {
                i++;
            }
            int we = i;
            while (i < plain.length() && plain.charAt(i) == ' ') {
                i++;
            }
            if (we == ws) {
                continue;
            }
            int wc = as.subSequence(ws, we).columnLength();
            if (start >= 0 && cols + 1 + wc > width) {
                emit(out, as, plain, indent, start, last, terminal);
                start = -1;
                cols = indent;
            }
            if (start < 0) {
                start = ws;
                cols += wc;
            } else {
                cols += 1 + wc;
            }
            last = we;
        }
        if (start >= 0) {
            emit(out, as, plain, indent, start, last, terminal);
        }
        return out.toString();
    }

    private static void emit(
            StringBuilder out, AttributedString as, String plain, int indent, int start, int end, Terminal terminal) {
        if (!out.isEmpty()) {
            out.append('\n');
        }
        out.append(plain, 0, indent);
        out.append(as.subSequence(start, end).toAnsi(terminal));
    }
}
