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
 * Spec 169: a viewer that fell behind is cut and reconnects, and the server sends the backlog again; the page skips the
 * events it has shown ({@code jharnessFresh} from {@code app.js}, run in GraalJS) and says it caught up.
 */
class ViewerReconnectTest {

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
        Matcher m = Pattern.compile("(?s)\nfunction jharnessFresh\\(.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessFresh at the top level");
        js.eval(Source.create("js", m.group()));
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    @Test
    void aResentBacklogShowsEachEventOnce() {
        String shown = js.eval("js", """
                const seen = new Set(), out = [];
                const first = [{id: "a", type: "turn.started"}, {id: "b", type: "model.delta"}];
                const again = [{id: "a", type: "turn.started"}, {id: "b", type: "model.delta"}, {id: "c", type: "turn.completed"}];
                for (const ev of first.concat(again)) if (jharnessFresh(seen, ev)) out.push(ev.id);
                out.join(",")
                """).asString();
        assertEquals("a,b,c", shown);
        assertTrue(
                js.eval("js", "jharnessFresh(new Set(), {type: 'old'}) && jharnessFresh(new Set(), null)")
                        .asBoolean(),
                "an event without an id always shows");
    }

    @Test
    void thePageSkipsShownEventsAndSaysItCaughtUp() {
        assertTrue(
                app.contains("if (!jharnessFresh(shownIds, ev)) return;"),
                "every streamed event goes through jharnessFresh");
        assertTrue(app.contains("live (reconnected; caught up from the backlog)"));
    }
}
