package dev.jharness.llm;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class ModelEventsTest {

    @Test
    void textAndThinkingAreCapped() {
        String big = "x".repeat(ModelEvents.MAX_CHARS + 10);
        var b = ModelEvents.completed("p", "m", new ChatReply(big, big + "yy", "stop", 1, 2));
        assertEquals(ModelEvents.MAX_CHARS, b.get("text").asText().length());
        assertEquals(10, b.get("textCut").asInt());
        assertEquals(12, b.get("thinkingCut").asInt());
        assertEquals("stop", b.get("stopReason").asText());
        assertEquals(2, b.get("outputTokens").asInt());
    }

    @Test
    void smallTextIsWhole() {
        var b = ModelEvents.completed("p", "m", new ChatReply("hi", "", "stop", 0, 0));
        assertEquals("hi", b.get("text").asText());
        assertFalse(b.has("textCut") || b.has("thinking") || b.has("thinkingCut"));
    }

    /** Spec 049, AC-02: a priced profile's requests carry their cost. */
    @Test
    void costIsAddedWithAPrice() {
        var reply = new ChatReply("hi", "", "stop", 10_000, 2_000, 6_000, 1_000);
        assertFalse(ModelEvents.completed("p", "m", reply).has("costUsd"), "no price, no cost");
        var b = ModelEvents.completed("p", "m", reply, new dev.jharness.config.ModelPrice(3, 15, 0.3, 3.75));
        assertEquals(0.04455, b.get("costUsd").asDouble(), 1e-9);
    }

    /** Spec 204, AC-02: with tiers, the request carries the tier it was priced at, cache tokens counted in its size. */
    @Test
    void aTieredPriceNamesTheTier() {
        var price = new dev.jharness.config.ModelPrice(0.1, 0.5, 0.01, 0.125,
                java.util.List.of(new dev.jharness.config.PriceTier(100_000, 0.5, 2.5, 0.05, 0.625)));
        var under = ModelEvents.completed("p", "m", new ChatReply("hi", "", "stop", 100_000, 10, 90_000, 0), price);
        assertEquals(0, under.get("priceTier").asInt());
        assertFalse(under.has("priceTierAbove"));
        var over = ModelEvents.completed("p", "m", new ChatReply("hi", "", "stop", 100_001, 10, 90_000, 5_000), price);
        assertEquals(1, over.get("priceTier").asInt());
        assertEquals(100_000, over.get("priceTierAbove").asLong());
        assertEquals((5_001 * 0.5 + 90_000 * 0.05 + 5_000 * 0.625 + 10 * 2.5) / 1e6, over.get("costUsd").asDouble(), 1e-9);
        var flat = ModelEvents.completed("p", "m", new ChatReply("hi", "", "stop", 500_000, 10), new dev.jharness.config.ModelPrice(1, 1, 1, 1));
        assertFalse(flat.has("priceTier"), "no tiers, no tier");
    }
}
