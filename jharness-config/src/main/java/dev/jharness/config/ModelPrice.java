package dev.jharness.config;

import java.util.List;

/**
 * What a model profile's tokens cost, in US dollars per million tokens (spec 049, D-084). Set by the user;
 * JHarness ships no price list, since prices change and differ between accounts and servers.
 *
 * @param cacheRead the price of prompt tokens read from the cache
 * @param cacheWrite the price of prompt tokens written to the cache
 * @param tiers spec 204 (D-233): higher prices for requests whose prompt passed a size, {@code above} strictly rising; empty for none
 */
public record ModelPrice(double input, double output, double cacheRead, double cacheWrite, List<PriceTier> tiers) {

    /** The highest price per million tokens a setting may give. */
    public static final double MAX = 10_000;

    public ModelPrice {
        tiers = tiers == null ? List.of() : List.copyOf(tiers);
    }

    /** A price without tiers. */
    public ModelPrice(double input, double output, double cacheRead, double cacheWrite) {
        this(input, output, cacheRead, cacheWrite, List.of());
    }

    /**
     * Spec 204: the tier a request is priced at: 0 for the base price, else the number of the highest tier whose
     * {@code above} its prompt passed (1 for the first).
     *
     * @param promptTokens the whole prompt, cache reads and writes included
     */
    public int tier(long promptTokens) {
        int t = 0;
        for (int i = 0; i < tiers.size(); i++) {
            if (promptTokens > tiers.get(i).above()) {
                t = i + 1;
            }
        }
        return t;
    }

    /** Spec 204: the first tier, or null when the price has none. */
    public PriceTier firstTier() {
        return tiers.isEmpty() ? null : tiers.getFirst();
    }

    /**
     * The cost of one request, in dollars, at the tier its prompt reached (spec 204).
     *
     * @param inputTokens the whole prompt, cached parts included (spec 040)
     */
    public double cost(long inputTokens, long outputTokens, long cacheReadTokens, long cacheWriteTokens) {
        int t = tier(inputTokens);
        if (t == 0) {
            return cost(input, output, cacheRead, cacheWrite, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens);
        }
        PriceTier p = tiers.get(t - 1);
        return cost(p.input(), p.output(), p.cacheRead(), p.cacheWrite(), inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens);
    }

    private static double cost(double in, double out, double read, double write, long inputTokens, long outputTokens,
            long cacheReadTokens, long cacheWriteTokens) {
        long fresh = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
        return (fresh * in + cacheReadTokens * read + cacheWriteTokens * write + outputTokens * out) / 1_000_000.0;
    }
}
