package dev.jharness.llm;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 163: the event stream reader's line ends and its line limit. */
class SseTest {

    private static List<String> lines(String text) throws Exception {
        Sse.Lines r = new Sse.Lines(new StringReader(text));
        List<String> out = new ArrayList<>();
        String l;
        while ((l = r.next()) != null) {
            out.add(l);
        }
        return out;
    }

    @Test
    void linesEndAtLfCrOrCrlf() throws Exception {
        assertEquals(List.of("a", "b", "c", "", "d"), lines("a\nb\r\nc\r\rd"));
        assertEquals(List.of("last"), lines("last"));
        assertEquals(List.of(), lines(""));
        assertEquals(List.of("", ""), lines("\n\r\n"));
    }

    @Test
    void aCrlfSplitAcrossReadsIsOneLineEnd() throws Exception {
        String text = "x".repeat(8191) + "\r\nnext\n";
        assertEquals(List.of("x".repeat(8191), "next"), lines(text));
    }

    @Test
    void eventsAreReadAcrossLineEnds() throws Exception {
        List<String> got = new ArrayList<>();
        InputStream in = new ByteArrayInputStream(
                "event: a\r\ndata: 1\r\ndata: 2\r\n\r\n: comment\rdata:3\r\r".getBytes(StandardCharsets.UTF_8));
        assertFalse(Sse.read(in, (e, d) -> got.add(e + "=" + d)));
        assertEquals(List.of("a=1\n2", "null=3"), got);
    }

    @Test
    void aLineOverTheLimitIsAnErrorNotAnAllocation() {
        InputStream endless = new InputStream() {
            long left = Sse.MAX_LINE + 10L;

            @Override
            public int read() {
                return left-- > 0 ? 'y' : -1;
            }

            @Override
            public int read(byte[] b, int off, int len) {
                if (left <= 0) {
                    return -1;
                }
                int n = (int) Math.min(len, left);
                java.util.Arrays.fill(b, off, off + n, (byte) 'y');
                left -= n;
                return n;
            }
        };
        ModelException e = assertThrows(ModelException.class, () -> Sse.read(endless, (ev, d) -> true));
        assertEquals("the server sent an event longer than 4 MiB", e.getMessage());
        ModelException data = assertThrows(
                ModelException.class,
                () -> Sse.read(
                        new ByteArrayInputStream(("data: " + "z".repeat(Sse.MAX_LINE / 2) + "\ndata: "
                                        + "z".repeat(Sse.MAX_LINE / 2) + "\n\n")
                                .getBytes(StandardCharsets.UTF_8)),
                        (ev, d) -> true));
        assertTrue(data.getMessage().contains("longer than"), "an event's data lines add up to the limit too");
    }
}
