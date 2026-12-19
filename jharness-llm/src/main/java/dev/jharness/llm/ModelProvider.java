package dev.jharness.llm;

import java.util.function.Consumer;

/** A streaming chat model (D-013). */
public interface ModelProvider {

    /** {@code openai-compatible} or {@code anthropic}. */
    String provider();

    String model();

    /**
     * Streams a reply; each text delta goes to {@code onDelta} and is published as {@code model.delta}.
     *
     * @return the whole reply
     */
    ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException;

    /** The most tokens one request may hold, prompt and reply together (spec 039); 0 when unknown. */
    default int contextWindow() {
        return 0;
    }

    /** The reply size this provider asks for, which compaction keeps free (spec 039); 0 when unknown. */
    default int maxTokens() {
        return 0;
    }

    /** The summary a compaction asks for, in tokens (spec 066); a thinking model's reasoning needs room on top. */
    default int summaryTokens() {
        return dev.jharness.config.ModelProfile.DEFAULT_SUMMARY_TOKENS;
    }

    /** Spec 204: the profile's price, whose first tier compaction keeps requests under; null when it sets none. */
    default dev.jharness.config.ModelPrice price() {
        return null;
    }

    /** Spec 204 (D-233): the profile's own {@code compactAt}, which wins over {@code agent.compactAt}; 0 when unset. */
    default double compactAt() {
        return 0;
    }

    /** Spec 204 (D-233): whether compaction keeps requests under the price's first tier ({@code compactBelowTier}). */
    default boolean compactBelowTier() {
        return true;
    }

    /** Spec 205 (D-234): the TTL this provider's requests mark the prompt cache with ({@code 5m}, {@code 1h}), or null for none. */
    default String cacheTtl() {
        return null;
    }

    /**
     * Spec 066: asks the server once how much context it loaded the model with, publishes {@code model.context_window},
     * and returns a line for the user, or null when there is nothing to say. Providers that know their window do nothing.
     */
    default String discoverContext() {
        return null;
    }

    /** Stops a running {@link #stream} from another thread; it then throws {@link ModelException}. */
    default void cancel() {
    }

    /** Spec 171: whether {@link #stream} waits between attempts of a failed request now. */
    default boolean retrying() {
        return false;
    }

    /**
     * Spec 171: ends a retry wait at once, so {@link #stream} throws and the caller can send the request elsewhere. Only
     * the wait between attempts ends; a request in flight is never cut.
     *
     * @return true if a wait was under way and ended
     */
    default boolean abandonRetry() {
        return false;
    }

    /**
     * This provider for another agent that shares it, publishing that agent's events under its own
     * name (spec 030); providers built per agent return themselves.
     */
    default ModelProvider forAgent(java.util.function.Supplier<dev.jharness.events.Origin> origin) {
        return this;
    }

    /**
     * Spec 169: frees what this provider holds (its HTTP client's threads and connections). Called by the one that built
     * it, once no call can come: a subagent's own provider when the subagent is closed. A provider shared through
     * {@link #forAgent} is never closed by the agent it was shared with.
     */
    default void close() {}
}
