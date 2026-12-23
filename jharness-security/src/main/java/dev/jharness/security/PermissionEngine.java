package dev.jharness.security;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.util.function.Supplier;

/**
 * The permission gate (D-010, D-041). Reads and events are allowed. For a state-changing operation:
 * {@code plan} denies; {@code auto} allows; {@code accept-edits} allows file writes; a saved project
 * rule allows; otherwise the {@link Prompter} is asked. The file policy is checked before the gate,
 * so no mode can reach a denied or read-only path. An optional {@link ActionReviewer} (spec 038, D-031)
 * is asked after the plan check and before the mode: it can deny, or make an allowed operation ask, but
 * never allows. Spec 132 (D-166): with a reviewer on, an operation a saved project rule covers runs only
 * the reviewer's rule checks (D-110), not its model; the rule is the user's own answer for this project.
 */
public final class PermissionEngine implements PermissionGate {

    private volatile PermissionMode mode;
    private final ProjectRules rules;
    private final Prompter prompter;
    private final EventBus bus;
    private final Supplier<Origin> origin;
    private volatile ActionReviewer reviewer;
    /** Spec 069: agents that run stricter than the session, by name ({@link Caller}). */
    private final java.util.Map<String, PermissionMode> limits = new java.util.concurrent.ConcurrentHashMap<>();

    public PermissionEngine(
            PermissionMode mode, ProjectRules rules, Prompter prompter, EventBus bus, Supplier<Origin> origin) {
        this.mode = mode;
        this.rules = rules;
        this.prompter = prompter;
        this.bus = bus;
        this.origin = origin;
    }

    public PermissionMode mode() {
        return mode;
    }

    /** {@code /plan} and an approved plan (spec 036) switch the mode during a session. */
    public void mode(PermissionMode m) {
        mode = m;
    }

    /** Spec 069: {@code agent} runs in the stricter of {@code m} and the session's mode, decided at each call; null removes it. */
    public void limit(String agent, PermissionMode m) {
        if (m == null) {
            limits.remove(agent);
        } else {
            limits.put(agent, m);
        }
    }

    /** Spec 069: the mode {@code agent}'s calls are decided in now. */
    public PermissionMode mode(String agent) {
        return PermissionMode.stricter(mode, limits.get(agent));
    }

    /** Sets the action reviewer (spec 038); null turns it off. */
    public void useReviewer(ActionReviewer r) {
        reviewer = r;
    }

    @Override
    public Decision decide(Operation op) {
        if (!op.kind().changesState()) {
            return Decision.allow("read-only");
        }
        PermissionMode mode = mode(Caller.current());
        if (mode == PermissionMode.PLAN) {
            return Decision.deny("plan mode is read-only: " + op.summary());
        }
        ActionReviewer r = reviewer;
        if (r != null) {
            // Spec 132 (D-166): a saved rule answers instead of the model, never instead of the rule checks.
            // CONFIG has no saved rules (spec 069); the check keeps that true even for a hand-edited rules file.
            boolean saved = op.kind() != Operation.Kind.CONFIG && rules.allows(op);
            ActionReviewer.Verdict v = saved ? r.checks(op, Caller.current()) : r.review(op, Caller.current());
            if (v.outcome() == ActionReviewer.Outcome.DENY) {
                return Decision.deny(v.reason() + ": " + op.summary());
            }
            if (v.outcome() == ActionReviewer.Outcome.ASK) {
                var d = op.detail() == null ? Json.object() : op.detail().deepCopy();
                d.putObject("review").put("reason", v.reason()).put("confidence", v.confidence());
                return ask(new Operation(op.api(), op.kind(), op.summary(), d));
            }
            if (saved) {
                bus.publish(
                        callerOrigin(),
                        "review.skipped",
                        Json.object()
                                .put("api", op.api())
                                .put("kind", op.kind().wire())
                                .put("reason", "saved project rule"));
                return Decision.allow("saved project rule");
            }
        }
        if (op.kind() == Operation.Kind.CONFIG) {
            // Spec 069: the user reads every change to their setup; no mode or saved rule answers for them.
            Decision d = ask(op);
            return d;
        }
        switch (mode) {
            case AUTO:
                return Decision.allow("auto mode");
            case ACCEPT_EDITS:
                if (op.kind() == Operation.Kind.WRITE) {
                    return Decision.allow("accept-edits mode");
                }
                break;
            default:
                break;
        }
        if (rules.allows(op)) {
            return Decision.allow("saved project rule");
        }
        return ask(op);
    }

    /** The agent the decision is for (a subagent, a plugin), so its events carry that agent, not main (security review of spec 128). */
    private Origin callerOrigin() {
        Origin o = origin.get();
        String c = Caller.current();
        return c.equals("main") ? o : new Origin(c, o.turn());
    }

    private Decision ask(Operation op) {
        bus.publish(
                callerOrigin(),
                "permission.asked",
                Json.object().put("api", op.api()).put("kind", op.kind().wire()).put("summary", op.summary()));
        AnsweredBy.clear();
        Prompter.Answer a = prompter.ask(op);
        if (a == Prompter.Answer.ALWAYS && op.yesNoOnly()) {
            // Spec 128 (D-167): a question that takes yes or no saves no rule, whoever answered "always".
            a = Prompter.Answer.ONCE;
        }
        // Spec 120: who answered, for permission.decided.
        String by = AnsweredBy.take();
        return answered(op, a).by(by);
    }

    private Decision answered(Operation op, Prompter.Answer a) {
        return switch (a) {
            case ONCE -> Decision.allow("approved by the user");
            case ALWAYS -> {
                if (op.kind() == Operation.Kind.CONFIG) {
                    yield Decision.allow("approved by the user");
                }
                ProjectRules.Rule r = ProjectRules.ruleFor(op);
                if (r != null) {
                    rules.add(r);
                    var e = Json.object().put("kind", r.kind().wire());
                    e.put(
                            r.kind() == Operation.Kind.WRITE || r.kind() == Operation.Kind.DELETE ? "path" : "op",
                            r.key());
                    bus.publish(callerOrigin(), "permission.rule_added", e);
                }
                yield Decision.allow("approved by the user for this project");
            }
            case DENY -> Decision.deny("denied by the user: " + op.summary());
            case NOBODY -> Decision.deny(Prompter.NOBODY_REASON + ": " + op.summary());
            case UNATTENDED -> Decision.deny(Unattended.REASON + ": " + op.summary());
        };
    }
}
