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

/** Spec 166, AC-04: the step line for a server's diagnostics, the same in the terminal and in the browser view. */
class LspLinesTest {

    static final List<String> EVENTS = List.of(
            "{\"server\":\"go\",\"outcome\":\"settled\",\"files\":1,\"errors\":1,\"warnings\":0,\"waitedMs\":420}",
            "{\"server\":\"go\",\"outcome\":\"partial\",\"files\":2,\"errors\":0,\"warnings\":0,\"waitedMs\":5000}",
            "{\"server\":\"java\",\"outcome\":\"starting\",\"files\":1,\"errors\":0,\"warnings\":0,\"waitedMs\":5000}",
            "{\"server\":\"java\",\"outcome\":\"stopped\",\"files\":1,\"errors\":0,\"warnings\":0,\"waitedMs\":10}",
            "{\"server\":\"python\",\"outcome\":\"settled\",\"files\":3,\"errors\":2,\"warnings\":1,\"waitedMs\":1000,\"late\":true}");

    static final List<String> LINES = List.of(
            "lsp go: 1 error, 0 warnings in 1 file (0.4 s)",
            "lsp go: no errors or warnings in 2 files (5.0 s)",
            "lsp java: still starting; diagnostics come with a later step",
            "lsp java: stopped while checking",
            "lsp python: 2 errors, 1 warning in 3 files (earlier edits) (1.0 s)");

    @Test
    void theTerminalsLine() {
        for (int i = 0; i < EVENTS.size(); i++) {
            assertEquals(LINES.get(i), EventPrinter.lspLine(Json.parse(EVENTS.get(i))));
        }
    }

    @Test
    void theBrowsersLineIsTheSame() throws IOException {
        String app;
        try (InputStream in = dev.jharness.web.SessionViewer.class.getResourceAsStream("app.js")) {
            app = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        Matcher m = Pattern.compile("(?s)\nfunction jharnessLspLine\\(ev\\) \\{.*?\n}\n")
                .matcher(app);
        assertTrue(m.find(), "app.js defines jharnessLspLine at the top level");
        try (Engine engine = Engine.newBuilder("js")
                        .option("engine.SpawnIsolate", "true")
                        .out(OutputStream.nullOutputStream())
                        .err(OutputStream.nullOutputStream())
                        .build();
                Context js = Context.newBuilder("js").engine(engine).build()) {
            js.eval(Source.create("js", m.group()));
            Value line = js.eval("js", "(e) => jharnessLspLine(JSON.parse(e))");
            for (int i = 0; i < EVENTS.size(); i++) {
                assertEquals(LINES.get(i), line.execute(EVENTS.get(i)).asString());
            }
        }
        assertTrue(app.contains("case \"lsp.diagnostics\":")
                && app.contains("case \"lsp.stopped\":")
                && app.contains("case \"lsp.started\":"));
    }
}
