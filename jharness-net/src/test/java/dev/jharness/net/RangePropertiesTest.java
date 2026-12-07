package dev.jharness.net;

import java.math.BigInteger;
import java.net.InetAddress;
import java.net.UnknownHostException;

import net.jqwik.api.Arbitraries;
import net.jqwik.api.Arbitrary;
import net.jqwik.api.Combinators;
import net.jqwik.api.ForAll;
import net.jqwik.api.Property;
import net.jqwik.api.Provide;

/**
 * Spec 103, AC-01: {@link Range#contains} agrees with a plain reference (the first {@code bits} bits are equal, and the
 * families match) for any base, prefix and address, IPv4 and IPv6. The network rules allow and deny by these ranges.
 */
class RangePropertiesTest {

    // Test data, never compared or hashed.
    @SuppressWarnings("ArrayRecordComponent")
    record Case(byte[] base, int bits, byte[] ip) {}

    @Provide
    Arbitrary<Case> cases() {
        Arbitrary<Integer> len = Arbitraries.of(4, 16);
        return len.flatMap(n -> {
            Arbitrary<byte[]> base = Arbitraries.bytes().array(byte[].class).ofSize(n);
            Arbitrary<Integer> bits = Arbitraries.integers().between(0, n * 8);
            Arbitrary<Integer> ipLen = Arbitraries.of(n, n, n, 4 + 16 - n);
            return Combinators.combine(base, bits, ipLen).flatAs((b, k, m) -> {
                // Half the addresses share the prefix, so both answers come up often.
                Arbitrary<byte[]> random = Arbitraries.bytes().array(byte[].class).ofSize(m);
                Arbitrary<byte[]> near = random.map(r -> m.intValue() == n.intValue() ? withPrefix(b, k, r) : r);
                return Arbitraries.oneOf(random, near).map(ip -> new Case(b, k, ip));
            });
        });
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

    @Property(tries = 5000)
    boolean containsAgreesWithTheReference(@ForAll("cases") Case c) throws UnknownHostException {
        boolean got = Range.of(InetAddress.getByAddress(c.base()), c.bits()).contains(InetAddress.getByAddress(c.ip()));
        return got == reference(c.base(), c.bits(), c.ip());
    }

    @Property(tries = 2000)
    boolean parseReadsWhatItPrints(@ForAll("cases") Case c) throws UnknownHostException {
        InetAddress a = InetAddress.getByAddress(c.base());
        String text = a.getHostAddress().replaceAll("%.*", "") + "/" + c.bits();
        return Range.parse(text).equals(Range.of(a, c.bits()));
    }
}
