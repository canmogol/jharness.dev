package dev.jharness.config;

import java.time.Duration;

/**
 * One named model profile (D-032). API keys never appear here; {@code apiKeyEnv} names the
 * environment variable that holds the key.
 *
 * @param provider {@code openai-compatible} or {@code anthropic}
 * @param baseUrl the API base URL; for {@code anthropic} defaults to {@code https://api.anthropic.com}
 * @param apiKeyEnv environment variable with the key, or null for none (local servers)
 * @param maxTokens largest reply to ask for
 * @param retries how many times a failed request may be sent again (spec 020, D-058)
 * @param retryMaxWait the longest JHarness waits before one retry; a longer {@code retry-after} fails at once
 * @param responseTimeout how long to wait for the response to start, and the longest a streaming reply may send nothing (spec 163)
 * @param contextWindow the most tokens the model takes in one request, prompt and reply together (spec 039);
 *        32,768 for {@code openai-compatible} and 200,000 for {@code anthropic} unless set
 * @param promptCache whether requests mark the stable prefix for the provider's prompt cache (spec 040);
 *        only {@code anthropic} uses it, and it is on by default there
 * @param price what the tokens cost (spec 049), or null when the profile sets no price
 * @param summaryTokens the summary a compaction asks for (spec 066), default 4,096; a thinking model gets more room
 * @param contextWindowSet whether the profile sets {@code contextWindow}; when not, JHarness asks the server (spec 066)
 * @param compactAt spec 204 (D-233): the profile's own {@code compactAt}, which wins over {@code agent.compactAt}; 0 when unset
 * @param compactBelowTier spec 204 (D-233): whether compaction keeps requests under the price's first tier; true unless set
 * @param promptCacheTtl spec 205 (D-234): the TTL both cache breakpoints ask for, {@code 5m} (the default) or {@code 1h}
 * @param logBodies spec 206 (D-235): whether this profile's requests and responses go to the model body log; off unless the
 *        user's own settings or {@code --log-model-bodies} turn it on
 */
