import { describe, expect, test } from "bun:test";
import { QrCode, remainder } from "../../src/web/qrcode.ts";

describe("QrCodeTest", () => {
  test("reedSolomonMatchesTheKnownExample", () => {
    // The worked example of ISO/IEC 18004 tutorials: "HELLO WORLD" at 1-M.
    const data = Uint8Array.of(32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17);
    expect([...remainder(data, 10)]).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });
  test("aShortTextGivesTheKnownCode", () => {
    // "hello" at 1-M, as decoded back by jsQR.
    const rows = ["111111100110001111111", "100000100110001000001", "101110100100101011101", "101110100011001011101", "101110100110101011101", "100000101001101000001", "111111101010101111111",
      "000000000001100000000", "100101101100010100000", "001011000010001000011", "000110111100110001101", "111011001001000001011", "011010110010101010000", "000000001101000110101",
      "111111100010010101110", "100000101011110110000", "101110100001001110001", "101110101101000101111", "101110100110100010101", "100000100110011000000", "111111101111100101010"];
    const q = QrCode.of("hello");
    expect([q.version, q.size]).toEqual([1, 21]);
    expect(rows.map((_, y) => rows.map((_, x) => q.dark(x, y) ? "1" : "0").join(""))).toEqual(rows);
  });
  test("theVersionIsTheSmallestThatHoldsTheText", () => {
    expect([14, 15, 122, 213].map(n => QrCode.of("x".repeat(n)).version)).toEqual([1, 2, 7, 10]);
    expect(() => QrCode.of("x".repeat(214))).toThrow("too long for a QR code here: 214 bytes");
    // A pairing address on a Tailscale name fits a small code.
    expect(QrCode.of("https://mac-mini.tail1a2b3.ts.net/my-website/pair?c=ABCD-EFGH").version).toBeLessThanOrEqual(5);
  });
  test("theTerminalFormHasHalfBlocksAndAQuietZone", () => {
    const q = QrCode.of("hello"), lines = q.terminal(2, false).trimEnd().split("\n"), ansi = q.terminal(2, true);
    expect(lines.length).toBe(13);
    expect(lines.every(l => l.length === 25)).toBe(true);
    expect(lines[0], "the quiet zone is light").toBe("█".repeat(25));
    expect(ansi).toStartWith("\x1b[30;47m");
    expect(ansi).toContain("\x1b[0m\n");
    expect(ansi.split("\n")[0]!.replace(/\x1b\[[0-9;]*m/g, ""), "light modules are spaces on white").toBe(" ".repeat(25));
  });
});
