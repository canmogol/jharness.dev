package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/** Spec 153, AC-08: the request text that fits about 3 s, from two calibration times. */
class ReviewBudgetTest {

    /** The release test's macOS arm64 machine: about 1.2 s for a short review and 2.4 s with 400 characters. */
    @Test
    void anArm64MachineGetsAbout500() {
        ReviewBudget b = ReviewBudget.of(1_200, 2_400);
        assertTrue(b.reached());
        assertTrue(b.chars() >= 450 && b.chars() <= 600, "about 500: " + b);
        assertTrue(
                Math.abs(ReviewBudget.expectedMs(1_200, 2_400, b.chars()) - ReviewBudget.TARGET_MS) < 10,
                "it lands on the target");
    }

    /** This Linux x86-64 box, loaded: 2.6 s short, 6.4 s with 400: even the floor is over 3 s. */
    @Test
    void aSlowMachineGetsTheFloorAndIsToldItIsNotReached() {
        ReviewBudget b = ReviewBudget.of(2_600, 6_400);
        assertEquals(ReviewBudget.FLOOR, b.chars());
        assertFalse(b.reached());
        assertEquals(ReviewBudget.FLOOR, ReviewBudget.of(3_400, -1).chars());
        assertFalse(ReviewBudget.of(3_400, -1).reached());
        assertEquals(3_400, ReviewBudget.of(3_400, -1).fixedMs());
    }

    @Test
    void aFastMachineStopsAtTheCeiling() {
        ReviewBudget b = ReviewBudget.of(300, 500);
        assertEquals(ReviewBudget.CEILING, b.chars());
        assertTrue(b.reached());
        assertEquals(
                ReviewBudget.CEILING,
                ReviewBudget.of(400, 300).chars(),
                "noise (longer faster) gives the ceiling, not a crash");
    }

    @Test
    void moreTimeMeansLessText() {
        int last = Integer.MAX_VALUE;
        for (long longMs = 1_500; longMs <= 6_000; longMs += 500) {
            int c = ReviewBudget.of(1_000, longMs).chars();
            assertTrue(c <= last, longMs + " ms gave " + c + " after " + last);
            assertTrue(c >= ReviewBudget.FLOOR && c <= ReviewBudget.CEILING);
            last = c;
        }
    }
}
