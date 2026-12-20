package dev.jharness.cli;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * Spec 181: keys for a live TUI that the test types one command at a time. A read waits until the test types
 * something (no polling, no sleeps); {@link #end()} is the end of input, as Ctrl-D.
 */
final class KeyFeed extends InputStream {

    private static final byte[] END = new byte[0];
    private final LinkedBlockingQueue<byte[]> keys = new LinkedBlockingQueue<>();
    private byte[] current = new byte[0];
    private int pos;
    private boolean ended;

    /** Types {@code text}, such as {@code "hi\r"} or Esc ({@code "\u001b"}). */
    void type(String text) {
        keys.add(text.getBytes(StandardCharsets.UTF_8));
    }

    /** The end of input. */
    void end() {
        keys.add(END);
    }

    @Override
    public synchronized int read() {
        byte[] one = new byte[1];
        return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
    }

    @Override
    public synchronized int read(byte[] b, int off, int len) {
        while (pos >= current.length) {
            if (ended) {
                return -1;
            }
            try {
                current = keys.take();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return -1;
            }
            pos = 0;
            if (current.length == 0) {
                // END: typed keys are never empty.
                ended = true;
                return -1;
            }
        }
        int n = Math.min(len, current.length - pos);
        System.arraycopy(current, pos, b, off, n);
        pos += n;
        return n;
    }

    /** Nothing is promised without a read: the test types when it chooses. */
    @Override
    public int available() {
        return 0;
    }
}
