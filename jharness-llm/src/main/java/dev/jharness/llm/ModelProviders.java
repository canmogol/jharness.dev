package dev.jharness.llm;

import dev.jharness.config.ModelProfile;
import dev.jharness.events.BodyLog;
import dev.jharness.events.EventBus;
import dev.jharness.events.HostClock;
import dev.jharness.events.Origin;
import dev.jharness.net.http.HttpClients;
import java.util.function.Function;
import java.util.function.Supplier;

/** Builds the provider for a model profile (D-032). */
public final class ModelProviders {

    private ModelProviders() {}

    public static ModelProvider create(ModelProfile p, EventBus bus, Supplier<Origin> origin) {
        return create(p, bus, origin, dev.jharness.config.Environment::get);
    }

    public static ModelProvider create(
            ModelProfile p, EventBus bus, Supplier<Origin> origin, Function<String, String> env) {
        return create(p, bus, origin, env, null);
    }

    /** @param waiter waits before a retry (spec 020); null for the real wait, which Esc ends */
    public static ModelProvider create(
            ModelProfile p, EventBus bus, Supplier<Origin> origin, Function<String, String> env, RetryWait waiter) {
        return create(p, bus, origin, env, waiter, null);
    }

    /**
     * @param bodies spec 206 (D-235): the session's body log, used only when the profile's {@code logBodies} is on; null for
     *        none
     */
    public static ModelProvider create(
            ModelProfile p,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env,
            RetryWait waiter,
            BodyLog bodies) {
        return create(p, bus, origin, env, waiter, bodies, HostClock.SYSTEM);
    }

    /** @param clock spec 183 (D-219): what the retry back-off and a server's retry-after read; {@link HostClock#SYSTEM} but in tests */
    public static ModelProvider create(
            ModelProfile p,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env,
            RetryWait waiter,
            BodyLog bodies,
            HostClock clock) {
        return create(p, bus, origin, env, waiter, bodies, clock, false);
    }

    /** @param offline whether the session is offline, so a request the egress proxy refused says so */
    public static ModelProvider create(
            ModelProfile p,
            EventBus bus,
            Supplier<Origin> origin,
            Function<String, String> env,
            RetryWait waiter,
            BodyLog bodies,
            HostClock clock,
            boolean offline) {
        BodyLog b = p.logBodies() ? bodies : null;
        HttpProvider h = switch (p.provider()) {
            case ModelProfile.OPENAI_COMPATIBLE ->
                new OpenAiCompatibleProvider(p, HttpClients.create(), bus, origin, env, waiter, b);
            case ModelProfile.ANTHROPIC -> new AnthropicProvider(p, HttpClients.create(), bus, origin, env, waiter, b);
            default -> throw new IllegalArgumentException("unknown provider " + p.provider());
        };
        h.clock = clock;
        h.offline = offline;
        return h;
    }
}
