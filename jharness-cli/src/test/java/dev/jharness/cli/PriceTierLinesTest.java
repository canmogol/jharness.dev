package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.agent.AgentLoop;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;

/** Spec 204 (D-233): what the terminal, the browser view and the status script see of a price tier (AC-07, AC-08). */
class PriceTierLinesTest {

    static final String LINE = "▸ this request passed the 100,000-token price tier; it costs the tier's price";

    private static Event event(String type, ObjectNode body) {
        return new Event("e", Instant.now(), "s", "main", 1, "host", type, body);
    }

    private static Event completed(int tier) {
        ObjectNode b = Json.object()
                .put("provider", "anthropic")
                .put("model", "m")
                .put("stopReason", "end_turn")
                .put("inputTokens", 120_000)
                .put("outputTokens", 10)
                .put("costUsd", 0.06)
                .put("priceTier", tier)
                .put("text", "hi");
        if (tier > 0) {
            b.put("priceTierAbove", 100_000);
        }
        return event("model.completed", b);
    }

    @Test
    void contextSaysWhereAndWhy() {
        var tier = new AgentLoop.ContextUsage(50_000, 1_000_000, 0, 0.8, true, false, 0, 100_000, true);
        assertEquals("compacts at about 95,000 (below the 100,000-token price tier)", CommandRouter.compactsAt(tier));
        var window = new AgentLoop.ContextUsage(50_000, 1_000_000, 12_500, 0.8, true, false, 0, 0, true);
        assertEquals("compacts at about 790,000 (80% of the window)", CommandRouter.compactsAt(window));
        var optedOut = new AgentLoop.ContextUsage(50_000, 1_000_000, 12_500, 0.7, true, false, 0, 100_000, false);
        assertEquals("compacts at about 691,250 (70% of the window)", CommandRouter.compactsAt(optedOut));
    }

    @Test
    void theTerminalSaysItOnceASession() throws Exception {
        ByteArrayOutputStream screen = new ByteArrayOutputStream();
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "dumb",
                new ByteArrayInputStream(new byte[0]),
                screen,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                new org.jline.terminal.Attributes(),
                org.jline.terminal.Size.of(200, 50));
        Tui tui = new Tui(t, null, java.util.Map.of());
        tui.onEvent(completed(0));
        assertFalse(screen.toString(StandardCharsets.UTF_8).contains("price tier"), "under the tier");
        tui.onEvent(completed(1));
        tui.onEvent(completed(1));
        String sc = screen.toString(StandardCharsets.UTF_8);
        assertEquals(2, sc.split(Pattern.quote(LINE), -1).length, "once: " + sc);
        assertNull(EventPrinter.tierNotice(completed(0)));
        assertNull(EventPrinter.tierNotice(event("model.request", Json.object().put("priceTier", 1))));
    }

    @Test
    void theBrowsersLineIsTheSame() throws IOException {
        String app;
        try (InputStream in = dev.jharness.web.SessionViewer.class.getResourceAsStream("app.js")) {
            app = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
        Matcher m = Pattern.compile("(?s)\nfunction jharnessTierNotice\\(ev\\) \\{.*?\n}\n")
                .matcher(app);
        assertTrue(m.find(), "app.js defines jharnessTierNotice at the top level");
        Matcher once = Pattern.compile("(?s)\nfunction jharnessTierOnce\\(state, ev\\) \\{.*?\n}\n")
                .matcher(app);
        assertTrue(once.find(), "app.js defines jharnessTierOnce at the top level");
        try (Engine engine = Engine.newBuilder("js")
                        .option("engine.SpawnIsolate", "true")
                        .out(OutputStream.nullOutputStream())
                        .err(OutputStream.nullOutputStream())
                        .build();
                Context js = Context.newBuilder("js").engine(engine).build()) {
            js.eval(Source.create("js", m.group() + once.group()));
            Value line = js.eval("js", "(e) => jharnessTierNotice(JSON.parse(e))");
            for (int tier : List.of(0, 1)) {
                Value v = line.execute(json(tier));
                if (tier == 0) {
                    assertTrue(v.isNull());
                } else {
                    assertEquals(LINE.substring(2), v.asString(), "the browser's step() adds the ▸");
                }
            }
            // #329 review F3: once a session, as the terminal does; a request under the tier doesn't use it up.
            Value seen = js.eval(
                    "js",
                    "(() => { const st = { noticed: false }; return (e) => jharnessTierOnce(st, JSON.parse(e)); })()");
            assertTrue(seen.execute(json(0)).isNull());
            assertEquals(LINE.substring(2), seen.execute(json(1)).asString());
            assertTrue(seen.execute(json(1)).isNull(), "the second time");
            assertTrue(seen.execute(json(2)).isNull(), "a later tier too");
        }
        assertTrue(app.contains("jharnessTierOnce(tierState, ev)"), "the view uses it");
    }

    private static String json(int tier) {
        return Json.write(completed(tier).body().deepCopy().put("type", "model.completed"));
    }

    @Test
    void theStatusScriptGetsTheTier() {
        StatusState s = new StatusState();
        assertTrue(s.snapshot(List.of()).get("context").get("priceTier").isNull());
        s.apply(event(
                "session.model_changed",
                Json.object()
                        .put("profile", "haiku")
                        .put("contextWindow", 1_000_000)
                        .put("compactAtTokens", 95_000)
                        .put("priceTier", 100_000)));
        var c = s.snapshot(List.of()).get("context");
        assertEquals(100_000, c.get("priceTier").asLong());
        assertEquals(95_000, c.get("compactAt").asInt());
        s.apply(event(
                "session.model_changed",
                Json.object()
                        .put("profile", "opus")
                        .put("contextWindow", 1_000_000)
                        .put("compactAtTokens", 790_000)
                        .putNull("priceTier")));
        assertTrue(s.snapshot(List.of()).get("context").get("priceTier").isNull());
    }
}
