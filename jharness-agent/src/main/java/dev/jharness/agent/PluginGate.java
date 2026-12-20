package dev.jharness.agent;

import dev.jharness.security.Caller;
import dev.jharness.security.Decision;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import dev.jharness.security.Unattended;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.BooleanSupplier;

/**
 * A plugin's gate (spec 128, D-167), around the session's, as {@link ToolsGate} is for a custom agent. It only narrows:
 * the agent-control methods and methods outside the manifest's {@code tools} are refused, every call in plan mode, calls
 * over the limits, and changes after 3 refused questions; the rest go to the session's gate as {@code plugin-NAME}, in
 * the session's mode, with questions that take yes or no only and are held like a background subagent's.
 */
final class PluginGate implements PermissionGate {

    /** The plugin's limits and question count, kept by {@link PluginRunner}. */
    interface Budget {
        /** Null when the call may go on, else why not; counts the call when it may. */
        String take(Operation op);

        /** Whether too many of its questions were refused for it to ask again (P-09). */
        boolean silenced();

        /** Whether plugin.js is still loading: no call counts or asks then, so every one is refused. */
        boolean loading();
    }

    private final PermissionGate next;
    private final String name;
    private final Set<String> tools;
    private final BooleanSupplier planMode;
    private final Budget budget;
    private final Unattended.Waiter waiter;

    PluginGate(
            PermissionGate next,
            String name,
            Set<String> tools,
            BooleanSupplier planMode,
            Budget budget,
            Unattended.Waiter waiter) {
        this.next = next;
        this.name = name;
        this.tools = tools;
        this.planMode = planMode;
        this.budget = budget;
        this.waiter = waiter;
    }

    String agent() {
        return "plugin-" + name;
    }

    @Override
    public Decision precheck(Operation op) {
        Decision d = refusal(op);
        return d != null ? d : next.precheck(op);
    }

    /** The refusals that need no question: barred, unlisted, plan mode, silenced changes; null when none applies. */
    private Decision refusal(Operation op) {
        if (budget.loading()) {
            return Decision.deny("plugin " + name
                    + " makes no api calls while plugin.js loads; call api from init, onEvents or onAction");
        }
        if (PluginLibrary.BARRED.contains(op.api())) {
            return Decision.deny("plugins can't use api." + op.api() + ": messages to agents go only through the user");
        }
        boolean listed = tools.contains(op.api())
                || op.api().equals("tool")
                        && tools.contains("tool:" + op.detail().path("tool").asText());
        if (!listed) {
            return Decision.deny("plugin " + name + " can't use api." + op.api() + " (its tools: "
                    + (tools.isEmpty() ? "none" : String.join(", ", new TreeSet<>(tools))) + ")");
        }
        if (planMode.getAsBoolean()) {
            return Decision.deny("plan mode: plugins make no api calls");
        }
        if (op.kind().changesState() && budget.silenced()) {
            return Decision.deny(
                    "plugin " + name + "'s changes are refused: 3 of its questions were refused (/plugins off " + name
                            + ", then on, to let it ask again)");
        }
        return null;
    }

    @Override
    public Decision decide(Operation op) {
        Decision refused = refusal(op);
        if (refused != null) {
            return refused;
        }
        String over = budget.take(op);
        if (over != null) {
            return Decision.deny(over);
        }
        var d = op.detail() == null
                ? dev.jharness.events.Json.object()
                : op.detail().deepCopy();
        d.put("yesNoOnly", true);
        Operation asked = new Operation(op.api(), op.kind(), op.summary(), d);
        String agent = agent();
        return Unattended.run(agent, waiter, () -> Caller.as(agent, () -> next.decide(asked)));
    }
}
