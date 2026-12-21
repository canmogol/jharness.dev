package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 204 (D-233): a profile's price tiers, its own compactAt and compactBelowTier (AC-01, AC-02, AC-05, AC-06). */
class PriceTierSettingsTest {

    static final String HAIKU = PromptCacheSettingsTest.CLAUDE
            + ", \"contextWindow\": 1000000, \"price\": {\"input\": 0.1, \"output\": 0.5, ";

    static ModelProfile profile(String profile) throws Exception {
        return ContextSettingsTest.parse(profile, null).models().all().get("m");
    }

    static void refused(String profile, String part) {
        ConfigException e =
                assertThrows(ConfigException.class, () -> ContextSettingsTest.parse(profile, null), profile);
        assertTrue(e.getMessage().contains("models.m.") && e.getMessage().contains(part), e.getMessage());
    }

    @Test
    void tiersParseWithTheBasePricesDefaults() throws Exception {
        ModelPrice p = profile(HAIKU + "\"tiers\": [{\"above\": 100000, \"input\": 0.5, \"output\": 2.5},"
                        + " {\"above\": 500000, \"input\": 1, \"output\": 5, \"cacheRead\": 0.2, \"cacheWrite\": 2}]}}")
                .price();
        assertEquals(2, p.tiers().size());
        PriceTier t = p.tiers().getFirst();
        assertEquals(100_000, t.above());
        assertEquals(0.5, t.input());
        assertEquals(2.5, t.output());
        assertEquals(0.05, t.cacheRead(), 1e-12, "anthropic: a tenth of the tier's input");
        assertEquals(0.625, t.cacheWrite(), 1e-12, "anthropic: 1.25 times the tier's input");
        assertEquals(new PriceTier(500_000, 1, 5, 0.2, 2), p.tiers().get(1));
        ModelPrice l = profile(
                        ContextSettingsTest.LOCAL
                                + ", \"price\": {\"input\": 1, \"output\": 2, \"tiers\": [{\"above\": 8000, \"input\": 3, \"output\": 4}]}}")
                .price();
        assertEquals(new PriceTier(8000, 3, 4, 3, 3), l.firstTier(), "openai-compatible: the tier's input price");
        assertTrue(profile(HAIKU + "\"output\": 0.5}}").price().tiers().isEmpty());
        assertNull(profile(PromptCacheSettingsTest.CLAUDE + "}").price());
    }

    @Test
    void upToFourTiersStrictlyRisingBelowTheWindow() throws Exception {
        String four = "{\"above\": 1000, \"input\": 1, \"output\": 1}, {\"above\": 2000, \"input\": 1, \"output\": 1},"
                + " {\"above\": 3000, \"input\": 1, \"output\": 1}, {\"above\": 999999, \"input\": 1, \"output\": 1}";
        assertEquals(
                4,
                profile(HAIKU + "\"tiers\": [" + four + "]}}").price().tiers().size());
        refused(
                HAIKU + "\"tiers\": [" + four + ", {\"above\": 4000, \"input\": 1, \"output\": 1}]}}",
                "price.tiers: at most 4 tiers");
        refused(
                HAIKU
                        + "\"tiers\": [{\"above\": 2000, \"input\": 1, \"output\": 1}, {\"above\": 2000, \"input\": 1, \"output\": 1}]}}",
                "price.tiers[1].above (2000) must be above the previous tier's (2000)");
        refused(
                HAIKU
                        + "\"tiers\": [{\"above\": 2000, \"input\": 1, \"output\": 1}, {\"above\": 1000, \"input\": 1, \"output\": 1}]}}",
                "price.tiers[1].above (1000) must be above");
        refused(
                HAIKU + "\"tiers\": [{\"above\": 1000000, \"input\": 1, \"output\": 1}]}}",
                "price.tiers[0].above (1000000) must be below contextWindow (1000000)");
        // Without a set contextWindow the window is found at start (spec 066), so only the largest window bounds it
        // (Q-1).
        assertEquals(
                300_000,
                profile(PromptCacheSettingsTest.CLAUDE + ", \"price\": {\"input\": 3, \"output\": 15, \"tiers\": "
                                + "[{\"above\": 300000, \"input\": 6, \"output\": 22.5}]}}")
                        .price()
                        .firstTier()
                        .above());
    }

    @Test
    void refusesBadTiers() {
        String t = HAIKU + "\"tiers\": ";
        for (String[] c : new String[][] {
            {t + "{}}}", "price.tiers: expected a list of tiers"},
            {t + "[]}}", "price.tiers: expected a list of tiers"},
            {t + "[3]}}", "price.tiers[0]: expected an object"},
            {t + "[{\"input\": 1, \"output\": 1}]}}", "price.tiers[0].above is required"},
            {
                t + "[{\"above\": 0, \"input\": 1, \"output\": 1}]}}",
                "price.tiers[0].above: expected a whole number of input tokens from 1"
            },
            {t + "[{\"above\": -5, \"input\": 1, \"output\": 1}]}}", "price.tiers[0].above: expected a whole number"},
            {t + "[{\"above\": 1000.5, \"input\": 1, \"output\": 1}]}}", "price.tiers[0].above: expected a whole number"
            },
            {
                t + "[{\"above\": \"100000\", \"input\": 1, \"output\": 1}]}}",
                "price.tiers[0].above: expected a whole number"
            },
            {t + "[{\"above\": 1000, \"output\": 1}]}}", "price.tiers[0].input is required"},
            {t + "[{\"above\": 1000, \"input\": 1}]}}", "price.tiers[0].output is required"},
            {
                t + "[{\"above\": 1000, \"input\": -1, \"output\": 1}]}}",
                "price.tiers[0].input: expected US dollars per million tokens"
            },
            {
                t + "[{\"above\": 1000, \"input\": 1, \"output\": 20000}]}}",
                "price.tiers[0].output: expected US dollars per million tokens, from 0 to 10000"
            },
            {
                t + "[{\"above\": 1000, \"input\": 1, \"output\": 1, \"cacheRead\": \"x\"}]}}",
                "price.tiers[0].cacheRead: expected"
            },
            {
                t + "[{\"above\": 1000, \"input\": 1, \"output\": 1, \"cacheWrite\": -2}]}}",
                "price.tiers[0].cacheWrite: expected"
            },
            {
                t + "[{\"above\": 1000, \"input\": 1, \"output\": 1, \"marginal\": true}]}}",
                "price.tiers[0].marginal is not a known tier setting"
            }
        }) {
            refused(c[0], c[1]);
        }
    }

