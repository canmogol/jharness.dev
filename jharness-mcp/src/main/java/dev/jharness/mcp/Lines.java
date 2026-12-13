package dev.jharness.mcp;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Spec 163: UTF-8 lines ended by LF (a CR before it is dropped), each held to {@code max} bytes. A longer line is read
 * past and dropped as it arrives, so a server that sends megabytes without a line end can't fill the memory.
 */
final class Lines {

    private final InputStream in;
    private final int max;
    private final byte[] buf = new byte[8192];
    private int pos;
    private int end;
    private boolean tooLong;

    Lines(InputStream in, int max) {
        this.in = in;
        this.max = max;
    }

    /** The next line, or null at the end; for a line over the limit, an empty one and {@link #tooLong()} true. */
    String next() throws IOException {
        tooLong = false;
        ByteArrayOutputStream line = null;
        boolean over = false;
        while (true) {
            if (pos == end) {
                end = in.read(buf);
                pos = 0;
                if (end <= 0) {
                    end = 0;
                    tooLong = over;
                    return line == null ? null : text(line);
                }
            }
            int start = pos;
            while (pos < end && buf[pos] != '\n') {
                pos++;
            }
            if (line == null) {
                line = new ByteArrayOutputStream();
            }
            if (!over) {
                if (line.size() + (pos - start) > max) {
                    over = true;
                    line.reset();
                } else {
                    line.write(buf, start, pos - start);
                }
            }
            if (pos < end) {
                pos++;
                tooLong = over;
                return text(line);
            }
        }
    }

    /** @return true if the line {@link #next} just returned was over the limit and dropped */
    boolean tooLong() {
        return tooLong;
    }

    private static String text(ByteArrayOutputStream line) {
        String s = line.toString(StandardCharsets.UTF_8);
        return s.endsWith("\r") ? s.substring(0, s.length() - 1) : s;
    }
}
