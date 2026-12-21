package dev.jharness.net;

import dev.jharness.testing.Tries;
import dev.jharness.testing.Tries.Gen;
import java.math.BigInteger;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Spec 103, AC-01: {@link Range#contains} agrees with a plain reference (the first {@code bits} bits are equal, and the
 * families match) for any base, prefix and address, IPv4 and IPv6. The network rules allow and deny by these ranges.
 * Plain JUnit with seeded tries (spec 157).
 */
class RangePropertiesTest {

    // Test data, never compared or hashed.
    @SuppressWarnings("ArrayRecordComponent")
    record Case(byte[] base, int bits, byte[] ip) {
        @Override
        public String toString() {
            HexFormat hex = HexFormat.of();
            return hex.formatHex(base) + "/" + bits + " contains " + hex.formatHex(ip);
        }
    }

    /**
     * Both families, all-zero and all-one bases and addresses, prefixes 0, 1, the last bit but one and the whole
     * address, an address with the base's prefix and the last prefix bit flipped, and an address of the other family.
     */
    static List<Case> edges() {
        List<Case> out = new ArrayList<>();
        for (int n : new int[] {4, 16}) {
            for (byte fill : new byte[] {0, -1, 0x55}) {
                byte[] base = new byte[n];
                Arrays.fill(base, fill);
                for (int bits : new int[] {0, 1, 7, 8, 9, n * 8 - 1, n * 8}) {
                    byte[] zeros = new byte[n];
                    byte[] ones = new byte[n];
                    Arrays.fill(ones, (byte) -1);
                    out.add(new Case(base, bits, zeros));
                    out.add(new Case(base, bits, ones));
                    out.add(new Case(base, bits, base.clone()));
                    if (bits > 0) {
                        byte[] flipped = base.clone();
                        flipped[(bits - 1) / 8] ^= (byte) (0x80 >>> ((bits - 1) % 8));
                        out.add(new Case(base, bits, flipped));
                    }
                    out.add(new Case(base, bits, new byte[4 + 16 - n]));
                }
            }
        }
        return out;
    }

    /** A random base and prefix; the address is of the same family three times in four, and then half the time shares the prefix. */
    static Case generate(Gen g) {
        int n = g.of(4, 16);
        byte[] base = g.bytes(n);
        int bits = g.between(0, n * 8);
        int m = g.of(n, n, n, 4 + 16 - n);
        byte[] ip = g.bytes(m);
        // Half the addresses share the prefix, so both answers come up often.
        if (m == n && g.chance(50)) {
            ip = withPrefix(base, bits, ip);
        }
        return new Case(base, bits, ip);
    }

    static byte[] withPrefix(byte[] base, int bits, byte[] r) {
        byte[] out = r.clone();
        for (int i = 0; i < bits; i++) {
            int mask = 0x80 >>> (i % 8);
            out[i / 8] = (byte) ((out[i / 8] & ~mask) | (base[i / 8] & mask));
        }
        return out;
    }

    static boolean reference(byte[] base, int bits, byte[] ip) {
        if (base.length != ip.length) {
            return false;
        }
        int width = base.length * 8;
        BigInteger b = new BigInteger(1, base).shiftRight(width - bits);
        BigInteger a = new BigInteger(1, ip).shiftRight(width - bits);
        return a.equals(b);
    }

    @Test
    void containsAgreesWithTheReference() {
        Tries.forAll("containsAgreesWithTheReference", 5000, edges(), RangePropertiesTest::generate, c -> {
            boolean got =
                    Range.of(InetAddress.getByAddress(c.base()), c.bits()).contains(InetAddress.getByAddress(c.ip()));
            boolean want = reference(c.base(), c.bits(), c.ip());
            if (got != want) {
                throw new AssertionError("contains gave " + got + ", the reference " + want);
            }
        });
    }

    @Test
    void parseReadsWhatItPrints() {
        Tries.forAll("parseReadsWhatItPrints", 2000, edges(), RangePropertiesTest::generate, c -> {
            InetAddress a = InetAddress.getByAddress(c.base());
            String text = a.getHostAddress().replaceAll("%.*", "") + "/" + c.bits();
            if (!Range.parse(text).equals(Range.of(a, c.bits()))) {
                throw new AssertionError(text + " parses to " + Range.parse(text) + ", not " + Range.of(a, c.bits()));
            }
        });
    }
}
