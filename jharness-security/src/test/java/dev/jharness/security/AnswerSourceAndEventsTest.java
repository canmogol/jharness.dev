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
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 155: the gate's newer behaviour, asserted: who answered a question (spec 120), the agent its events carry (spec
 * 128's security review), yes-or-no questions that save no rule (spec 128, D-167), and the wrapper gate's precheck.
 */
class AnswerSourceAndEventsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    final EventBus bus = new EventBus("s-answer");
    final List<Event> events = new ArrayList<>();
    final List<String> asked = new ArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        home = tmp.resolve("home");
        ws = Files.createDirectories(tmp.resolve("ws"));
        bus.subscribe(events::add);
        AnsweredBy.clear();
    }

    @AfterEach
    void tearDown() {
        AnsweredBy.clear();
    }

    static Operation write(String path) {
        return new Operation(
                "writeFile",
                Operation.Kind.WRITE,
                "write " + path,
                Json.object().put("path", path));
    }

    static Operation commit() {
        return new Operation(
                "git", Operation.Kind.GIT_WRITE, "git commit", Json.object().put("op", "commit"));
    }

    private PermissionEngine engine(Prompter prompter) {
        return new PermissionEngine(
                PermissionMode.ASK,
                ProjectRules.load(home, ws),
                op -> {
                    asked.add(op.summary());
                    return prompter.ask(op);
                },
                bus,
                () -> Origin.main(4));
    }

    private List<Event> ofType(String type) {
        return events.stream().filter(e -> e.type().equals(type)).toList();
    }

    @Test
    void takeReturnsTheAnswerOnceThenNothing() {
        assertNull(AnsweredBy.take(), "nothing set");
        AnsweredBy.set("browser");
        assertEquals("browser", AnsweredBy.take());
        assertNull(AnsweredBy.take(), "take forgets it");
        AnsweredBy.set("terminal");
        AnsweredBy.clear();
        assertNull(AnsweredBy.take(), "clear forgets it");
    }

    @Test
    void theDecisionSaysWhoAnswered() {
        Decision d = engine(op -> {
                    AnsweredBy.set("browser");
                    return Prompter.Answer.ONCE;
                })
                .decide(write("a.txt"));
        assertTrue(d.allowed());
        assertEquals("browser", d.by());
        assertNull(AnsweredBy.take(), "the engine took it");
        assertEquals("approved by the user", d.reason());
    }

    @Test
    void anEarlierAnswersSourceIsNotCarriedOver() {
        AnsweredBy.set("terminal");
        Decision d = engine(op -> Prompter.Answer.DENY).decide(write("a.txt"));
        assertFalse(d.allowed());
        assertNull(d.by(), "the prompter set no one this time");
        assertNull(
                new PermissionEngine(
                                PermissionMode.AUTO,
                                ProjectRules.load(home, ws),
                                Prompter.none(),
                                bus,
                                () -> Origin.main(1))
                        .decide(write("a.txt"))
                        .by(),
                "a mode answered, not a person");
    }

    @Test
    void aSubagentsEventsCarryTheSubagent() {
        PermissionEngine e = engine(op -> Prompter.Answer.ALWAYS);
        Caller.as("sub-2", () -> e.decide(write("src/A.java")));
        e.decide(commit());
        List<Event> asks = ofType("permission.asked");
        assertEquals(2, asks.size());
        assertEquals("sub-2", asks.get(0).agent());
        assertEquals(4, asks.get(0).turn(), "the turn stays the session's");
        assertEquals("main", asks.get(1).agent());
        List<Event> added = ofType("permission.rule_added");
        assertEquals(List.of("sub-2", "main"), added.stream().map(Event::agent).toList());
        assertEquals("src/A.java", added.get(0).body().path("path").asText(), "a write rule names its path");
        assertTrue(added.get(0).body().path("op").isMissingNode());
        assertEquals("commit", added.get(1).body().path("op").asText(), "a git rule names its op");
        assertTrue(added.get(1).body().path("path").isMissingNode());
        assertEquals("write", added.get(0).body().path("kind").asText());
    }

    @Test
    void aDeleteRuleNamesItsPath() {
        Operation del = new Operation(
                "deleteFile",
                Operation.Kind.DELETE,
                "delete old.txt",
                Json.object().put("path", "old.txt"));
        engine(op -> Prompter.Answer.ALWAYS).decide(del);
        Event added = ofType("permission.rule_added").get(0);
        assertEquals("old.txt", added.body().path("path").asText());
        assertTrue(added.body().path("op").isMissingNode());
    }

    @Test
    void whichQuestionsTakeOnlyYesOrNo() {
        assertTrue(new Operation("saveCommand", Operation.Kind.CONFIG, "save", Json.object()).yesNoOnly(), "config");
        assertTrue(
                new Operation("proposePlan", Operation.Kind.SESSION, "plan", null).yesNoOnly(),
                "a plan, even without detail");
        assertTrue(
                new Operation(
                                "writeFile",
                                Operation.Kind.WRITE,
                                "w",
                                Json.object().put("yesNoOnly", true))
                        .yesNoOnly(),
                "a plugin's call");
        assertFalse(new Operation(
                        "writeFile", Operation.Kind.WRITE, "w", Json.object().put("yesNoOnly", false))
                .yesNoOnly());
        assertFalse(write("a").yesNoOnly());
        assertFalse(new Operation("writeFile", Operation.Kind.WRITE, "w", null).yesNoOnly(), "no detail");
    }

    @Test
    void alwaysToAYesNoQuestionSavesNoRule() {
        Operation plugin = new Operation(
                "writeFile",
                Operation.Kind.WRITE,
                "write p.txt",
                Json.object().put("path", "p.txt").put("yesNoOnly", true));
        PermissionEngine e = engine(op -> Prompter.Answer.ALWAYS);
        Decision d = e.decide(plugin);
        assertTrue(d.allowed());
        assertEquals("approved by the user", d.reason(), "taken as once");
        assertTrue(ofType("permission.rule_added").isEmpty());
        e.decide(plugin);
        assertEquals(2, asked.size(), "asks again");
        assertFalse(Files.exists(ProjectRules.fileFor(home, ws)), "no rule file written");
    }

    @Test
    void callerMarksNestAndRestore() {
        assertEquals("main", Caller.current());
        String inner = Caller.as("sub-1", () -> Caller.as("plugin-x", Caller::current) + "/" + Caller.current());
        assertEquals("plugin-x/sub-1", inner, "the outer mark comes back after the inner call");
        assertEquals("main", Caller.current());
    }

    @Test
    void aWrapperGateDecidesOutsideAndPrechecksInside() {
        Decision refused = Decision.deny("not in the manifest");
        PermissionGate inner = new PermissionGate() {
            @Override
            public Decision decide(Operation op) {
                return Decision.deny("inner decided");
            }

            @Override
            public Decision precheck(Operation op) {
                return refused;
            }
        };
        PermissionGate outer = op -> Decision.allow("outer decided");
        PermissionGate g = PermissionGate.around(inner, outer);
        assertEquals("outer decided", g.decide(write("a")).reason());
        assertSame(refused, g.precheck(write("a")));
        assertNull(outer.precheck(write("a")), "by default nothing is refused ahead of the decision");
        Decision all = PermissionGate.allowAll().decide(write("a"));
        assertTrue(all.allowed());
        assertNull(all.by());
    }
}