    @Test
    void aProfilesOwnCompactAt() throws Exception {
        assertEquals(0, profile(PromptCacheSettingsTest.CLAUDE + "}").compactAt(), "unset");
        assertEquals(
                0.5,
                profile(PromptCacheSettingsTest.CLAUDE + ", \"compactAt\": 0.5}")
                        .compactAt());
        assertEquals(
                0.95,
                profile(PromptCacheSettingsTest.CLAUDE + ", \"compactAt\": 0.95}")
                        .compactAt());
        for (String v : List.of("0.49", "0.96", "1", "0", "\"0.7\"", "true")) {
            refused(PromptCacheSettingsTest.CLAUDE + ", \"compactAt\": " + v + "}", "compactAt=");
        }
        refused(PromptCacheSettingsTest.CLAUDE + ", \"compactAt\": 2}", "from 0.5 to 0.95");
    }

    @Test
    void compactBelowTierIsOnUnlessSetOff() throws Exception {
        assertTrue(profile(PromptCacheSettingsTest.CLAUDE + "}").compactBelowTier());
        assertFalse(profile(PromptCacheSettingsTest.CLAUDE + ", \"compactBelowTier\": false}")
                .compactBelowTier());
        assertTrue(profile(PromptCacheSettingsTest.CLAUDE + ", \"compactBelowTier\": true}")
                .compactBelowTier());
        refused(
                PromptCacheSettingsTest.CLAUDE + ", \"compactBelowTier\": \"no\"}",
                "compactBelowTier: expected true or false");
    }

    // --- AC-02: the tier a request is priced at
    // --------------------------------------------------------------------------

    static final ModelPrice TIERED = new ModelPrice(
            0.1,
            0.5,
            0.01,
            0.125,
            List.of(new PriceTier(100_000, 0.5, 2.5, 0.05, 0.625), new PriceTier(200_000, 1, 5, 0.1, 1.25)));

    @Test
    void theTierIsTheHighestWhoseAboveThePromptPassed() {
        assertEquals(0, TIERED.tier(0));
        assertEquals(0, TIERED.tier(99_999));
        assertEquals(0, TIERED.tier(100_000), "at the tier is not past it");
        assertEquals(1, TIERED.tier(100_001));
        assertEquals(1, TIERED.tier(200_000));
        assertEquals(2, TIERED.tier(200_001));
        assertEquals(0, new ModelPrice(1, 1, 1, 1).tier(5_000_000), "no tiers: always the base price");
    }

    @Test
    void theWholeRequestIsPricedAtItsTier() {
        // Just under, at, and just over the first tier, without cache tokens.
        assertEquals((99_999 * 0.1 + 1_000 * 0.5) / 1e6, TIERED.cost(99_999, 1_000, 0, 0), 1e-12);
        assertEquals((100_000 * 0.1 + 1_000 * 0.5) / 1e6, TIERED.cost(100_000, 1_000, 0, 0), 1e-12);
        assertEquals((100_001 * 0.5 + 1_000 * 2.5) / 1e6, TIERED.cost(100_001, 1_000, 0, 0), 1e-12);
        // The second tier.
        assertEquals((200_000 * 0.5 + 10 * 2.5) / 1e6, TIERED.cost(200_000, 10, 0, 0), 1e-12);
        assertEquals((200_001 * 1.0 + 10 * 5) / 1e6, TIERED.cost(200_001, 10, 0, 0), 1e-12);
    }

    @Test
    void cacheTokensCountTowardTheTierAndArePricedAtIt() {
        // inputTokens is the whole prompt (D-078): 10,001 fresh + 80,000 read + 10,000 written passes 100,000.
        long in = 10_001 + 80_000 + 10_000;
        assertEquals(1, TIERED.tier(in));
        assertEquals(
                (10_001 * 0.5 + 80_000 * 0.05 + 10_000 * 0.625 + 500 * 2.5) / 1e6,
                TIERED.cost(in, 500, 80_000, 10_000),
                1e-12);
        // One token fewer stays at the base price, cache prices included.
        long under = 10_000 + 80_000 + 10_000;
        assertEquals(
                (10_000 * 0.1 + 80_000 * 0.01 + 10_000 * 0.125 + 500 * 0.5) / 1e6,
                TIERED.cost(under, 500, 80_000, 10_000),
                1e-12);
        // Over the second tier with cache tokens.
        assertEquals((1 * 1.0 + 150_000 * 0.1 + 50_000 * 1.25) / 1e6, TIERED.cost(200_001, 0, 150_000, 50_000), 1e-12);
    }

    @Test
    void theMarginIsFivePercentOfAbove() {
        assertEquals(95_000, new PriceTier(100_000, 0, 0, 0, 0).limit());
        assertEquals(189, PriceTier.limit(199), "rounded toward the safe side");
    }
}
