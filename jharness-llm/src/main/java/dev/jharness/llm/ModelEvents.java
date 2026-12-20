package dev.jharness.llm;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.ModelPrice;
import dev.jharness.events.Json;

/** The {@code model.completed} body every provider publishes (D-046): reply and thinking, each capped. */
final class ModelEvents {

    /** Most characters of {@code text} or {@code thinking} put on the event. */
    static final int MAX_CHARS = 64 * 1024;

    private ModelEvents() {}

    static ObjectNode completed(String provider, String model, ChatReply r) {
        return completed(provider, model, r, null);
    }

    /**
     * @param price the profile's price, or null; with one, {@code costUsd} is the request's cost (spec 049), at the tier its
     *        prompt reached (spec 204): with tiers, {@code priceTier} is that tier (0 for the base price) and, past one,
     *        {@code priceTierAbove} the size it passed
     */
    static ObjectNode completed(String provider, String model, ChatReply r, ModelPrice price) {
        return completed(provider, model, r, price, null);
    }

    /**
     * Spec 205: with the request's cache TTL ({@code cacheTtl}, when it marked the cache); writes to the 1-hour cache are
     * {@code cacheWrite1hTokens} and priced at the 1-hour write price.
     */
    static ObjectNode completed(String provider, String model, ChatReply r, ModelPrice price, String cacheTtl) {
        ObjectNode b = Json.object()
                .put("provider", provider)
                .put("model", model)
                .put("stopReason", r.stopReason())
                .put("inputTokens", r.inputTokens())
                .put("outputTokens", r.outputTokens());
        if (r.cacheReadTokens() > 0) {
            b.put("cacheReadTokens", r.cacheReadTokens());
        }
        if (r.cacheWriteTokens() > 0) {
            b.put("cacheWriteTokens", r.cacheWriteTokens());
        }
        if (r.cacheWrite1hTokens() > 0) {
            b.put("cacheWrite1hTokens", r.cacheWrite1hTokens());
        }
        if (cacheTtl != null) {
            b.put("cacheTtl", cacheTtl);
        }
        if (price != null) {
            double c = price.cost(
                    r.inputTokens(),
                    r.outputTokens(),
                    r.cacheReadTokens(),
                    r.cacheWriteTokens(),
                    r.cacheWrite1hTokens());
            b.put("costUsd", Math.round(c * 1e8) / 1e8);
            if (!price.tiers().isEmpty()) {
                int t = price.tier(r.inputTokens());
                b.put("priceTier", t);
                if (t > 0) {
                    b.put("priceTierAbove", price.tiers().get(t - 1).above());
                }
            }
        }
        put(b, "text", r.text());
        if (!r.thinking().isEmpty()) {
            // Spec 068: the count, so an event line can say how much the model thought without the text.
            b.put("thinkingChars", r.thinking().length());
            put(b, "thinking", r.thinking());
        }
        return b;
    }

    private static void put(ObjectNode b, String key, String value) {
        if (value.length() <= MAX_CHARS) {
            b.put(key, value);
        } else {
            b.put(key, value.substring(0, MAX_CHARS));
            b.put(key + "Cut", value.length() - MAX_CHARS);
        }
    }
}
