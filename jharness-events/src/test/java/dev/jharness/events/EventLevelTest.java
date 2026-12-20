package dev.jharness.events;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 176 (D-212): the host's one function for an event's level, the filter both views use, and old lines. */
class EventLevelTest {

    private static String level(String agent, String type, String body) {
        return EventLevel.of(agent, type, Json.parseObject(body));
    }

    @Test
    void theFourLevelsInOrder() {
        assertEquals(List.of("none", "steps", "details", "all"), EventLevel.LEVELS);
    }

    /** AC-03, AC-04: a choice shows its own level and every lower one. */
    @Test
    void aChoiceShowsItsLevelAndTheLowerOnes() {
        for (int c = 0; c < 4; c++) {
            for (int l = 0; l < 4; l++) {
                assertEquals(l <= c, EventLevel.shows(EventLevel.LEVELS.get(c), EventLevel.LEVELS.get(l)), c + " " + l);
            }
        }
        assertTrue(EventLevel.shows("all", "bogus"), "an unknown level counts as all");
        assertFalse(EventLevel.shows("details", null));
        assertTrue(EventLevel.shows("bogus", "steps"), "an unknown choice counts as steps, the default");
        assertFalse(EventLevel.shows("bogus", "details"));
    }

    /** AC-01: replies and what needs the user show at every level. */
    @Test
    void repliesAndQuestionsAreNone() {
        for (String t : List.of(
                "model.delta",
                "model.completed",
                "turn.started",
                "permission.asked",
                "subagent.waiting",
                "file.changed",
                "todo.updated",
                "plan.proposed",
                "git.credentials_needed",
                "session.log_notice",
                "secrets.short",
                "model.error",
                "model.retry")) {
            assertEquals("none", level("main", t, "{}"), t);
        }
    }

    @Test
    void stepsAndDetails() {
        for (String t : List.of(
                "loop.code",
                "loop.result",
                "subagent.started",
                "subagent.completed",
                "subagent.closed",
                "review.skipped")) {
            assertEquals("steps", level("sub-1", t, "{}"), t);
        }
        assertEquals("details", level("main", "api.call", "{\"api\":\"git\",\"status\":\"ok\"}"));
        assertEquals("details", level("main", "api.call", "{\"api\":\"writeFile\",\"status\":\"denied\"}"));
        assertEquals("details", level("main", "permission.decided", "{\"allowed\":true}"));
        assertEquals("details", level("main", "process.completed", "{\"executable\":\"git\",\"exitCode\":0}"));
        assertEquals("all", level("main", "model.request", "{}"));
        assertEquals("all", level("main", "http.response", "{}"));
        assertEquals("all", level("main", "agent.note", "{}"), "a guest's own events");
    }

    /** The body's conditions are the host's too: neither view looks at them. */
    @Test
    void conditionsOnTheBody() {
        assertEquals("all", level("main", "hook.ran", "{\"outcome\":\"ok\"}"));
        assertEquals("none", level("main", "hook.ran", "{\"outcome\":\"block\"}"));
        assertEquals(
                "none",
                level("main", "process.completed", "{\"process\":\"p1\",\"exitCode\":0}"),
                "a background process ended");
        assertEquals("steps", level("main", "process.started", "{\"background\":true}"));
        assertEquals("all", level("main", "process.started", "{\"background\":false}"));
        assertEquals("none", level("sub-1", "subagent.wait_ended", "{\"outcome\":\"timeout\"}"));
        assertEquals("all", level("sub-1", "subagent.wait_ended", "{\"outcome\":\"answered\"}"));
        assertEquals("none", level("main", "question.wait_ended", "{\"outcome\":\"stopped\"}"));
        assertEquals("none", level("main", "review.verdict", "{\"outcome\":\"deny\"}"));
        assertEquals("all", level("main", "review.verdict", "{\"outcome\":\"allow\"}"));
        assertEquals("none", level("main", "context.compacted", "{\"by\":\"auto\"}"));
        assertEquals("steps", level("main", "context.compacted", "{\"by\":\"user\"}"));
        assertEquals(
                "steps", level("main", "instructions.loaded", "{\"folder\":\"web\",\"files\":[\"web/AGENTS.md\"]}"));
        assertEquals(
                "all",
                level("main", "instructions.loaded", "{\"files\":[\"AGENTS.md\"]}"),
                "the start's instruction files");
        assertEquals("steps", level("main", "lsp.diagnostics", "{\"server\":\"jdtls\",\"errors\":1}"));
        assertEquals("steps", level("main", "lsp.started", "{\"server\":\"jdtls\"}"));
        assertEquals("steps", level("main", "hook.saved", "{\"name\":\"no-force-push\"}"), "/hook-from-rule's steps");
        assertEquals("none", level("main", "lsp.stopped", "{\"reason\":\"crashed\"}"));
        assertEquals("none", level("main", "lsp.stopped", "{\"reason\":\"start_failed\"}"));
        assertEquals("steps", level("main", "lsp.stopped", "{\"reason\":\"idle\"}"));
        assertEquals("all", level("main", "lsp.stopped", "{\"reason\":\"exit\"}"));
        assertEquals("steps", level("main", "turn.completed", "{\"stopReason\":\"done\"}"));
        assertEquals(
                "none", level("main", "turn.completed", "{\"stopReason\":\"interrupted\",\"notice\":\"stopped\"}"));
    }

    @Test
    void pluginsAndDictation() {
        assertEquals("all", level("plugin-x", "plugins.display", "{}"));
        assertEquals("none", level("plugin-x", "plugins.failed", "{}"));
        assertEquals("none", level("main", "plugins.toggled", "{\"on\":false,\"by\":\"host\"}"));
        assertEquals("all", level("main", "plugins.toggled", "{\"on\":false,\"by\":\"user\"}"));
        assertEquals("none", level("plugin-x", "subagent.waiting", "{}"));
        assertEquals("all", level("plugin-x", "loop.code", "{}"), "a plugin's steps stay in its pane");
        assertEquals("all", level("dictation", "process.completed", "{\"exitCode\":0}"));
    }

    /** AC-01: a line from before spec 176 gets the level after its type; a stamped one, or no event, stays as it is. */
    @Test
    void oldLinesGetTheLevel() {
        assertEquals(
                "{\"id\":\"1\",\"agent\":\"main\",\"type\":\"loop.code\",\"level\":\"steps\",\"step\":1}",
                EventLevel.stampLine("{\"id\":\"1\",\"agent\":\"main\",\"type\":\"loop.code\",\"step\":1}"));
        String stamped = "{\"type\":\"loop.code\",\"level\":\"all\"}";
        assertSame(stamped, EventLevel.stampLine(stamped), "the host's level stays");
        assertEquals(
                "{\"type\":\"loop.code\",\"level\":\"steps\"}",
                EventLevel.stampLine("{\"type\":\"loop.code\",\"level\":\"loud\"}"),
                "an unknown level, such as an old guest field, is the host's again");
        assertEquals("{\"a\":1}", EventLevel.stampLine("{\"a\":1}"));
        assertEquals("not json", EventLevel.stampLine("not json"));
    }
}
