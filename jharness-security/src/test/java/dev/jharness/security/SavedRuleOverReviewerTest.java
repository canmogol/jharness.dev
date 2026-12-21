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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 132 (D-166): a rule the user saved for this project ("always for this project") answers before the reviewer's
 * model, in every mode; plan mode, CONFIG changes and the rule checks (D-110) are unchanged.
 */
class SavedRuleOverReviewerTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    final EventBus bus = new EventBus("s-saved");
    final List<Event> events = new ArrayList<>();
    final List<Operation> asked = new ArrayList<>();
    final List<String> modelAsked = new ArrayList<>();
    final List<String> checked = new ArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        home = tmp.resolve("home");
        ws = Files.createDirectories(tmp.resolve("ws"));
        bus.subscribe(events::add);
    }

    /** A reviewer whose model always gives {@code model}, and whose rule check asks about anything under {@code .github/}. */
    final class Fake implements ActionReviewer {
        final Outcome model;

        Fake(Outcome model) {
            this.model = model;
        }

        @Override
        public Verdict checks(Operation op, String agent) {
            checked.add(op.summary());
            String path = op.detail() == null ? "" : op.detail().path("path").asText("");
            return path.startsWith(".github/")
                    ? new Verdict(Outcome.ASK, -1, "rule check ci: this changes CI configuration")
                    : new Verdict(Outcome.KEEP, -1, "no rule check matched");
        }

        @Override
        public Verdict review(Operation op, String agent) {
            Verdict c = checks(op, agent);
            if (c.outcome() != Outcome.KEEP) {
                return c;
            }
            modelAsked.add(op.summary());
            return new Verdict(model, model == Outcome.DENY ? 0.01 : 0.07, "the model says " + model);
        }
    }

    private PermissionEngine engine(String mode, Prompter.Answer answer, ActionReviewer.Outcome model) {
        PermissionEngine e = new PermissionEngine(
                PermissionMode.of(mode),
                ProjectRules.load(home, ws),
                op -> {
                    asked.add(op);
                    return answer;
                },
                bus,
                () -> Origin.main(1));
        if (model != null) {
            e.useReviewer(new Fake(model));
        }
        return e;
    }

    private void save(Operation.Kind kind, String key) {
        ProjectRules.load(home, ws).add(new ProjectRules.Rule(kind, key));
    }

    static Operation edit(String path) {
        return new Operation(
                "editFile", Operation.Kind.WRITE, "edit " + path, Json.object().put("path", path));
    }

    /** AC-01: a saved write rule skips the model in ask, accept-edits and auto, with an asking or a refusing model. */
    @Test
    void aSavedRuleAnswersBeforeTheModelInEveryMode() {
        save(Operation.Kind.WRITE, "docs/DESIGN.md");
        for (ActionReviewer.Outcome model : List.of(ActionReviewer.Outcome.ASK, ActionReviewer.Outcome.DENY)) {
            for (String mode : List.of("ask", "accept-edits", "auto")) {
                asked.clear();
                modelAsked.clear();
                Decision d = engine(mode, Prompter.Answer.DENY, model).decide(edit("docs/DESIGN.md"));
                assertTrue(d.allowed(), mode + " " + model + ": " + d.reason());
                assertEquals("saved project rule", d.reason());
                assertTrue(asked.isEmpty(), mode + " " + model + " doesn't ask");
                assertTrue(modelAsked.isEmpty(), mode + " " + model + " doesn't ask the model");
            }
        }
    }

    /** AC-02: the log says why the model wasn't asked. */
    @Test
    void theSkipIsLogged() {
        save(Operation.Kind.WRITE, "docs/DESIGN.md");
        engine("auto", Prompter.Answer.DENY, ActionReviewer.Outcome.ASK).decide(edit("docs/DESIGN.md"));
        Event e = events.stream()
                .filter(x -> x.type().equals("review.skipped"))
                .findFirst()
                .orElseThrow();
        assertEquals("editFile", e.body().get("api").asText());
        assertEquals("write", e.body().get("kind").asText());
        assertEquals("saved project rule", e.body().get("reason").asText());
        assertEquals("main", e.agent());
    }

    /** AC-03: another path still goes to the model, which asks or refuses as before. */
    @Test
    void anotherPathStillGoesToTheModel() {
        save(Operation.Kind.WRITE, "docs/DESIGN.md");
        Decision d =
                engine("auto", Prompter.Answer.DENY, ActionReviewer.Outcome.ASK).decide(edit("docs/OTHER.md"));
        assertFalse(d.allowed());
        assertEquals(1, asked.size());
        assertEquals(List.of("edit docs/OTHER.md"), modelAsked);
        asked.clear();
        Decision refused =
                engine("ask", Prompter.Answer.ONCE, ActionReviewer.Outcome.DENY).decide(edit("docs/OTHER.md"));
        assertFalse(refused.allowed());
        assertTrue(asked.isEmpty(), "a refusal doesn't ask");
        assertTrue(events.stream().noneMatch(x -> x.type().equals("review.skipped")));
    }

    /** AC-04: a rule check still asks for an action a saved rule covers, in every mode. */
    @Test
    void aRuleCheckStillAsks() {
        save(Operation.Kind.WRITE, ".github/workflows/ci.yml");
        for (String mode : List.of("ask", "accept-edits", "auto")) {
            asked.clear();
            assertFalse(
                    engine(mode, Prompter.Answer.DENY, ActionReviewer.Outcome.ASK)
                            .decide(edit(".github/workflows/ci.yml"))
                            .allowed(),
                    mode);
            assertEquals(1, asked.size(), mode + " asks");
            assertEquals(
                    "rule check ci: this changes CI configuration",
                    asked.getFirst().detail().path("review").path("reason").asText());
        }
        assertTrue(modelAsked.isEmpty(), "the model is still skipped");
        assertTrue(
                events.stream().noneMatch(x -> x.type().equals("review.skipped")),
                "nothing was skipped: the user was asked");
    }

    /** AC-05: CONFIG asks in every mode, saved rules or not; plan mode refuses before anything. */
    @Test
    void configAndPlanAreUnchanged() {
        Operation config = new Operation(
                "saveCommand", Operation.Kind.CONFIG, "save /c-x", Json.object().put("path", "docs/DESIGN.md"));
        save(Operation.Kind.WRITE, "docs/DESIGN.md");
        assertFalse(engine("auto", Prompter.Answer.DENY, ActionReviewer.Outcome.ASK)
                .decide(config)
                .allowed());
        assertEquals(1, asked.size(), "a config change still asks");
        asked.clear();
        modelAsked.clear();
        checked.clear();
        assertFalse(engine("plan", Prompter.Answer.ONCE, ActionReviewer.Outcome.ASK)
                .decide(edit("docs/DESIGN.md"))
                .allowed());
        assertTrue(asked.isEmpty());
        assertTrue(modelAsked.isEmpty());
        assertTrue(checked.isEmpty(), "plan mode refuses before the reviewer");
    }

    /** AC-06: the user's report: "always" to a reviewer's question takes effect for the next identical action. */
    @Test
    void alwaysToTheReviewersQuestionTakesEffect() {
        for (String mode : List.of("ask", "accept-edits", "auto")) {
            asked.clear();
            modelAsked.clear();
            Operation op = edit("docs/" + mode + ".md");
            PermissionEngine e = engine(mode, Prompter.Answer.ALWAYS, ActionReviewer.Outcome.ASK);
            assertTrue(e.decide(op).allowed());
            assertTrue(e.decide(op).allowed());
            assertTrue(e.decide(op).allowed());
            assertEquals(1, asked.size(), mode + " asks once");
            assertEquals(1, modelAsked.size(), mode + " asks the model once");
        }
    }

    /** AC-07: without a reviewer nothing changes: auto allows, ask and accept-edits use the saved rule as before. */
    @Test
    void withoutAReviewerNothingChanges() {
        save(Operation.Kind.GIT_WRITE, "commit");
        Operation commit = new Operation(
                "git", Operation.Kind.GIT_WRITE, "git commit", Json.object().put("op", "commit"));
        assertEquals(
                "auto mode",
                engine("auto", Prompter.Answer.DENY, null).decide(commit).reason());
        assertEquals(
                "saved project rule",
                engine("ask", Prompter.Answer.DENY, null).decide(commit).reason());
        assertEquals(
                "saved project rule",
                engine("accept-edits", Prompter.Answer.DENY, null)
                        .decide(commit)
                        .reason());
        assertTrue(asked.isEmpty());
        assertTrue(events.stream().noneMatch(x -> x.type().equals("review.skipped")), "no reviewer, nothing skipped");
    }

    /** A move is covered only when both paths are; otherwise the model is asked (spec 079). */
    @Test
    void aMoveNeedsBothPaths() {
        save(Operation.Kind.WRITE, "b.md");
        Operation move = new Operation(
                "moveFile",
                Operation.Kind.WRITE,
                "move a.md → b.md",
                Json.object().put("from", "a.md").put("path", "b.md"));
        assertFalse(engine("auto", Prompter.Answer.DENY, ActionReviewer.Outcome.ASK)
                .decide(move)
                .allowed());
        assertEquals(1, modelAsked.size());
        save(Operation.Kind.WRITE, "a.md");
        assertTrue(engine("auto", Prompter.Answer.DENY, ActionReviewer.Outcome.ASK)
                .decide(move)
                .allowed());
        assertEquals(1, modelAsked.size());
    }
}
