package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.web.EventFeed;
import dev.jharness.web.LogTail;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.TimeZone;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Spec 170 (D-206): session logs written by earlier releases, read by today's readers, must render as they did. Each
 * log under {@code session-logs/} (made with {@code scripts/differential.py fixture} by that release's binary, or by
 * hand for {@code edge}) goes through {@code jharness log FILE} ({@code --full} too for {@code edge}), and the viewer:
 * {@link LogTail} into an {@link EventFeed}, then the browser view's {@code app.js} in GraalJS on a stand-in page
 * ({@code viewer-dom.js}). Each output must equal its golden file next to the log. A reader change that changes them
 * is either a bug or deliberate: then rerun with {@code -Djharness.golden.update=true} and review the diff.
 */
class SessionLogGoldenTest {

    static final String DIR = "session-logs/";
    static final Path SOURCE = Path.of("src", "test", "resources", "dev", "jharness", "cli", "session-logs");
    static final boolean UPDATE = Boolean.getBoolean("jharness.golden.update");

    static TimeZone zone;
    static Engine engine;
    static String dom;
    static String app;
    static String page;
    static String markdown;
    static String highlight;

    @TempDir
    Path tmp;

    @BeforeAll
    static void load() throws IOException {
        // jharness log prints times in the local zone; the goldens are in UTC.
        zone = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
        dom = resource(SessionLogGoldenTest.class, "viewer-dom.js");
        app = resource(dev.jharness.web.SessionViewer.class, "app.js");
        markdown = resource(dev.jharness.web.SessionViewer.class, "markdown.js");
        highlight = resource(dev.jharness.web.SessionViewer.class, "highlight.js");
        // The watch link's page: read-only, as SessionViewer serves it.
        page = resource(dev.jharness.web.SessionViewer.class, "index.html")
                .replace("__TOKEN__", "test")
                .replace("__CONTROL__", "");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
    }

    @AfterAll
    static void close() {
        TimeZone.setDefault(zone);
        engine.close();
    }

    private static String resource(Class<?> c, String name) throws IOException {
        try (InputStream in = c.getResourceAsStream(name)) {
            assertNotNull(in, name);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private Path log(String name) throws IOException {
        Path f = tmp.resolve(name + ".jsonl");
        Files.writeString(f, resource(SessionLogGoldenTest.class, DIR + name + ".jsonl"), StandardCharsets.UTF_8);
        return f;
    }

    private String jharnessLog(Path file, String... more) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Main m = new Main();
        m.out = new PrintStream(out, true, StandardCharsets.UTF_8);
        m.err = m.out;
        List<String> args =
                new ArrayList<>(List.of("log", "--home", tmp.toString(), "--cwd", tmp.toString(), file.toString()));
        args.addAll(List.of(more));
        int code = Main.run(m, args.toArray(String[]::new));
        return out.toString(StandardCharsets.UTF_8).replace(file.toString(), "LOG") + "exit " + code + "\n";
    }

    private String viewer(Path file) throws Exception {
        EventFeed feed = new EventFeed();
        List<String> lines = new ArrayList<>();
        LogTail tail = LogTail.start(file, feed);
        try {
            feed.attach(lines::add);
        } finally {
            tail.close();
        }
        try (Context js = Context.newBuilder("js").engine(engine).build()) {
            js.eval(Source.newBuilder("js", dom, "viewer-dom.js").build());
            js.getBindings("js").getMember("jharnessTestLoad").execute(page);
            js.eval(Source.newBuilder("js", highlight, "highlight.js").build());
            js.eval(Source.newBuilder("js", markdown, "markdown.js").build());
            js.eval(Source.newBuilder("js", app, "app.js").build());
            Value feedLine = js.getBindings("js").getMember("jharnessTestFeed");
            for (String l : lines) {
                feedLine.execute(l);
            }
            return js.eval("js", "jharnessTestPage()").asString();
        }
    }

    private static void golden(String name, String actual) throws IOException {
        if (UPDATE) {
            Files.writeString(SOURCE.resolve(name), actual, StandardCharsets.UTF_8);
            return;
        }
        String expected = resource(SessionLogGoldenTest.class, DIR + name);
        assertEquals(
                expected,
                actual,
                name + " changed: if that's deliberate, rerun with -Djharness.golden.update=true and review the diff");
    }

    /** AC-06: every earlier release's log, and the hand-written edge cases, render as their goldens say. */
    @ParameterizedTest
    @ValueSource(strings = {"v0.0.1", "v0.0.2", "v0.0.3", "v0.1.0-dev", "edge"})
    void oldLogsRenderAsBefore(String name) throws Exception {
        Path f = log(name);
        golden(name + ".log.txt", jharnessLog(f));
        if (name.equals("edge")) {
            golden(name + ".full.txt", jharnessLog(f, "--full"));
        }
        golden(name + ".viewer.txt", viewer(f));
    }
}
