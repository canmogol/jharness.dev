package dev.jharness.config;

import dev.jharness.testing.Tries;
import dev.jharness.testing.Tries.Gen;
import java.math.BigInteger;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Spec 103, AC-01: a size or a duration in the settings either means exactly what it says or is refused. A value that
 * overflowed would turn a limit into a different one (constitution Article III: no setting may remove a limit). Plain
 * JUnit with seeded tries (spec 157).
 */
class UnitsPropertiesTest {

    record Amount(long n, String unit) {
        @Override
        public String toString() {
            return n + unit;
        }
    }

    /** The boundaries: 1, around 1024, around the {@code 8589934592GB} overflow found in spec 103, the largest amount. */
    static final List<Long> SPECIAL =
            List.of(1L, 2L, 1023L, 1024L, 1025L, 8_589_934_591L, 8_589_934_592L, 8_589_934_593L, 999_999_999_999L);

    static final List<String> SIZE_UNITS = List.of("B", "KB", "MB", "GB");
    static final List<String> DURATION_UNITS = List.of("ms", "s", "m", "h");

    static List<Amount> edges(List<String> units) {
        List<Amount> out = new ArrayList<>();
        for (long n : SPECIAL) {
            for (String u : units) {
                out.add(new Amount(n, u));
            }
        }
        return out;
    }

    /** Half the time a boundary; else any amount up to 999,999,999,999, small ones as often as large ones. */
    static long amount(Gen g) {
        return g.chance(50) ? g.of(SPECIAL) : g.spread(1, 999_999_999_999L);
    }

    @Test
    void aSizeIsExactOrRefused() {
        Tries.forAll(
                "aSizeIsExactOrRefused", 3000, edges(SIZE_UNITS), g -> new Amount(amount(g), g.of(SIZE_UNITS)), a -> {
                    long n = a.n();
                    String unit = a.unit();
                    BigInteger want = BigInteger.valueOf(n)
                            .shiftLeft(
                                    switch (unit) {
                                        case "B" -> 0;
                                        case "KB" -> 10;
                                        case "MB" -> 20;
                                        default -> 30;
                                    });
                    long got;
                    try {
                        got = Units.bytes(n + unit);
                    } catch (IllegalArgumentException e) {
                        if (want.bitLength() < 63) {
                            throw new AssertionError(n + unit + " fits in a long but was refused", e);
                        }
                        return;
                    }
                    if (!BigInteger.valueOf(got).equals(want)) {
                        throw new AssertionError(n + unit + " is " + want + " bytes, not " + got);
                    }
                });
    }

    @Test
    void aDurationIsExactOrRefused() {
        Tries.forAll(
                "aDurationIsExactOrRefused",
                3000,
                edges(DURATION_UNITS),
                g -> new Amount(amount(g), g.of(DURATION_UNITS)),
                a -> {
                    long n = a.n();
                    String unit = a.unit();
                    Duration got;
                    try {
                        got = Units.parseDuration(n + unit);
                    } catch (IllegalArgumentException | ArithmeticException e) {
                        throw new AssertionError(n + unit + " was refused", e);
                    }
                    Duration want = switch (unit) {
                        case "ms" -> Duration.ofMillis(n);
                        case "s" -> Duration.ofSeconds(n);
                        case "m" -> Duration.ofMinutes(n);
                        default -> Duration.ofHours(n);
                    };
                    if (!got.equals(want)) {
                        throw new AssertionError(n + unit + " is " + want + ", not " + got);
                    }
                });
    }
}
