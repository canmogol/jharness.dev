package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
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
 * Spec 126: the browser view hides the routine lines the TUI doesn't show until the menu's "details" is on. Runs the page's
 * {@code jharnessDetail} from {@code app.js} in GraalJS on events, and checks the menu and the toggle in the page's files.
 */
class ViewerDetailsTest {

    static Engine engine;
    static Context js;
    static Value detail;
    static String app;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        Matcher m = Pattern.compile("(?s)\nfunction jharnessDetail\\(ev\\) \\{.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessDetail at the top level");
        engine = Engine.newBuilder("js").option("engine.SpawnIsolate", "true").out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream()).build();
        js = Context.newBuilder("js").engine(engine).build();
        js.eval(Source.create("js", m.group()));
        detail = js.eval("js", "(e) => jharnessDetail(JSON.parse(e))");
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

    private static boolean detail(String event) {
        return detail.execute(event).asBoolean();
    }

    /** AC-02: hidden by default, as in the TUI. */
    @Test
    void routineLinesAreDetails() {
        assertTrue(detail("{\"type\":\"permission.decided\",\"allowed\":true,\"reason\":\"read-only\",\"summary\":\"git log\"}"));
        assertTrue(detail("{\"type\":\"process.completed\",\"executable\":\"git\",\"exitCode\":0,\"durationMs\":15}"));
        assertTrue(detail("{\"type\":\"api.call\",\"api\":\"git\",\"status\":\"ok\",\"summary\":\"git log\"}"));
        assertTrue(detail("{\"type\":\"process.completed\",\"executable\":\"git\",\"exitCode\":1,\"output\":\"\"}"),
                "git's config query found nothing: an answer, not a failure");
    }

    /** AC-03: what needs attention, and what the TUI shows, stays. */
    @Test
    void whatNeedsAttentionStays() {
        assertFalse(detail("{\"type\":\"permission.decided\",\"allowed\":false,\"reason\":\"denied by the user\"}"), "denied");
        assertFalse(detail("{\"type\":\"permission.decided\",\"allowed\":true,\"by\":\"terminal\"}"), "the answer to a question");
        assertFalse(detail("{\"type\":\"process.completed\",\"executable\":\"mvn\",\"exitCode\":1,\"output\":\"BUILD FAILURE\"}"), "exit 1 with output");
        assertFalse(detail("{\"type\":\"process.completed\",\"executable\":\"git\",\"exitCode\":128,\"output\":\"\"}"), "another exit");
        assertFalse(detail("{\"type\":\"process.completed\",\"executable\":\"mvn\",\"exitCode\":-1,\"cancelled\":true}"), "stopped");
        assertFalse(detail("{\"type\":\"process.completed\",\"executable\":\"mvn\",\"exitCode\":0,\"timedOut\":true}"), "timed out");
        assertFalse(detail("{\"type\":\"process.completed\",\"executable\":\"npm\",\"exitCode\":0,\"process\":\"p1\"}"), "a background process");
        assertFalse(detail("{\"type\":\"api.call\",\"api\":\"writeFile\",\"status\":\"denied\"}"), "a non-ok api call");
        assertFalse(detail("{\"type\":\"api.call\",\"api\":\"git\",\"status\":\"error\"}"), "a failed api call");
        assertFalse(detail("{\"type\":\"check.finished\",\"outcome\":\"passed\"}"), "spec 164: a check's result shows");
        assertFalse(detail("{\"type\":\"checks.still_failing\"}"));
        for (String type : new String[] {"permission.asked", "loop.code", "loop.result", "file.changed", "subagent.started",
                "subagent.completed", "context.compacted", "todo.updated", "hook.ran", "model.error", "turn.completed", "result"}) {
            assertFalse(detail("{\"type\":\"" + type + "\"}"), type);
        }
    }

    /** Spec 164, AC-10: a check's start is a detail; its result reads as in the TUI. */
    @Test
    void checkLines() throws IOException {
        assertTrue(detail("{\"type\":\"check.started\",\"check\":\"maven test\"}"));
        Matcher m = Pattern.compile("(?s)\nfunction jharnessCheckLine\\(ev\\) \\{.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessCheckLine at the top level");
        js.eval(Source.create("js", m.group()));
        Value line = js.eval("js", "(e) => jharnessCheckLine(JSON.parse(e))");
        assertEquals("check maven test: failed (exit 1, 2.1 s) \u2014 [ERROR] boom", line.execute(
                "{\"check\":\"maven test\",\"outcome\":\"failed\",\"exitCode\":1,\"durationMs\":2100,\"summary\":\"[ERROR] boom\"}").asString());
        assertEquals("check lint: passed (0.3 s)", line.execute("{\"check\":\"lint\",\"outcome\":\"passed\",\"durationMs\":300,\"summary\":\"\"}").asString());
        assertEquals("check lint: failed (timed out, 120.0 s)", line.execute(
                "{\"check\":\"lint\",\"outcome\":\"failed\",\"timedOut\":true,\"exitCode\":-1,\"durationMs\":120000}").asString());
        assertEquals("check x: could not run \u2014 no tool x", line.execute("{\"check\":\"x\",\"outcome\":\"error\",\"summary\":\"no tool x\"}").asString());
        assertTrue(app.contains("case \"check.finished\":\n        step(ev, jharnessCheckLine(ev), ev.outcome === \"passed\" ? \"\" : \"bad\");"), "the page uses it");
    }

    /** AC-01, AC-04: a "details" checkbox, off by default, remembered by the browser; a change re-filters the lines. */
    @Test
    void theMenuHasDetailsOffByDefault() throws IOException {
        String html = resource("index.html");
        assertTrue(html.contains("<input type=\"checkbox\" id=\"details\"> details</label>"), html);
        assertFalse(html.contains("id=\"details\" checked"), "off by default");
        assertTrue(app.contains("showDetails.checked = stored(\"jharness.details\") === \"on\";"), "remembered per browser");
        assertTrue(app.contains("store(\"jharness.details\", showDetails.checked ? \"on\" : \"off\"); filterAll();"), "re-filters on a change");
        assertTrue(app.contains("(node.classList.contains(\"detail\") && !showDetails.checked)"), "filterOne hides details when off");
    }
}
