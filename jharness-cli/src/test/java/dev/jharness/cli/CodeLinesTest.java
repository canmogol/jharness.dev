package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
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
import org.junit.jupiter.api.Test;

/** Spec 180, AC-08: the step lines for api.code's events, the same in the terminal and in the browser view. */
class CodeLinesTest {

    static final List<String[]> EVENTS = List.of(
            new String[] {
                "code.applied",
                "{\"op\":\"rename\",\"server\":\"go\",\"title\":\"rename foo to bar\",\"files\":2,\"edits\":3}"
            },
            new String[] {
                "code.applied", "{\"op\":\"apply\",\"server\":\"ts\",\"title\":\"Add import\",\"files\":1,\"edits\":1}"
            },
            new String[] {
                "code.applied",
                "{\"op\":\"rename\",\"server\":\"ts\",\"title\":\"rename a to b\",\"files\":1,\"edits\":1,\"unchanged\":2}"
            },
            new String[] {
                "code.command",
                "{\"server\":\"ts\",\"command\":\"_ts.organize\",\"title\":\"x\",\"applyEdits\":1,\"outcome\":\"ok\",\"durationMs\":400}"
            },
            new String[] {
                "code.command",
                "{\"server\":\"ts\",\"command\":\"c\",\"title\":\"x\",\"applyEdits\":0,\"outcome\":\"failed\",\"error\":\"slow\",\"durationMs\":30000}"
            },
            new String[] {
                "code.refused",
                "{\"op\":\"rename\",\"server\":\"go\",\"via\":\"edit\",\"reason\":\"outside the workspace\"}"
            },
            new String[] {
                "code.refused", "{\"op\":\"applyEdit\",\"server\":\"go\",\"via\":\"applyEdit\",\"reason\":\"no\"}"
            });

    static final List<String> LINES = List.of(
            "code rename (go): 2 files, 3 edits \u2014 rename foo to bar",
            "code apply (ts): 1 file, 1 edit \u2014 Add import",
            "code rename (ts): 1 file, 1 edit \u2014 rename a to b; the old name is still in 2 other files",
            "code command _ts.organize (ts): ok, 1 edit (0.4 s)",
            "code command c (ts): failed: slow (30.0 s)",
            "code refused go's edit: outside the workspace",
            "code refused go's applyEdit: no");

    @Test
    void theTerminalsLine() {
        for (int i = 0; i < EVENTS.size(); i++) {
            assertEquals(LINES.get(i), EventPrinter.codeLine(EVENTS.get(i)[0], Json.parse(EVENTS.get(i)[1])));
        }
    }

    @Test
    void theBrowsersLineIsTheSame() throws IOException {
        String app;
        try (InputStream in = dev.jharness.web.SessionViewer.class.getResourceAsStream("app.js")) {
            app = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        Matcher m = Pattern.compile("(?s)\nfunction jharnessCodeLine\\(type, ev\\) \\{.*?\n}\n")
                .matcher(app);
        assertTrue(m.find(), "app.js defines jharnessCodeLine at the top level");
        try (Engine engine = Engine.newBuilder("js")
                        .option("engine.SpawnIsolate", "true")
                        .out(OutputStream.nullOutputStream())
                        .err(OutputStream.nullOutputStream())
                        .build();
                Context js = Context.newBuilder("js").engine(engine).build()) {
            js.eval(Source.create("js", m.group()));
            Value line = js.eval("js", "(t, e) => jharnessCodeLine(t, JSON.parse(e))");
            for (int i = 0; i < EVENTS.size(); i++) {
                assertEquals(
                        LINES.get(i),
                        line.execute(EVENTS.get(i)[0], EVENTS.get(i)[1]).asString());
            }
        }
        assertTrue(app.contains("case \"code.applied\":")
                && app.contains("case \"code.refused\":")
                && app.contains("case \"code.command\":"));
    }
}
