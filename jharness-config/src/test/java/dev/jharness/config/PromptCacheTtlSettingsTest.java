package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/** Spec 205 (D-234): a Claude profile's {@code promptCacheTtl} and the default cache prices (AC-01, AC-03, AC-06). */
class PromptCacheTtlSettingsTest {

    private static ModelProfile profile(String json) throws Exception {
        return ContextSettingsTest.parse(json, null).models().all().get("m");
    }

    private static String claude(String model, String more) {
        return "{\"provider\": \"anthropic\", \"model\": \"" + model + "\"" + more + "}";
    }

    @Test
    void fiveMinutesByDefaultAndOneHourWhenSet() throws Exception {
        ModelProfile d = profile(claude("c", ""));
        assertEquals("5m", d.promptCacheTtl());
        assertEquals("5m", d.cacheTtl());
        assertEquals("1h", profile(claude("c", ", \"promptCacheTtl\": \"1h\"")).cacheTtl());
        assertEquals("5m", profile(claude("c", ", \"promptCacheTtl\": \"5m\"")).cacheTtl());
    }

    @Test
    void noEffectWithTheCacheOff() throws Exception {
        ModelProfile off = profile(claude("c", ", \"promptCache\": false, \"promptCacheTtl\": \"1h\""));
        assertEquals("1h", off.promptCacheTtl(), "kept, so turning the cache on again uses it");
        assertNull(off.cacheTtl(), "no request marks the cache");
        assertNull(profile(ContextSettingsTest.LOCAL + "}").cacheTtl(), "openai-compatible marks nothing");
    }

    @Test
    void refusesBadValuesAndTheWrongProvider() {
        for (String[] c : new String[][] {
            {claude("c", ", \"promptCacheTtl\": \"10m\""), "models.m.promptCacheTtl=10m: expected \"5m\" or \"1h\""},
            {claude("c", ", \"promptCacheTtl\": \"1H\""), "promptCacheTtl=1H: expected"},
            {claude("c", ", \"promptCacheTtl\": 60"), "promptCacheTtl=60: expected"},
            {claude("c", ", \"promptCacheTtl\": true"), "promptCacheTtl=true: expected"},
            {
                ContextSettingsTest.LOCAL + ", \"promptCacheTtl\": \"1h\"}",
                "models.m.promptCacheTtl applies only to anthropic profiles"
            }
        }) {
            ConfigException e = assertThrows(ConfigException.class, () -> ContextSettingsTest.parse(c[0], null), c[0]);
            assertTrue(e.getMessage().contains(c[1]), e.getMessage());
        }
    }

    @Test
    void readMultipliersByModelFamily() {
        for (Object[] c : new Object[][] {
            {"claude-opus-5-5", 0.05},
            {"claude-sonnet-5-5", 0.05},
            {"anthropic.claude-opus-5-5", 0.05},
            {"claude-sonnet-5-5@20261101", 0.05},
            {"us.anthropic.claude-opus-5-5-v1:0", 0.05},
            {"claude-opus-5.5", 0.05},
            {"claude-opus-5-6", 0.05},
            {"claude-sonnet-5-6", 0.05},
            {"global.anthropic.claude-opus-5-6", 0.05},
            {"claude-sonnet-5.6", 0.05},
            {"claude-fable-5-2", 0.025},
            {"claude-mythos-5-2", 0.025},
            {"claude-fable-5-1", 0.025},
            {"claude-mythos-5-1", 0.025},
            {"global.anthropic.claude-fable-5-2", 0.025},
            {"claude-fable-5", 0.1},
            {"claude-mythos-5", 0.1},
            {"claude-opus-5", 0.1},
            {"claude-sonnet-5", 0.1},
            {"claude-opus-5-20261001", 0.1},
            {"claude-haiku-5-5", 0.1},
            {"claude-opus-4-8", 0.1},
            {"claude-sonnet-4-6", 0.1},
            {"claude-opus-5-55", 0.1},
            {"claude-opus-5-60", 0.1},
            {"claude-haiku-5-6", 0.1},
            {"my-proxy-model", 0.1},
            {"", 0.1}
        }) {
            assertEquals((double) c[1], CacheMultipliers.read((String) c[0]), 1e-12, (String) c[0]);
        }
        assertEquals(1.25, CacheMultipliers.write("5m"));
        assertEquals(2.0, CacheMultipliers.write("1h"));
    }

    @Test
    void defaultPricesFollowTheFamilyAndBothTtls() throws Exception {
        for (String ttl : new String[] {"5m", "1h"}) {
            String more = ", \"promptCacheTtl\": \"" + ttl + "\", \"price\": {\"input\": 4, \"output\": 20}";
            ModelPrice opus = profile(claude("claude-opus-5-5", more)).price();
            assertEquals(0.2, opus.cacheRead(), 1e-12, "Opus 5.5 reads at 0.05 of input");
            assertEquals(5, opus.cacheWrite(), 1e-12, "5-minute writes at 1.25 of input");
            assertEquals(8, opus.cacheWrite1h(), 1e-12, "1-hour writes at 2 of input");
            ModelPrice fable = profile(claude("claude-fable-5-2", more.replace("4,", "8,")))
                    .price();
            assertEquals(0.2, fable.cacheRead(), 1e-12, "Fable 5.2 reads at 0.025 of input");
            assertEquals(16, fable.cacheWrite1h(), 1e-12);
            ModelPrice sonnet = profile(claude("claude-sonnet-5-5", more.replace("4,", "2,")))
                    .price();
            assertEquals(0.1, sonnet.cacheRead(), 1e-12);
            ModelPrice haiku = profile(claude("claude-haiku-5-5", more.replace("4,", "1,")))
                    .price();
            assertEquals(0.1, haiku.cacheRead(), 1e-12, "any other Claude model reads at a tenth");
            assertEquals(1.25, haiku.cacheWrite(), 1e-12);
            assertEquals(2, haiku.cacheWrite1h(), 1e-12);
        }
        ModelPrice local = profile(ContextSettingsTest.LOCAL + ", \"price\": {\"input\": 0.5, \"output\": 1}}")
                .price();
        assertEquals(new ModelPrice(0.5, 1, 0.5, 0.5), local, "openai-compatible: the input price, as before");
    }

