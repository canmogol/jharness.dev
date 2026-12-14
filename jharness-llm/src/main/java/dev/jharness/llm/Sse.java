package dev.jharness.llm;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.Reader;
import java.nio.charset.StandardCharsets;

/** Minimal server-sent events reader: {@code event:} and {@code data:} lines, events end at a blank line. */
final class Sse {

    /** Spec 163: the longest line kept; a server that sends more without a line end is cut off, not buffered. */
    static final int MAX_LINE = 4 << 20;

    interface Handler {
        /** @return false to stop reading */
        boolean onEvent(String event, String data) throws ModelException;
    }

    private Sse() {}

    /** @return true if the handler stopped the stream, false if the stream ended first */
    static boolean read(InputStream in, Handler h) throws IOException, ModelException {
        try (Lines r = new Lines(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String event = null;
            StringBuilder data = new StringBuilder();
            String line;
            while ((line = r.next()) != null) {
                if (line.isEmpty()) {
                    if (!data.isEmpty() || event != null) {
                        if (!h.onEvent(event, data.toString())) {
                            return true;
                        }
                    }
                    event = null;
                    data.setLength(0);
                } else if (line.startsWith(":")) {
                    continue;
                } else if (line.startsWith("event:")) {
                    event = line.substring(6).trim();
                } else if (line.startsWith("data:")) {
                    if (!data.isEmpty()) {
                        data.append('\n');
                    }
                    if (data.length() + line.length() > MAX_LINE) {
                        throw tooLong();
                    }
                    data.append(line.substring(5).startsWith(" ") ? line.substring(6) : line.substring(5));
                }
            }
            if (!data.isEmpty() || event != null) {
                return !h.onEvent(event, data.toString());
            }
            return false;
        }
    }

    private static ModelException tooLong() {
        return new ModelException("the server sent an event longer than " + (MAX_LINE >> 20) + " MiB");
    }

    /** Lines ended by LF, CR or CRLF, as the event stream format allows, each at most {@link #MAX_LINE} characters. */
    static final class Lines implements AutoCloseable {
        private final Reader in;
        private final char[] buf = new char[8192];
        private int pos;
        private int end;
        private boolean skipLf;

        Lines(Reader in) {
            this.in = in;
        }

        /** The next line without its end, or null at the end of the stream. */
        String next() throws IOException, ModelException {
            StringBuilder line = null;
            while (true) {
                if (pos == end) {
                    end = in.read(buf);
                    pos = 0;
                    if (end <= 0) {
                        end = 0;
                        return line == null ? null : line.toString();
                    }
                }
                if (skipLf) {
                    skipLf = false;
                    if (buf[pos] == '\n') {
                        pos++;
                        continue;
                    }
                }
                int start = pos;
                while (pos < end && buf[pos] != '\n' && buf[pos] != '\r') {
                    pos++;
                }
                if (line == null) {
                    line = new StringBuilder();
                }
                if (line.length() + (pos - start) > MAX_LINE) {
                    throw tooLong();
                }
                line.append(buf, start, pos - start);
                if (pos < end) {
                    skipLf = buf[pos] == '\r';
                    pos++;
                    return line.toString();
                }
            }
        }

        @Override
        public void close() throws IOException {
            in.close();
        }
    }
}
