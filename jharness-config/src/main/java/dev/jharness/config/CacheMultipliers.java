package dev.jharness.config;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Spec 205 (D-234): Anthropic's prompt-cache prices as multiples of a model's input price, used when a profile's
 * {@code price} doesn't set {@code cacheRead} or {@code cacheWrite}. Multipliers only: JHarness still ships no prices (D-084).
 * From Anthropic's pricing and prompt-caching pages, read 2026-12-22.
 */
public final class CacheMultipliers {

    /** A write to the 5-minute cache. */
    public static final double WRITE_5M = 1.25;
    /** A write to the 1-hour cache. */
    public static final double WRITE_1H = 2.0;
    /** A cache read on any Claude model the table doesn't name. */
    public static final double READ = 0.1;

    /** Claude Opus and Sonnet 5.5 and 5.6, in any provider's id form ({@code claude-opus-5-5}, {@code anthropic.claude-sonnet-5-5@…}). */
    private static final Pattern HALF = Pattern.compile("(?:^|[^a-z])(?:opus|sonnet)-5[-.][56](?![0-9])");
    /** Claude Fable and Mythos 5.1 and later point releases; plain 5 reads at the usual tenth. */
    private static final Pattern QUARTER = Pattern.compile("(?:^|[^a-z])(?:fable|mythos)-5[-.][1-9](?![0-9])");

    private CacheMultipliers() {}

    /** The cache-read multiplier for a model id. */
    public static double read(String model) {
        String m = model == null ? "" : model.toLowerCase(Locale.ROOT);
        if (QUARTER.matcher(m).find()) {
            return 0.025;
        }
        if (HALF.matcher(m).find()) {
            return 0.05;
        }
        return READ;
    }

    /** The cache-write multiplier for a TTL ({@code 5m} or {@code 1h}). */
    public static double write(String ttl) {
        return ModelProfile.TTL_1H.equals(ttl) ? WRITE_1H : WRITE_5M;
    }
}
