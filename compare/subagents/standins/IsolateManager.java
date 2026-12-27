package dev.jharness.sandbox;

import dev.jharness.config.SandboxSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.util.function.Supplier;

/** Makes the stand-ins. */
public final class IsolateManager {
    public IsolateManager(SandboxSettings settings, EventBus bus, Supplier<Origin> origin) {}

    public AgentIsolate create(String agent, String profileName) {
        return new AgentIsolate(agent);
    }
}
