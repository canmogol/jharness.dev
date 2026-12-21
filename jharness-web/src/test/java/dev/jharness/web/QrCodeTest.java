package dev.jharness.web;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 100: the QR code for the pairing address. Codes from this encoder were decoded by an independent reader (jsQR). */
class QrCodeTest {

    /** The worked example of ISO/IEC 18004 tutorials: "HELLO WORLD" at 1-M, its 16 data codewords and their 10 EC codewords. */
    @Test
    void reedSolomonMatchesTheKnownExample() {
        int[] data = {32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17};
        byte[] d = new byte[data.length];
        for (int i = 0; i < data.length; i++) {
            d[i] = (byte) data[i];
        }
        byte[] ec = QrCode.ReedSolomon.remainder(d, 10);
        int[] got = new int[ec.length];
        for (int i = 0; i < ec.length; i++) {
            got[i] = ec[i] & 0xFF;
        }
        assertArrayEquals(new int[] {196, 35, 39, 119, 235, 215, 231, 226, 93, 23}, got);
    }

    /** "hello" at 1-M, as decoded back by jsQR. */
    @Test
    void aShortTextGivesTheKnownCode() {
        List<String> rows = List.of(
                "111111100110001111111",
                "100000100110001000001",
                "101110100100101011101",
                "101110100011001011101",
                "101110100110101011101",
                "100000101001101000001",
                "111111101010101111111",
                "000000000001100000000",
                "100101101100010100000",
                "001011000010001000011",
                "000110111100110001101",
                "111011001001000001011",
                "011010110010101010000",
                "000000001101000110101",
                "111111100010010101110",
                "100000101011110110000",
                "101110100001001110001",
                "101110101101000101111",
                "101110100110100010101",
                "100000100110011000000",
                "111111101111100101010");
        QrCode q = QrCode.of("hello");
        assertEquals(1, q.version());
        assertEquals(21, q.size());
        for (int y = 0; y < 21; y++) {
            StringBuilder b = new StringBuilder();
            for (int x = 0; x < 21; x++) {
                b.append(q.dark(x, y) ? '1' : '0');
            }
            assertEquals(rows.get(y), b.toString(), "row " + y);
        }
    }

    /** The smallest version that holds the bytes: 14 fit 1-M, 15 need 2; 213 fit 10-M, 214 don't. */
    @Test
    void theVersionIsTheSmallestThatHoldsTheText() {
        assertEquals(1, QrCode.of("x".repeat(14)).version());
        assertEquals(2, QrCode.of("x".repeat(15)).version());
        assertEquals(7, QrCode.of("x".repeat(122)).version());
        assertEquals(10, QrCode.of("x".repeat(213)).version());
        assertThrows(IllegalArgumentException.class, () -> QrCode.of("x".repeat(214)));
        // A pairing address on a Tailscale name fits a small code.
        assertTrue(QrCode.of("https://mac-mini.tail1a2b3.ts.net/my-website/pair?c=ABCD-EFGH")
                        .version()
                <= 5);
    }

    /** Two rows per line, a quiet zone around it, black on white when colours are set. */
    @Test
    void theTerminalFormHasHalfBlocksAndAQuietZone() {
        QrCode q = QrCode.of("hello");
        String plain = q.terminal(2, false);
        List<String> lines = plain.lines().toList();
        assertEquals((21 + 4 + 1) / 2, lines.size());
        assertTrue(lines.stream().allMatch(l -> l.length() == 25), plain);
        assertTrue(lines.getFirst().chars().allMatch(c -> c == '█'), "the quiet zone is light: " + lines.getFirst());
        String ansi = q.terminal(2, true);
        assertTrue(ansi.startsWith("\u001b[30;47m") && ansi.contains("\u001b[0m\n"), ansi);
        assertTrue(
                ansi.lines()
                        .toList()
                        .getFirst()
                        .replaceAll("\u001b\\[[0-9;]*m", "")
                        .isBlank(),
                "light modules are spaces on white");
    }
}
