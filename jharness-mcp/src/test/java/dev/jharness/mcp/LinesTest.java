package dev.jharness.mcp;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 163: the MCP client's line reader keeps each line to its limit and drops longer ones whole. */
class LinesTest {

    private static List<String> read(String text, int max) throws Exception {
        Lines r = new Lines(new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8)), max);
        List<String> out = new ArrayList<>();
        String l;
        while ((l = r.next()) != null) {
            out.add(r.tooLong() ? "<too long>" : l);
        }
        return out;
    }

    @Test
    void linesAndCrlf() throws Exception {
        assertEquals(List.of("a", "b", "", "c"), read("a\nb\r\n\nc", 10));
        assertEquals(List.of("héllo"), read("héllo\n", 10));
        assertEquals(List.of(), read("", 10));
    }

    @Test
    void aLongLineIsDroppedAndTheNextOneIsRead() throws Exception {
        assertEquals(
                List.of("ok", "<too long>", "next", "<too long>"),
                read("ok\n" + "x".repeat(20_000) + "\nnext\n" + "y".repeat(11), 10));
        assertEquals(List.of("1234567890"), read("1234567890\n", 10), "a line at the limit is kept");
    }
}
