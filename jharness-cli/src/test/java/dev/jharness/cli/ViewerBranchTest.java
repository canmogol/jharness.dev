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
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 137: the browser view's header shows the workspace with its branch. Runs {@code jharnessWhere} from {@code app.js}
 * in GraalJS, and checks that the page sets it with textContent, from session.started, git.branch and the control state.
 */
class ViewerBranchTest {

    static Engine engine;
    static Context js;
    static String app;

    @BeforeAll
    static void load() throws IOException {
        try (InputStream in = dev.jharness.web.SessionViewer.class.getResourceAsStream("app.js")) {
            assertNotNull(in);
            app = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        Matcher m = Pattern.compile("(?s)\nfunction jharnessWhere\\(.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessWhere at the top level");
        js.eval(Source.create("js", m.group()));
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    private static String where(String w) {
        return js.eval("js", "jharnessWhere(" + w + ")").asString();
    }

    @Test
    void theHeaderNamesTheBranch() {
        assertEquals(
                "/src/menu.stream (master) · trusted",
                where("{workspace: '/src/menu.stream', branch: 'master', trusted: true}"));
        assertEquals(
                "/src/menu.stream (3714d5d) · not trusted · offline",
                where("{workspace: '/src/menu.stream', branch: '3714d5d', trusted: false, offline: true}"));
        assertEquals(
                "/src/plain · trusted", where("{workspace: '/src/plain', branch: null, trusted: true}"), "outside git");
        assertEquals("/w · trusted", where("{workspace: '/w', trusted: true}"), "a log from before spec 137");
        assertEquals(
                "/w (" + "b".repeat(31) + "…) · trusted",
                where("{workspace: '/w', branch: '" + "b".repeat(40) + "', trusted: true}"));
    }

    @Test
    void controlsInTheNameAreReplaced() {
        assertEquals(
                "/w (x?]0;p??[2J??abc) · trusted",
                where("{workspace: '/w', branch: 'x\\u001b]0;p\\u0007\\u001b[2J\\u009b\\u202eabc', trusted: true}"));
    }

    @Test
    void thePageSetsItWithTextContent() {
        assertTrue(app.contains("where.textContent = jharnessWhere(placed);"), "session.started and git.branch");
        assertTrue(app.contains("case \"git.branch\":"), "the change event");
        assertTrue(app.contains("st.branch !== undefined"), "the control link's state");
        assertFalse(app.contains("setAttribute"), "CSP: no attributes from text");
        assertFalse(app.contains("innerHTML"), "no markup from text");
    }
}