    @Test
    void aSetPriceAlwaysWins() throws Exception {
        ModelPrice p = profile(
                        claude(
                                "claude-opus-5-5",
                                ", \"promptCacheTtl\": \"1h\", \"price\": {\"input\": 4, \"output\": 20, \"cacheRead\": 0.4, \"cacheWrite\": 7, \"cacheWrite1h\": 9}"))
                .price();
        assertEquals(0.4, p.cacheRead(), 1e-12);
        assertEquals(7, p.cacheWrite(), 1e-12);
        assertEquals(9, p.cacheWrite1h(), 1e-12);
    }

    /** #332 review F1: a full price list's 5-minute write price doesn't become the 1-hour one. */
    @Test
    void aSetFiveMinuteWriteLeavesTheOneHourDefault() throws Exception {
        ModelPrice p = profile(
                        claude(
                                "claude-sonnet-4-6",
                                ", \"promptCacheTtl\": \"1h\", \"price\": {\"input\": 3, \"output\": 15, \"cacheRead\": 0.3, \"cacheWrite\": 3.75}"))
                .price();
        assertEquals(3.75, p.cacheWrite(), 1e-12);
        assertEquals(6, p.cacheWrite1h(), 1e-12, "2 times input, not the 5-minute price");
        ModelPrice only1h = profile(claude("c", ", \"price\": {\"input\": 3, \"output\": 15, \"cacheWrite1h\": 5}"))
                .price();
        assertEquals(3.75, only1h.cacheWrite(), 1e-12);
        assertEquals(5, only1h.cacheWrite1h(), 1e-12);
        ModelPrice local = profile(ContextSettingsTest.LOCAL
                        + ", \"price\": {\"input\": 0.5, \"output\": 1, \"cacheWrite\": 0.6}}")
                .price();
        assertEquals(0.5, local.cacheWrite1h(), 1e-12, "openai-compatible: the input price unless set");
        assertEquals(
                0.7,
                profile(ContextSettingsTest.LOCAL
                                + ", \"price\": {\"input\": 0.5, \"output\": 1, \"cacheWrite1h\": 0.7}}")
                        .price()
                        .cacheWrite1h(),
                1e-12);
    }

    @Test
    void refusesABadOneHourWritePrice() {
        for (String c : new String[] {
            claude("c", ", \"price\": {\"input\": 3, \"output\": 15, \"cacheWrite1h\": -1}"),
            claude(
                    "c",
                    ", \"price\": {\"input\": 3, \"output\": 15, \"tiers\": [{\"above\": 1000, \"input\": 6, \"output\": 30, \"cacheWrite1h\": \"6\"}]}")
        }) {
            ConfigException e = assertThrows(ConfigException.class, () -> ContextSettingsTest.parse(c, null), c);
            assertTrue(e.getMessage().contains("cacheWrite1h: expected US dollars per million tokens"), e.getMessage());
        }
    }

    @Test
    void tiersDefaultTheSameWay() throws Exception {
        ModelPrice p = profile(claude(
                        "claude-opus-5-5",
                        ", \"price\": {\"input\": 4, \"output\": 20, \"tiers\": "
                                + "[{\"above\": 100000, \"input\": 8, \"output\": 40}, {\"above\": 200000, \"input\": 10, \"output\": 50, \"cacheWrite\": 11},"
                                + " {\"above\": 300000, \"input\": 12, \"output\": 60, \"cacheWrite1h\": 13}]}"))
                .price();
        PriceTier t = p.tiers().getFirst();
        assertEquals(0.4, t.cacheRead(), 1e-12);
        assertEquals(10, t.cacheWrite(), 1e-12);
        assertEquals(16, t.cacheWrite1h(), 1e-12);
        assertEquals(11, p.tiers().get(1).cacheWrite(), 1e-12);
        assertEquals(
                20,
                p.tiers().get(1).cacheWrite1h(),
                1e-12,
                "a set tier cacheWrite leaves 2 times the tier's input for 1 hour");
        assertEquals(15, p.tiers().get(2).cacheWrite(), 1e-12);
        assertEquals(13, p.tiers().get(2).cacheWrite1h(), 1e-12, "a set tier cacheWrite1h wins");
    }

    @Test
    void costPricesEachTtlAtItsOwnWritePrice() {
        ModelPrice p = new ModelPrice(4, 20, 0.2, 5, java.util.List.of(), 8);
        // 10,000 prompt tokens: 6,000 read, 1,000 written (400 of them to the 1-hour cache), 3,000 fresh; 100 out.
        assertEquals(
                (3_000 * 4 + 6_000 * 0.2 + 600 * 5 + 400 * 8 + 100 * 20) / 1e6,
                p.cost(10_000, 100, 6_000, 1_000, 400),
                1e-12);
        assertEquals(
                p.cost(10_000, 100, 6_000, 1_000),
                p.cost(10_000, 100, 6_000, 1_000, 0),
                1e-12,
                "no 1-hour part, as before");
        assertEquals(
                (3_000 * 4 + 6_000 * 0.2 + 1_000 * 8 + 100 * 20) / 1e6,
                p.cost(10_000, 100, 6_000, 1_000, 5_000),
                1e-12,
                "the 1-hour part is never more than the writes");
    }
}