public record ModelProfile(
        String name,
        String provider,
        String baseUrl,
        String model,
        String apiKeyEnv,
        int maxTokens,
        String notes,
        int retries,
        Duration retryMaxWait,
        Duration responseTimeout,
        int contextWindow,
        boolean promptCache,
        ModelPrice price,
        int summaryTokens,
        boolean contextWindowSet,
        double compactAt,
        boolean compactBelowTier,
        String promptCacheTtl,
        boolean logBodies) {

    public static final String OPENAI_COMPATIBLE = "openai-compatible";
    public static final String ANTHROPIC = "anthropic";

    public static final int DEFAULT_RETRIES = 4;
    public static final int MAX_RETRIES = 10;
    public static final Duration DEFAULT_RETRY_MAX_WAIT = Duration.ofSeconds(60);
    public static final Duration MAX_RETRY_MAX_WAIT = Duration.ofMinutes(10);
    public static final Duration DEFAULT_RESPONSE_TIMEOUT = Duration.ofSeconds(120);
    public static final Duration MIN_RESPONSE_TIMEOUT = Duration.ofSeconds(5);
    public static final Duration MAX_RESPONSE_TIMEOUT = Duration.ofMinutes(30);
    public static final int DEFAULT_CONTEXT_WINDOW = 32_768;
    public static final int ANTHROPIC_CONTEXT_WINDOW = 200_000;
    public static final int MIN_CONTEXT_WINDOW = 2_048;
    public static final int MAX_CONTEXT_WINDOW = 10_000_000;
    public static final int DEFAULT_SUMMARY_TOKENS = 4_096;
    public static final int MIN_SUMMARY_TOKENS = 512;
    public static final int MAX_SUMMARY_TOKENS = 32_768;
    /** Spec 205: Anthropic's default cache lifetime; requests with it carry no {@code ttl} key. */
    public static final String TTL_5M = "5m";
    /** Spec 205: the 1-hour cache. */
    public static final String TTL_1H = "1h";

    public ModelProfile {
        promptCacheTtl = promptCacheTtl == null ? TTL_5M : promptCacheTtl;
    }

    /** Spec 206: a profile whose bodies aren't logged. */
    public ModelProfile(
            String name,
            String provider,
            String baseUrl,
            String model,
            String apiKeyEnv,
            int maxTokens,
            String notes,
            int retries,
            Duration retryMaxWait,
            Duration responseTimeout,
            int contextWindow,
            boolean promptCache,
            ModelPrice price,
            int summaryTokens,
            boolean contextWindowSet,
            double compactAt,
            boolean compactBelowTier,
            String promptCacheTtl) {
        this(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                contextWindow,
                promptCache,
                price,
                summaryTokens,
                contextWindowSet,
                compactAt,
                compactBelowTier,
                promptCacheTtl,
                false);
    }

    /** Spec 206: this profile with its bodies logged or not ({@code --log-model-bodies}). */
    public ModelProfile withLogBodies(boolean on) {
        return new ModelProfile(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                contextWindow,
                promptCache,
                price,
                summaryTokens,
                contextWindowSet,
                compactAt,
                compactBelowTier,
                promptCacheTtl,
                on);
    }

    /** A profile on the 5-minute cache. */
    public ModelProfile(
            String name,
            String provider,
            String baseUrl,
            String model,
            String apiKeyEnv,
            int maxTokens,
            String notes,
            int retries,
            Duration retryMaxWait,
            Duration responseTimeout,
            int contextWindow,
            boolean promptCache,
            ModelPrice price,
            int summaryTokens,
            boolean contextWindowSet,
            double compactAt,
            boolean compactBelowTier) {
        this(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                contextWindow,
                promptCache,
                price,
                summaryTokens,
                contextWindowSet,
                compactAt,
                compactBelowTier,
                TTL_5M);
    }

    /** Spec 205: the TTL requests mark their cache breakpoints with, or null when they mark none (not Claude, or the cache off). */
    public String cacheTtl() {
        return ANTHROPIC.equals(provider) && promptCache ? promptCacheTtl : null;
    }

    /** A profile without its own {@code compactAt}, which compacts below its price's first tier. */
    public ModelProfile(
            String name,
            String provider,
            String baseUrl,
            String model,
            String apiKeyEnv,
            int maxTokens,
            String notes,
            int retries,
            Duration retryMaxWait,
            Duration responseTimeout,
            int contextWindow,
            boolean promptCache,
            ModelPrice price,
            int summaryTokens,
            boolean contextWindowSet) {
        this(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                contextWindow,
                promptCache,
                price,
                summaryTokens,
                contextWindowSet,
                0,
                true);
    }

    public static int defaultContextWindow(String provider) {
        return ANTHROPIC.equals(provider) ? ANTHROPIC_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW;
    }

    /** A profile with the default summary size, whose context window counts as set. */
    public ModelProfile(
            String name,
            String provider,
            String baseUrl,
            String model,
            String apiKeyEnv,
            int maxTokens,
            String notes,
            int retries,
            Duration retryMaxWait,
            Duration responseTimeout,
            int contextWindow,
            boolean promptCache,
            ModelPrice price) {
        this(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                contextWindow,
                promptCache,
                price,
                DEFAULT_SUMMARY_TOKENS,
                true);
    }

    /** A profile with no price. */
    public ModelProfile(
            String name,
            String provider,
            String baseUrl,
            String model,
            String apiKeyEnv,
            int maxTokens,
            String notes,
            int retries,
            Duration retryMaxWait,
            Duration responseTimeout,
            int contextWindow,
            boolean promptCache) {
        this(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                contextWindow,
                promptCache,
                null);
    }

    /** A profile with the default prompt cache setting for its provider. */
    public ModelProfile(
            String name,
            String provider,
            String baseUrl,
            String model,
            String apiKeyEnv,
            int maxTokens,
            String notes,
            int retries,
            Duration retryMaxWait,
            Duration responseTimeout,
            int contextWindow) {
        this(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                contextWindow,
                ANTHROPIC.equals(provider));
    }

    /** A profile with the default retry and timeout settings. */
    public ModelProfile(
            String name, String provider, String baseUrl, String model, String apiKeyEnv, int maxTokens, String notes) {
        this(
                name,
                provider,
                baseUrl,
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                DEFAULT_RETRIES,
                DEFAULT_RETRY_MAX_WAIT,
                DEFAULT_RESPONSE_TIMEOUT,
                defaultContextWindow(provider));
    }
}
