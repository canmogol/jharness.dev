package dev.jharness.config;

/**
 * Spec 204 (D-233): the price a model charges once a request's prompt passes {@code above} input tokens, in US dollars
 * per million tokens like {@link ModelPrice}. The whole request is priced at the tier, not only the tokens past it.
 *
 * @param above input tokens, cache reads and writes included, that a request's prompt must pass for this price
 * @param cacheWrite1h spec 205 (D-234): the tier's price of writes to the 1-hour cache
 */
public record PriceTier(
        long above, double input, double output, double cacheRead, double cacheWrite, double cacheWrite1h) {

    /** The most tiers a price may list. */
    public static final int MAX_TIERS = 4;

    /** The part of {@code above} that compaction keeps free under a tier, for the estimate between the model's counts. */
    public static final double MARGIN = 0.05;

    /** A tier whose 1-hour cache writes cost as much as its other writes. */
    public PriceTier(long above, double input, double output, double cacheRead, double cacheWrite) {
        this(above, input, output, cacheRead, cacheWrite, cacheWrite);
    }

    /** The prompt size compaction keeps requests under: {@code above} less {@link #MARGIN}. */
    public long limit() {
        return limit(above);
    }

    /** The prompt size compaction keeps requests under for a tier from {@code above}. */
    public static long limit(long above) {
        return above - (long) Math.ceil(above * MARGIN);
    }
}
