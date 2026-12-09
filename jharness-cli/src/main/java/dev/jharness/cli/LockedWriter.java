package dev.jharness.cli;

import java.io.IOException;
import java.io.Writer;
import java.util.concurrent.locks.Lock;

/**
 * A writer to the terminal that takes a lock for each write and flush: the one JLine draws under
 * ({@link TuiReader#outputLock()}), so text from the TUI's threads never meets a draw in the terminal's output buffer.
 */
final class LockedWriter extends Writer {

    private final Writer out;
    private final Lock drawing;

    LockedWriter(Writer out, Lock lock) {
        this.out = out;
        this.drawing = lock;
    }

    @Override
    public void write(char[] buf, int off, int len) throws IOException {
        drawing.lock();
        try {
            out.write(buf, off, len);
        } finally {
            drawing.unlock();
        }
    }

    @Override
    public void write(String s, int off, int len) throws IOException {
        drawing.lock();
        try {
            out.write(s, off, len);
        } finally {
            drawing.unlock();
        }
    }

    @Override
    public void flush() throws IOException {
        drawing.lock();
        try {
            out.flush();
        } finally {
            drawing.unlock();
        }
    }

    @Override
    public void close() throws IOException {
        flush();
    }
}
