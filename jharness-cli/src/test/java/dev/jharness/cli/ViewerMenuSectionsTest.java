package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 174: the browser view's menu sections all collapse the same way, closed until opened and remembered per browser;
 * the session's working or idle moves to the header, the dictation key to the Settings panel, and the gear is a cog.
 * Runs {@code jharnessSections} from {@code app.js} in GraalJS and checks the markup and wiring.
 */
class ViewerMenuSectionsTest {

    static Engine engine;
    static Context js;
    static String app;
    static String css;
    static String html;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        css = resource("app.css");
        html = resource("index.html");
        engine = Engine.newBuilder("js").option("engine.SpawnIsolate", "true").out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream()).build();
        js = Context.newBuilder("js").engine(engine).build();
        Matcher m = Pattern.compile("(?s)\nfunction jharnessSections\\(.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessSections at the top level");
        js.eval(Source.create("js", m.group()));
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

    private static String sections(String storedJs) {
        return js.eval("js", "JSON.stringify(jharnessSections(" + storedJs + "))").asString();
    }

    private static String between(String from, String to) {
        int a = html.indexOf(from);
        assertTrue(a >= 0, from);
        int b = html.indexOf(to, a);
        assertTrue(b > a, to);
        return html.substring(a, b);
    }

    /** AC-01: every menu section is a details element with a name, its title only text and a count; no other heading. */
    @Test
    void everySectionCollapses() {
        String menu = between("<aside id=\"menu\"", "</aside>");
        assertFalse(menu.contains("<section"), "no always-open section");
        assertFalse(menu.contains("<h2"), "no heading outside a title");
        assertFalse(Pattern.compile("<details[^>]* open").matcher(menu).find(), "nothing is open in the markup");
        Matcher d = Pattern.compile("<details id=\"(\\w+)\"(?: class=\"ctl hidden\")? data-section=\"(\\w+)\"><summary>([^<]*)(<span id=\"(\\w+)\" class=\"status\"></span>)?</summary>")
                .matcher(menu);
        List<String> found = new ArrayList<>();
        while (d.find()) {
            found.add(d.group(1) + "=" + d.group(2) + ":" + d.group(3).trim());
        }
        assertEquals(List.of("pView=view:View", "pSession=session:Session", "pAgents=agents:Agents", "pTodos=todos:Todos",
                "pCmds=commands:Commands", "pProcs=processes:Processes"), found);
        assertEquals(found.size(), menu.split("<details ", -1).length - 1, "every details is a named section");
        assertTrue(css.contains("#menu > details:first-child { border-top: 0; margin-top: 0; padding-top: 0; }"));
    }

    /** AC-02: the stored list keeps only known names, once each, at most 64; anything else means none open. */
    @Test
    void storedSectionsAreChecked() {
        assertEquals("[]", sections("null"));
        assertEquals("[]", sections("undefined"));
        assertEquals("[]", sections("''"));
        assertEquals("[]", sections("'not json'"));
        assertEquals("[]", sections("'{\"view\":true}'"));
        assertEquals("[]", sections("'\"view\"'"));
        assertEquals("[\"view\",\"agents\",\"plugin:changes\"]", sections("'[\"view\",\"agents\",\"view\",\"plugin:changes\"]'"));
        assertEquals("[\"session\"]", sections("'[\"session\",1,null,{},\"View\",\"menu\",\"plugin:\",\"todos \"]'"));
        assertEquals("[\"todos\",\"commands\",\"processes\"]", sections("'[\"todos\",\"commands\",\"processes\"]'"));
        assertEquals("[]", sections("'[\"plugin:a\\\\u0007b\",\"plugin:a\\\\nb\"]'"), "no control characters");
        assertEquals("[\"plugin:" + "x".repeat(73) + "\"]",
                sections("JSON.stringify(['plugin:' + 'x'.repeat(73), 'plugin:' + 'x'.repeat(74)])"), "80 characters at most");
        assertEquals("64", js.eval("js", "String(jharnessSections(JSON.stringify(Array.from({length: 100}, (_, i) => 'plugin:p' + i))).length)")
                .asString());
    }

    /** AC-02, AC-03: the page remembers the open sections, the plugins pane's too, and Reset to defaults closes them. */
    @Test
    void openStateIsRememberedAndReset() {
        assertTrue(app.contains("const openSections = new Set(jharnessSections(stored(\"jharness.sections\")));"));
        assertTrue(app.contains("store(\"jharness.sections\", JSON.stringify([...openSections]));"));
        assertTrue(app.contains("document.querySelectorAll(\"#menu > details[data-section]\").forEach(d => section(d, d.dataset.section));"));
        assertTrue(app.contains("section(sec, \"plugin:\" + name);"), "a plugin's section too");
        assertFalse(app.contains("pluginOpen"), "no plugin opens by itself");
        int reset = app.indexOf("document.getElementById(\"resetPrefs\").addEventListener(\"click\"");
        String handler = app.substring(reset, app.indexOf("});", reset));
        assertTrue(handler.contains("closeSections();"), handler);
        assertTrue(handler.contains("onReset.forEach(f => f());"), handler);
        // Nothing opens a section from script but the stored state: events show a count on the closed title.
        Matcher opens = Pattern.compile("\\.open = (?!openSections\\.has\\(name\\)|false|opened\\.has)").matcher(app);
        assertFalse(opens.find(), "a section opened from script: " + (opens.find(0) ? app.substring(opens.start(), opens.start() + 60) : ""));
        assertTrue(app.contains("nAgents.classList.toggle(\"warn\", waiting > 0);"), "a waiting subagent shows on the Agents title");
        assertTrue(css.contains("aside summary .status.warn { color: var(--warn); }"));
        assertTrue(html.contains("and the menu&rsquo;s sections close."), "the reset's note says so");
    }

    /** AC-04: working or idle is in the header, not on a menu title. */
    @Test
    void busyIsInTheHeader() {
        String header = between("<header>", "</header>");
        assertTrue(header.contains("<div id=\"meta\"><span id=\"where\"></span><span id=\"statusLine\"></span><span id=\"busy\"></span></div>"), header);
        assertEquals(1, html.split("id=\"busy\"", -1).length - 1);
        assertTrue(css.contains("#busy:not(:empty)::before { content: \" · \"; }"));
    }

    /** AC-05: the dictation key's field is in the Settings panel, shown on the control link only. */
    @Test
    void dictationKeyInSettings() {
        String dialog = between("<dialog id=\"settings\"", "</dialog>");
        assertTrue(dialog.contains("<section class=\"set-section hidden\" id=\"setDictation\" aria-labelledby=\"setDictationTitle\">"), dialog);
        assertTrue(dialog.indexOf("id=\"setDictation\"") < dialog.indexOf("id=\"setReset\""), "before Reset");
        int control = app.indexOf("if (control) {");
        int field = app.indexOf("dictationKeyField(setDictation);");
        assertTrue(control > 0 && field > control, "on the control link only");
        assertTrue(app.contains("setDictation.classList.remove(\"hidden\");"));
        assertFalse(app.contains("#menu section"));
        assertFalse(css.contains("aside .dict-key"), "its styles aren't the menu's");
        assertTrue(css.contains(".dict-key { display: flex;"));
    }

    /** AC-06: the gear is an inline cog in the text color, with the same name; nothing loaded for it. */
    @Test
    void gearIcon() {
        String header = between("<header>", "</header>");
        String gear = header.substring(header.indexOf("<button id=\"settingsBtn\""));
        gear = gear.substring(0, gear.indexOf("</button>"));
        assertTrue(gear.contains("aria-label=\"Settings\""));
        assertTrue(gear.contains("<svg viewBox=\"0 0 20 20\" width=\"20\" height=\"20\" aria-hidden=\"true\">"), gear);
        assertTrue(gear.contains("fill=\"currentColor\" fill-rule=\"evenodd\""), "follows every theme, with a hole");
        assertEquals(8 * 4, gear.split(" L", -1).length, "eight teeth of four corners each");
        assertFalse(gear.contains("href") || gear.contains("url(") || gear.contains("<image") || gear.contains("<use"), "nothing loaded");
    }
}
