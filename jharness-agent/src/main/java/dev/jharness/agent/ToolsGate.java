package dev.jharness.agent;

import dev.jharness.security.Decision;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import java.util.Set;
import java.util.TreeSet;

/**
 * Refuses the {@code api} methods a custom agent doesn't list in {@code tools} (spec 025), before the usual
 * gate. {@code tool} allows every defined tool; {@code tool:NAME} allows one (spec 028).
 */
final class ToolsGate implements PermissionGate {

    private final PermissionGate next;
    private final String agent;
    private final Set<String> tools;

    ToolsGate(PermissionGate next, String agent, Set<String> tools) {
        this.next = next;
        this.agent = agent;
        this.tools = tools;
    }

    @Override
    public Decision precheck(Operation op) {
        Decision d = refusal(op);
        return d != null ? d : next.precheck(op);
    }

    private Decision refusal(Operation op) {
        boolean allowed = tools.contains(op.api())
                || op.api().equals("tool")
                        && tools.contains("tool:" + op.detail().path("tool").asText());
        return allowed
                ? null
                : Decision.deny("agent " + agent + " can't use api." + op.api() + " (its tools: "
                        + String.join(", ", new TreeSet<>(tools)) + ")");
    }

    @Override
    public Decision decide(Operation op) {
        Decision d = refusal(op);
        return d != null ? d : next.decide(op);
    }
}
