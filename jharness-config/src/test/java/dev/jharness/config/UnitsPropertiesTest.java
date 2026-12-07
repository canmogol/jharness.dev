package dev.jharness.config;

import java.math.BigInteger;
import java.time.Duration;

import net.jqwik.api.Arbitraries;
import net.jqwik.api.Arbitrary;
import net.jqwik.api.ForAll;
import net.jqwik.api.Property;
import net.jqwik.api.Provide;

/**
 * Spec 103, AC-01: a size or a duration in the settings either means exactly what it says or is refused. A value that
 * overflowed would turn a limit into a different one (constitution Article III: no setting may remove a limit).
 */
class UnitsPropertiesTest {

    @Provide
    Arbitrary<Long> amounts() {
        return Arbitraries.oneOf(Arbitraries.longs().between(1, 999_999_999_999L), Arbitraries.of(1L, 1023L, 1024L, 8_589_934_591L,
                8_589_934_592L, 999_999_999_999L));
    }

    @Property(tries = 3000)
    void aSizeIsExactOrRefused(@ForAll("amounts") long n, @ForAll("sizeUnits") String unit) {
        BigInteger want = BigInteger.valueOf(n).shiftLeft(switch (unit) {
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
    }

    @Provide
    Arbitrary<String> sizeUnits() {
        return Arbitraries.of("B", "KB", "MB", "GB");
    }

    @Property(tries = 3000)
    void aDurationIsExactOrRefused(@ForAll("amounts") long n, @ForAll("durationUnits") String unit) {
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
    }

    @Provide
    Arbitrary<String> durationUnits() {
        return Arbitraries.of("ms", "s", "m", "h");
    }
}
