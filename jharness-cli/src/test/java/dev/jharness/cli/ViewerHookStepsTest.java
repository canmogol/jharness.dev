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

/** Spec 167 (D-203): the browser view shows {@code /hook-from-rule}'s events as step lines; runs {@code jharnessHookStep} in GraalJS. */
class ViewerHookStepsTest {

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
        Matcher m =
                Pattern.compile("(?s)\nfunction jharnessHookStep\\(.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessHookStep at the top level");
        js.eval(Source.create("js", m.group()));
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    private static String step(String ev) {
        Value v = js.eval(
                "js", "(function () { const h = jharnessHookStep(" + ev + "); return h.cls + '|' + h.text; })()");
        return v.asString();
    }

    @Test
    void eachStepHasALine() {
        assertEquals(
                "|hook no-lock-edits drafted for: Never edit package-lock.json. (4 cases, ~/.jharness/hooks/no-lock-edits.js)",
                step(
                        "{type: 'hook.proposed', rule: 'Never edit package-lock.json.', hookable: true, name: 'no-lock-edits', cases: 4,"
                                + " path: '~/.jharness/hooks/no-lock-edits.js'}"));
        assertEquals(
                "ask|no hook for: Use clear names. — taste",
                step("{type: 'hook.proposed', rule: 'Use clear names.', hookable: false, reason: 'taste'}"));
        assertEquals(
                "|hook no-lock-edits tested: 4 of 4 cases passed",
                step("{type: 'hook.tested', name: 'no-lock-edits', passed: 4, failed: 0}"));
        assertEquals(
                "bad|hook x tested: 1 of 2 cases passed",
                step("{type: 'hook.tested', name: 'x', passed: 1, failed: 1}"));
        assertEquals(
                "|hook x saved to .jharness/hooks/x.js; it loads at the next start",
                step("{type: 'hook.saved', name: 'x', path: '.jharness/hooks/x.js'}"));
        assertEquals(
                "ask|hook not saved (user): the user said no",
                step("{type: 'hook.declined', by: 'user', reason: 'the user said no'}"));
        assertEquals(
                "bad|hook not saved (trust): untrusted",
                step("{type: 'hook.declined', by: 'trust', reason: 'untrusted'}"));
    }

    @Test
    void thePageUsesItForTheFourEvents() {
        for (String t : new String[] {"hook.proposed", "hook.tested", "hook.saved", "hook.declined"}) {
            assertTrue(app.contains("case \"" + t + "\""), t);
        }
        assertTrue(app.contains("const h = jharnessHookStep(ev);\n        step(ev, h.text, h.cls);"));
    }
}
