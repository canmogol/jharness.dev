package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 176 (D-212): the browser view's Events select, the same four levels as {@code /events}, filtering only by the
 * host's {@code level}; the stored choice; and the Agent select's main, each subagent, all. Runs the page's top-level
 * functions from {@code app.js} in GraalJS and checks the markup and wiring.
 */
class ViewerEventsTest {

    static Engine engine;
    static Context js;
    static String app;
    static String html;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        html = resource("index.html");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        for (String fn : List.of(
                "jharnessShows",
                "jharnessEventsChoice",
                "jharnessAgentLabel",
                "jharnessAgentChoices",
                "jharnessCheckLine",
                "jharnessCodeStep",
                "jharnessNudgeLine")) {
            Matcher m = Pattern.compile("(?s)\nfunction " + fn + "\\(.*?\n}\n").matcher(app);
            assertTrue(m.find(), "app.js defines " + fn + " at the top level");
            js.eval(Source.create("js", m.group()));
        }
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    private static String resource(String name) throws IOException {
        try (InputStream in = dev.jharness.web.SessionViewer.class.getResourceAsStream(name)) {
            assertNotNull(in, name);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static String eval(String code) {
        return js.eval("js", code).asString();
    }

    /** AC-04: the page's filter is the terminal's: a choice shows its level and the lower ones; unknown is all. */
    @Test
    void theFilterMatchesTheTerminals() {
        List<String> levels = dev.jharness.events.EventLevel.LEVELS;
        for (String c : levels) {
            for (String l : List.of("none", "steps", "details", "all", "bogus", "")) {
                assertEquals(
                        String.valueOf(dev.jharness.events.EventLevel.shows(c, l)),
                        eval("String(jharnessShows('" + c + "', '" + l + "'))"),
                        c + " " + l);
            }
            assertEquals(
                    String.valueOf(c.equals("all")),
                    eval("String(jharnessShows('" + c + "', undefined))"),
                    "no level counts as all");
        }
    }

    /** AC-04: a stored choice; else details for a browser that had spec 126's details on; else steps. */
    @Test
    void theStoredChoice() {
        assertEquals("all", eval("jharnessEventsChoice('all', null)"));
        assertEquals("none", eval("jharnessEventsChoice('none', 'on')"));
        assertEquals("details", eval("jharnessEventsChoice(null, 'on')"));
        assertEquals("steps", eval("jharnessEventsChoice(null, 'off')"));
        assertEquals("steps", eval("jharnessEventsChoice('loud', null)"));
    }

    /** AC-07: main, each subagent once (a custom agent's by its name and sub-N), then all; no plugin or dictation. */
    @Test
    void theAgentChoicesAreFollows() {
        String choices =
                "JSON.stringify(jharnessAgentChoices([{name: 'sub-1', customAgent: 'jack'}, {name: 'sub-2', customAgent: 'default'},"
                        + " {name: 'sub-1'}, {name: 'plugin-x'}, {name: 'dictation'}]))";
        assertEquals(
                "[{\"value\":\"main\",\"label\":\"main\"},{\"value\":\"sub-1\",\"label\":\"jack (sub-1)\"},"
                        + "{\"value\":\"sub-2\",\"label\":\"sub-2\"},{\"value\":\"\",\"label\":\"all\"}]",
                eval(choices));
        assertEquals("main,all", eval("jharnessAgentChoices(null).map(c => c.label).join()"));
    }

    /** AC-04: an Events select with the four levels, steps by default; no details or every-event checkbox; thinking stays. */
    @Test
    void theViewHasAnEventsSelect() {
        String view = html.substring(
                html.indexOf("<details id=\"pView\""),
                html.indexOf("</details>", html.indexOf("<details id=\"pView\"")));
        Matcher m = Pattern.compile("<select id=\"events\"[^>]*>(.*?)</select>", Pattern.DOTALL)
                .matcher(view);
        assertTrue(m.find(), view);
        List<String> values = Pattern.compile("<option value=\"(\\w+)\"")
                .matcher(m.group(1))
                .results()
                .map(r -> r.group(1))
                .toList();
        assertEquals(dev.jharness.events.EventLevel.LEVELS, values);
        assertTrue(m.group(1).contains("<option value=\"steps\" selected>"), "steps by default, as the terminal");
        assertFalse(view.contains("id=\"details\"") || view.contains("id=\"raw\""), "the checkboxes are gone");
        assertFalse(view.contains("every event"));
        assertTrue(view.contains("<input type=\"checkbox\" id=\"thinking\"> thinking"), "thinking stays a toggle");
        assertTrue(
                view.contains(
                        "<select id=\"agent\"><option value=\"main\">main</option><option value=\"\" selected>all</option></select>"),
                view);
    }

    /** AC-04: lines hide and show only by the event's level; the choice is stored per browser; the page classifies nothing. */
    @Test
    void thePageFiltersByTheLevelOnly() {
        assertTrue(app.contains("node.dataset.level = level || ev.level || \"all\";"));
        assertTrue(app.contains("!jharnessShows(eventsSel.value, node.dataset.level)"));
        assertTrue(app.contains(
                "eventsSel.value = jharnessEventsChoice(stored(\"jharness.events\"), stored(\"jharness.details\"));"));
        assertTrue(app.contains("store(\"jharness.events\", eventsSel.value); filterAll();"));
        assertTrue(app.contains("add(ev, raw, \"all\");"), "an event line shows at all");
        assertFalse(
                app.contains("jharnessDetail") || app.contains("classList.contains(\"detail\")"),
                "no classification of its own");
    }

    /** Spec 164: a check's result line in the page reads as the terminal's. */
    @Test
    void checkLines() {
        Value line = js.eval("js", "(e) => jharnessCheckLine(JSON.parse(e))");
        assertEquals(
                "check maven test: failed (exit 1, 2.1 s) \u2014 [ERROR] boom",
                line.execute(
                                "{\"check\":\"maven test\",\"outcome\":\"failed\",\"exitCode\":1,\"durationMs\":2100,\"summary\":\"[ERROR] boom\"}")
                        .asString());
        assertEquals(
                "check lint: passed (0.3 s)",
                line.execute("{\"check\":\"lint\",\"outcome\":\"passed\",\"durationMs\":300,\"summary\":\"\"}")
                        .asString());
        assertEquals(
                "check lint: failed (timed out, 120.0 s)",
                line.execute(
                                "{\"check\":\"lint\",\"outcome\":\"failed\",\"timedOut\":true,\"exitCode\":-1,\"durationMs\":120000}")
                        .asString());
        assertEquals(
                "check x: could not run \u2014 no tool x",
                line.execute("{\"check\":\"x\",\"outcome\":\"error\",\"summary\":\"no tool x\"}")
                        .asString());
        assertTrue(
                app.contains(
                        "case \"check.finished\":\n        step(ev, jharnessCheckLine(ev), ev.outcome === \"passed\" ? \"\" : \"bad\");"),
                "the page uses it");
    }

    /** Spec 221, AC-06: code run without its opening line and the reminders read as in the terminal. */
    @Test
    void codeWithoutItsOpeningLine() {
        Value step = js.eval("js", "(e) => jharnessCodeStep(JSON.parse(e))");
        assertEquals(
                "step 1: running 1 line",
                step.execute("{\"step\":1,\"lines\":1}").asString());
        assertEquals(
                "step 2: running 3 lines (the js line before them was missing)",
                step.execute("{\"step\":2,\"lines\":3,\"fence\":\"missing\"}").asString());
        assertEquals(
                "step 3: running 1 line (the js line before it was missing)",
                step.execute("{\"step\":3,\"lines\":1,\"fence\":\"missing\"}").asString());
        Value nudge = js.eval("js", "(e) => jharnessNudgeLine(JSON.parse(e))");
        String first = "that code didn't run (code outside a code block); asking for it in a js block";
        assertEquals(
                first,
                nudge.execute("{\"reason\":\"code outside a code block\"}").asString(),
                "a log from before the attempts");
        assertEquals(
                first,
                nudge.execute("{\"reason\":\"code outside a code block\",\"attempt\":1}")
                        .asString());
        assertEquals(
                "that code didn't run (code outside a code block); asking again for it in a js block",
                nudge.execute("{\"reason\":\"code outside a code block\",\"attempt\":2}")
                        .asString());
        assertTrue(app.contains("step(ev, jharnessCodeStep(ev));"), "the page uses it");
        assertTrue(app.contains("step(ev, jharnessNudgeLine(ev));"), "the page uses it");
    }
}
