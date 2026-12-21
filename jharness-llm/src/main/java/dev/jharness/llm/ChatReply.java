package dev.jharness.llm;

/**
 * @param text the reply; the only part searched for code (D-046)
 * @param thinking the model's thinking text, or empty; never run or sent back (D-046)
 * @param stopReason as the provider reported it, e.g. {@code stop}, {@code end_turn}, {@code max_tokens}
 * @param inputTokens the whole prompt, cached parts included (spec 040)
 * @param cacheReadTokens the part of the prompt read from the provider's cache, or 0
 * @param cacheWriteTokens the part of the prompt written to the provider's cache, or 0
 * @param cacheWrite1hTokens spec 205: the part of {@code cacheWriteTokens} written to the 1-hour cache, or 0; a provider's
 *        parser gives -1 when the reply doesn't split writes by TTL, and the provider settles it from the request
 */
public record ChatReply(
        String text,
        String thinking,
        String stopReason,
        int inputTokens,
        int outputTokens,
        int cacheReadTokens,
        int cacheWriteTokens,
        int cacheWrite1hTokens) {

    /** A reply with no cache counts. */
    public ChatReply(String text, String thinking, String stopReason, int inputTokens, int outputTokens) {
        this(text, thinking, stopReason, inputTokens, outputTokens, 0, 0);
    }

    /** A reply with no 1-hour cache writes. */
    public ChatReply(
            String text,
            String thinking,
            String stopReason,
            int inputTokens,
            int outputTokens,
            int cacheReadTokens,
            int cacheWriteTokens) {
        this(text, thinking, stopReason, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, 0);
    }

    /** This reply with its 1-hour cache writes set. */
    public ChatReply withCacheWrite1h(int tokens) {
        return new ChatReply(
                text, thinking, stopReason, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, tokens);
    }
}
