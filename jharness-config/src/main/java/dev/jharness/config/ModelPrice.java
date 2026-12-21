package dev.jharness.config;

import java.util.List;

/**
 * What a model profile's tokens cost, in US dollars per million tokens (spec 049, D-084). Set by the user;
 * JHarness ships no price list, since prices change and differ between accounts and servers.
 *
 * @param cacheRead the price of prompt tokens read from the cache
 * @param cacheWrite the price of prompt tokens written to the cache, and of writes to the 5-minute cache when a reply
 *        splits them by TTL (spec 205)
 * @param tiers spec 204 (D-233): higher prices for requests whose prompt passed a size, {@code above} strictly rising; empty for none
 * @param cacheWrite1h spec 205 (D-234): the price of prompt tokens written to the 1-hour cache
 */
public record ModelPrice(
        double input, double output, double cacheRead, double cacheWrite, List<PriceTier> tiers, double cacheWrite1h) {

    /** The highest price per million tokens a setting may give. */
    public static final double MAX = 10_000;

    public ModelPrice {
        tiers = tiers == null ? List.of() : List.copyOf(tiers);
    }

    /** A price whose 1-hour cache writes cost as much as its other writes. */
    public ModelPrice(double input, double output, double cacheRead, double cacheWrite, List<PriceTier> tiers) {
        this(input, output, cacheRead, cacheWrite, tiers, cacheWrite);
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
        return cost(inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, 0);
    }

    /**
     * Spec 205: the cost of one request whose cache writes are split by TTL.
     *
     * @param cacheWrite1hTokens the part of {@code cacheWriteTokens} written to the 1-hour cache, priced at
     *        {@code cacheWrite1h}; the rest is priced at {@code cacheWrite}
     */
    public double cost(
            long inputTokens, long outputTokens, long cacheReadTokens, long cacheWriteTokens, long cacheWrite1hTokens) {
        int t = tier(inputTokens);
        if (t == 0) {
            return cost(
                    input,
                    output,
                    cacheRead,
                    cacheWrite,
                    cacheWrite1h,
                    inputTokens,
                    outputTokens,
                    cacheReadTokens,
                    cacheWriteTokens,
                    cacheWrite1hTokens);
        }
        PriceTier p = tiers.get(t - 1);
        return cost(
                p.input(),
                p.output(),
                p.cacheRead(),
                p.cacheWrite(),
                p.cacheWrite1h(),
                inputTokens,
                outputTokens,
                cacheReadTokens,
                cacheWriteTokens,
                cacheWrite1hTokens);
    }

    private static double cost(
            double in,
            double out,
            double read,
            double write,
            double write1h,
            long inputTokens,
            long outputTokens,
            long cacheReadTokens,
            long cacheWriteTokens,
            long cacheWrite1hTokens) {
        long fresh = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
        long oneHour = Math.clamp(cacheWrite1hTokens, 0, Math.max(0, cacheWriteTokens));
        return (fresh * in
                        + cacheReadTokens * read
                        + (cacheWriteTokens - oneHour) * write
                        + oneHour * write1h
                        + outputTokens * out)
                / 1_000_000.0;
    }
}
