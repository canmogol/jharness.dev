package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 193 (D-225): an unattended agent (D-065) never reaches the user, and gets exactly what D-010, D-041, D-065 and spec
 * 069 say for every kind of operation in every mode: reads are allowed; plan mode denies; a change to the user's setup is
 * always a question, so it is denied; otherwise the mode or a saved rule allows, and every other question is denied as
 * unattended.
 */
class UnattendedDecisionsTest {

    @TempDir
    Path tmp;

    final EventBus bus = new EventBus("s-unattended");
    final List<Event> events = new ArrayList<>();

    {
        bus.subscribe(events::add);
    }

    private PermissionEngine engine(PermissionMode mode, ProjectRules rules) {
        Prompter user = op -> fail("an unattended agent's question reached the user: " + op.summary());
        return new PermissionEngine(mode, rules, Unattended.guard(user), bus, () -> Origin.main(1));
    }

    private ProjectRules rules() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-" + System.nanoTime()));
        return ProjectRules.load(tmp.resolve("home"), ws);
    }

    static Operation of(Operation.Kind kind) {
        return new Operation(
                "api-" + kind.wire(),
                kind,
                kind.wire() + " something",
                Json.object().put("path", "a.txt").put("op", "x"));
    }

    /** What the decisions say an unattended agent gets: null for a denial as unattended. */
    static String expected(PermissionMode mode, Operation.Kind kind) {
        if (!kind.changesState()) {
            return "read-only";
        }
        if (mode == PermissionMode.PLAN) {
            return "plan";
        }
        if (kind == Operation.Kind.CONFIG) {
            return null;
        }
        if (mode == PermissionMode.AUTO) {
            return "auto mode";
        }
        if (mode == PermissionMode.ACCEPT_EDITS && kind == Operation.Kind.WRITE) {
            return "accept-edits mode";
        }
        return null;
    }

    @Test
    void everyKindInEveryModeGetsWhatTheDecisionsSay() throws Exception {
        for (PermissionMode mode : PermissionMode.values()) {
            for (Operation.Kind kind : Operation.Kind.values()) {
                events.clear();
                PermissionEngine e = engine(mode, rules());
                Decision d = Unattended.run("sub-1", () -> e.decide(of(kind)));
                String want = expected(mode, kind);
                String where = mode + " " + kind + ": " + d.reason();
                if (want == null) {
                    assertFalse(d.allowed(), where);
                    assertTrue(d.reason().startsWith(Unattended.REASON), where);
                    assertTrue(events.stream().anyMatch(x -> x.type().equals("permission.asked")), where);
                } else if (want.equals("plan")) {
                    assertFalse(d.allowed(), where);
                    assertTrue(d.reason().startsWith("plan mode is read-only"), where);
                } else {
                    assertTrue(d.allowed(), where);
                    assertEquals(want, d.reason(), where);
                    assertTrue(events.stream().noneMatch(x -> x.type().equals("permission.asked")), where + ": asked");
                }
            }
        }
    }

    @Test
    void aSavedRuleAllowsWhatItCoversButNeverAChangeToTheSetup() throws Exception {
        ProjectRules rules = rules();
        Operation write = of(Operation.Kind.WRITE);
        rules.add(ProjectRules.ruleFor(write));
        PermissionEngine e = engine(PermissionMode.ASK, rules);
        Decision d = Unattended.run("sub-1", () -> e.decide(write));
        assertTrue(d.allowed(), d.reason());
        assertEquals("saved project rule", d.reason());
        Operation other = new Operation(
                "writeFile", Operation.Kind.WRITE, "write b.txt", Json.object().put("path", "b.txt"));
        assertFalse(
                Unattended.run("sub-1", () -> e.decide(other)).allowed(), "a rule for one path covers only that path");
        assertNull(ProjectRules.ruleFor(of(Operation.Kind.CONFIG)), "no rule is ever saved for a change to the setup");
    }

    @Test
    void aStricterLimitForTheAgentStillApplies() throws Exception {
        PermissionEngine e = engine(PermissionMode.AUTO, rules());
        e.limit("sub-1", PermissionMode.PLAN);
        Decision d = Caller.as("sub-1", () -> Unattended.run("sub-1", () -> e.decide(of(Operation.Kind.WRITE))));
        assertFalse(d.allowed(), d.reason());
        assertTrue(d.reason().startsWith("plan mode is read-only"), d.reason());
    }

    @Test
    void aHeldQuestionGetsTheAnswerTheWaiterGives() throws Exception {
        PermissionEngine e = engine(PermissionMode.ASK, rules());
        // The user switched to the subagent and answered (D-072); or nobody did before the wait ended.
        Unattended.Waiter answered = (agent, op, real) -> Prompter.Answer.ONCE;
        Unattended.Waiter gaveUp = (agent, op, real) -> Prompter.Answer.UNATTENDED;
        assertTrue(Unattended.run("sub-1", answered, () -> e.decide(of(Operation.Kind.BUILD)))
                .allowed());
        Decision d = Unattended.run("sub-1", gaveUp, () -> e.decide(of(Operation.Kind.BUILD)));
        assertFalse(d.allowed());
        assertTrue(d.reason().startsWith(Unattended.REASON), d.reason());
    }
}
