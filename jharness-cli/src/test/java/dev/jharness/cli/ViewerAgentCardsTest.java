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
 * Spec 131: the browser view's Agents panel shows one card per subagent. Runs the page's top-level card functions from
 * {@code app.js} in GraalJS, and checks in the page's files that the cards are built with textContent only and styled from
 * the theme's roles.
 */
class ViewerAgentCardsTest {

    static Engine engine;
    static Context js;
    static String app;
    static String css;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        css = resource("app.css");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        for (String name : new String[] {
            "jharnessElapsed", "jharnessAgentLive", "jharnessAgentOrder", "jharnessModelName", "jharnessAgentCard"
        }) {
            Matcher m =
                    Pattern.compile("(?s)\nfunction " + name + "\\(.*?\n}\n").matcher(app);
            assertTrue(m.find(), "app.js defines " + name + " at the top level");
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

    private static Value card(String agentJson) {
        return js.eval("js", "(a) => jharnessAgentCard(JSON.parse(a))").execute(agentJson);
    }

    private static String meta(Value card) {
        return js.eval("js", "(c) => c.meta.join('|')").execute(card).asString();
    }

    /** AC-03: how long it ran: seconds, minutes, then hours and minutes. */
    @Test
    void elapsedTimeReads() {
        assertEquals(
                "0s|0s|45s|59s|1m|2m|59m|1h|1h 5m|25h 1m",
                eval("[undefined, 999, 45000, 59999, 60000, 150000, 3599000, 3600000, "
                        + "3900000, 90060000].map(jharnessElapsed).join('|')"));
    }

    /** AC-02: running and waiting first, then the rest; newest first in each. */
    @Test
    void liveAgentsComeFirstThenNewest() {
        assertEquals(
                "sub-4 sub-2 sub-5 sub-3 sub-1",
                eval(
                        "jharnessAgentOrder(["
                                + "{name:'sub-1',status:'done'},{name:'sub-2',status:'running'},{name:'sub-3',status:'error'},"
                                + "{name:'sub-4',status:'waiting'},{name:'sub-5',status:'stopped'}]).map(a => a.name).join(' ')"));
    }

    /** AC-01: the name, a pill with an icon and a label, the custom agent (not "default"), steps and elapsed time. */
    @Test
    void aCardHasItsRows() {
        Value c = card(
                "{\"name\":\"sub-3\",\"customAgent\":\"jack\",\"status\":\"running\",\"steps\":1,\"durationMs\":125000,"
                        + "\"task\":\"Write the CSS\",\"current\":\"write css/style.css (40 bytes)\",\"reply\":\"\"}");
        assertEquals("sub-3", c.getMember("name").asString());
        assertEquals("running", c.getMember("pill").getMember("cls").asString());
        assertEquals("●", c.getMember("pill").getMember("icon").asString());
        assertEquals("jack|1 step", meta(c));
        assertEquals("2m", c.getMember("elapsed").asString());
        assertEquals("Write the CSS", c.getMember("task").asString());
        assertTrue(c.getMember("live").asBoolean());
        assertEquals("Now: write css/style.css (40 bytes)", c.getMember("now").asString());
        assertEquals("", c.getMember("reply").asString(), "no reply preview while it runs");
        Value d = card(
                "{\"name\":\"sub-1\",\"customAgent\":\"default\",\"status\":\"done\",\"steps\":3,\"durationMs\":45000,\"task\":\"t\","
                        + "\"current\":\"\",\"reply\":\"Found three notes.\"}");
        assertEquals("3 steps", meta(d), "no custom agent when it's the default");
        assertEquals("Found three notes.", d.getMember("reply").asString());
        assertEquals("", d.getMember("now").asString());
        assertFalse(d.getMember("live").asBoolean());
    }

    /**
     * Spec 140 AC-01, AC-02: the card's model: the profile, cut to 24 characters, with the whole "profile (model-id)" in
     * its tooltip, as the header names main's; a replay's shared provider names its model id; old logs' "session" nothing.
     */
    @Test
    void aCardNamesItsModel() {
        Value c = card("{\"name\":\"sub-1\",\"status\":\"done\",\"steps\":8,\"durationMs\":23000,\"model\":\"opus\","
                + "\"modelId\":\"claude-opus-4\"}");
        assertEquals("opus", c.getMember("model").getMember("label").asString());
        assertEquals(
                "opus (claude-opus-4)", c.getMember("model").getMember("title").asString());
        assertEquals("8 steps", meta(c), "the model comes first, before the steps");
        assertEquals(
                "qwen|qwen",
                eval("[jharnessModelName('qwen', 'qwen')].map(m => m.label + '|' + m.title).join()"),
                "a profile named as its model id once");
        assertEquals(
                "replay|replay", eval("[jharnessModelName('replay', '')].map(m => m.label + '|' + m.title).join()"));
        assertEquals("|", eval("[jharnessModelName('session', undefined)].map(m => m.label + '|' + m.title).join()"));
        assertEquals("m-1|m-1", eval("[jharnessModelName(undefined, 'm-1')].map(m => m.label + '|' + m.title).join()"));
        String longName = "a-very-long-profile-name-for-tests";
        assertEquals(
                "a-very-long-profile-nam…|" + longName + " (x)",
                eval("[jharnessModelName('" + longName + "', 'x')].map(m => m.label + '|' + m.title).join()"));
        assertTrue(app.contains("m.title = \"model: \" + c.model.title;"), "the tooltip has the whole name");
        assertTrue(app.contains("(m ? \" on \" + m : \"\")"), "the watch link's started line names the model");
    }

    /**
     * Spec 148 AC-09: a finished agent that is still open gets Close (not the one the user talks to, not a running one); a closed
     * one stays listed, marked closed, without Close; the button posts agent.close.
     */
    @Test
    void finishedOpenAgentsCanBeClosed() {
        Value open = card("{\"name\":\"sub-1\",\"status\":\"done\",\"steps\":2,\"open\":true,\"talkedTo\":false}");
        assertTrue(open.getMember("closable").asBoolean());
        assertEquals("2 steps", meta(open));
        Value closed = card("{\"name\":\"sub-1\",\"status\":\"done\",\"steps\":2,\"open\":false}");
        assertFalse(closed.getMember("closable").asBoolean());
        assertEquals("2 steps|closed", meta(closed));
        assertFalse(card("{\"name\":\"sub-2\",\"status\":\"running\",\"steps\":1,\"open\":true}")
                .getMember("closable")
                .asBoolean());
        assertFalse(card("{\"name\":\"sub-3\",\"status\":\"done\",\"steps\":1,\"open\":true,\"talkedTo\":true}")
                .getMember("closable")
                .asBoolean());
        assertEquals(
                "1 step",
                meta(card("{\"name\":\"sub-4\",\"status\":\"stopped\",\"steps\":1}")),
                "no open field: nothing said");
        assertTrue(app.contains("act(\"agent.close\", { name: a.name })"), "Close posts agent.close");
        assertTrue(app.contains("case \"subagent.closed\":"), "the log shows the close");
    }

    /** AC-01: every status the host sends has a pill with an icon, so color isn't the only sign. */
    @Test
    void everyStatusHasAPill() {
        String[][] want = {
            {"running", "running", "running"},
            {"waiting", "waiting", "waiting"},
            {"done", "done", "done"},
            {"stopped", "stopped", "stopped"},
            {"interrupted", "stopped", "interrupted"},
            {"error", "failed", "failed"},
            {"max_steps", "failed", "out of steps"},
            {"no_action", "failed", "code didn't run"},
            {"odd_one", "stopped", "odd one"}
        };
        for (String[] w : want) {
            Value p = card("{\"name\":\"sub-1\",\"status\":\"" + w[0] + "\",\"steps\":0}")
                    .getMember("pill");
            assertEquals(w[1], p.getMember("cls").asString(), w[0]);
            assertEquals(w[2], p.getMember("label").asString(), w[0]);
            assertFalse(p.getMember("icon").asString().isEmpty(), w[0]);
        }
        Value w = card("{\"name\":\"sub-2\",\"status\":\"waiting\",\"steps\":2,\"current\":\"write a.txt (1 bytes)\"}");
        assertEquals("Asks: write a.txt (1 bytes)", w.getMember("now").asString());
    }

    /** AC-04, AC-05: text only through textContent; a 2-line clamp with more/less; colors from the theme's roles. */
    @Test
    void cardsAreSafeAndThemed() {
        assertFalse(app.contains("innerHTML"), "no markup from text");
        assertFalse(app.contains("insertAdjacentHTML"), "no markup from text");
        assertTrue(app.contains("jharnessAgentOrder(st.agents).map(agentCard)"), "the panel renders cards in order");
        assertTrue(app.contains("setInterval(tick, 1000)"), "a running agent's clock ticks");
        assertTrue(app.contains("expanded.has(c.name) ? \"less\" : \"more\""), "more and less");
        assertTrue(
                css.contains(
                        ".card-task.clamped { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;"),
                css);
        String cards = css.substring(css.indexOf("/* Spec 131"));
        assertFalse(
                Pattern.compile("#[0-9a-fA-F]{3,8}\\b|rgb\\(").matcher(cards).find(),
                "no hard-coded colors in the cards' styles");
        for (String role : new String[] {"var(--accent)", "var(--warn)", "var(--add)", "var(--del)", "var(--dim)"}) {
            assertTrue(cards.contains(role), role);
        }
    }

    /**
     * Each ResizeObserver changes sizes only in the next frame, never in its callback (WebKit reports a loop otherwise).
     * The one exception is spec 133's pin, which only scrolls (no observed size changes) and must scroll before the paint.
     */
    @Test
    void resizeObserversDeferTheirWork() {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("new ResizeObserver\\(([^)]*\\))?")
                .matcher(app);
        int n = 0;
        while (m.find()) {
            n++;
            String at = app.substring(m.start(), Math.min(app.length(), m.start() + 120));
            if (at.startsWith("new ResizeObserver(pin)")) {
                String pin = app.substring(
                        app.indexOf("  function pin() {"), app.indexOf("\n  }\n", app.indexOf("  function pin() {")));
                assertFalse(
                        pin.matches("(?s).*(style|classList|textContent|innerHTML|appendChild|setProperty).*"),
                        "pin only scrolls: " + pin);
                continue;
            }
            assertTrue(at.contains("requestAnimationFrame"), "an observer that works in its callback: " + at);
        }
        assertTrue(n >= 2, "the header's and the Agents panel's observers");
    }
}
