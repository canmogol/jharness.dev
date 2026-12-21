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
 * Spec 142: the browser view's Font, Size and Line spacing. Runs {@code jharnessTextStyle} from {@code app.js} in GraalJS
 * and checks the Settings panel's options (spec 146 moved them there from the menu) and the stylesheet's use of the
 * custom properties it sets.
 */
class ViewerTextStyleTest {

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
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        Matcher m =
                Pattern.compile("(?s)\nfunction jharnessTextStyle\\(.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessTextStyle at the top level");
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

    private static String eval(String code) {
        return js.eval("js", code).asString();
    }

    private static String vars(String args) {
        return eval("(v => [v['--font'], v['--size'], v['--lh'], v['--lh-code']].join('|'))(jharnessTextStyle(" + args
                + ").vars)");
    }

    private static List<String> options(String id) {
        int at = html.indexOf("<select id=\"" + id + "\" aria-describedby=\"" + id + "Note\">");
        assertTrue(at > 0, id);
        String select = html.substring(at, html.indexOf("</select>", at));
        Matcher m = Pattern.compile("<option value=\"([a-z]+)\"").matcher(select);
        List<String> values = new ArrayList<>();
        while (m.find()) {
            values.add(m.group(1));
        }
        return values;
    }

    /** AC-01, AC-04: the defaults are the page's look before the choice: today's font stack, 15px, 1.5 and 1.45 for code. */
    @Test
    void defaultsAreTodaysLook() {
        String today = "system-ui, -apple-system, \"Segoe UI\", sans-serif|15px|1.5|1.45";
        assertEquals(today, vars("'system', 'medium', 'normal'"));
        assertEquals(today, vars(""));
        assertEquals(
                "system medium normal", eval("(d => d.font + ' ' + d.size + ' ' + d.spacing)(jharnessTextStyle())"));
        assertTrue(css.contains("html { font-size: var(--size, 15px); }"), "the root size, 15px by default");
        assertTrue(
                css.contains("font-family: var(--font, system-ui, -apple-system, \"Segoe UI\", sans-serif);"),
                "body's font");
        assertTrue(css.contains("line-height: var(--lh, 1.5);"), "body's line spacing");
        assertTrue(css.contains("line-height: var(--lh-code, 1.45);"), "code's line spacing");
    }

    /** AC-01, AC-02, AC-03: each option maps to its values; sizes grow, spacing grows, code's spacing stays tighter. */
    @Test
    void optionsMapToValues() {
        assertEquals("Georgia, \"Times New Roman\", serif|21px|1.75|1.6", vars("'georgia', 'largest', 'relaxed'"));
        assertEquals(
                "\"Helvetica Neue\", Helvetica, Arial, sans-serif|13px|1.3|1.3",
                vars("'helvetica', 'small', 'compact'"));
        assertTrue(vars("'mono'").endsWith("monospace|15px|1.5|1.45"));
        assertTrue(vars("'verdana'").startsWith("Verdana, "));
        int last = 0;
        for (String size : List.of("small", "medium", "large", "larger", "largest")) {
            int px = Integer.parseInt(
                    eval("jharnessTextStyle('', '" + size + "').vars['--size']").replace("px", ""));
            assertTrue(px > last, size);
            last = px;
        }
        for (String s : List.of("compact", "normal", "relaxed")) {
            double prose = Double.parseDouble(eval("jharnessTextStyle('', '', '" + s + "').vars['--lh']"));
            double code = Double.parseDouble(eval("jharnessTextStyle('', '', '" + s + "').vars['--lh-code']"));
            assertTrue(code <= prose && code >= 1.3, s);
        }
    }

    /** AC-04: a stored value that isn't an option, or isn't a string, gets the default; no inherited names. */
    @Test
    void invalidValuesFallBack() {
        String today = vars("");
        for (String bad :
                List.of("'comic'", "null", "42", "'constructor'", "'__proto__'", "'toString'", "'Large'", "'<b>'")) {
            assertEquals(today, vars(bad + ", " + bad + ", " + bad), bad);
        }
        assertEquals("medium", eval("jharnessTextStyle('mono', 'hasOwnProperty').size"));
    }

    /** AC-01..AC-03: the Settings panel (spec 146) offers exactly the function's options, the defaults selected. */
    @Test
    void menuOffersTheOptions() {
        assertEquals(List.of("system", "helvetica", "georgia", "verdana", "mono"), options("font"));
        assertEquals(List.of("small", "medium", "large", "larger", "largest"), options("size"));
        assertEquals(List.of("compact", "normal", "relaxed"), options("spacing"));
        for (String id : List.of("font", "size", "spacing")) {
            for (String v : options(id)) {
                String probe = "jharnessTextStyle("
                        + switch (id) {
                            case "font" -> "'" + v + "'";
                            case "size" -> "'', '" + v + "'";
                            default -> "'', '', '" + v + "'";
                        }
                        + ")." + id;
                assertEquals(v, eval(probe), id + " " + v);
            }
        }
        assertTrue(html.contains("<option value=\"medium\" selected>Medium</option>"));
        assertTrue(html.contains("<option value=\"normal\" selected>Normal</option>"));
    }

    /** AC-02, AC-03: every font size is in rem (so it follows --size); code stays monospace in every font. */
    @Test
    void stylesFollowTheRoot() {
        assertFalse(Pattern.compile("font-size: [0-9.]+px").matcher(css).find(), "no fixed font sizes");
        assertFalse(Pattern.compile("font: [0-9.]+px").matcher(css).find(), "no fixed font shorthand");
        assertTrue(css.contains("pre { background: var(--card);"), css);
        String pre = css.substring(css.indexOf("pre { background: var(--card);"));
        pre = pre.substring(0, pre.indexOf('}'));
        assertTrue(
                pre.contains(
                        "font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: calc(12.5rem / 15);"),
                pre);
        assertTrue(
                css.contains(
                        ".md code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: calc(13rem / 15);"));
    }

    /** AC-04, AC-05: remembered per browser, set as properties on the root; no markup, attributes or style text. */
    @Test
    void storedAndSetSafely() {
        assertTrue(
                app.contains(
                        "jharnessTextStyle(stored(\"jharness.font\"), stored(\"jharness.size\"), stored(\"jharness.spacing\"), stored(\"jharness.width\"))"));
        assertTrue(app.contains("store(\"jharness.\" + k, applyText()[k])"), "stores the validated name");
        assertTrue(app.contains("document.documentElement.style.setProperty(k, v)"));
        assertFalse(app.contains("innerHTML"));
        assertFalse(app.contains("setAttribute"));
        assertFalse(app.contains(".style.cssText"));
    }

    /** Spec 174: the text width: Narrow, Normal (as before), Wide, Full; anything else gives Normal. */
    @Test
    void textWidth() {
        assertEquals("normal|980px", eval("(t => t.width + '|' + t.vars['--text-width'])(jharnessTextStyle())"));
        for (String[] w :
                new String[][] {{"narrow", "760px"}, {"normal", "980px"}, {"wide", "1280px"}, {"full", "none"}}) {
            assertEquals(
                    w[0] + "|" + w[1],
                    eval("(t => t.width + '|' + t.vars['--text-width'])(jharnessTextStyle('', '', '', '" + w[0]
                            + "'))"));
        }
        for (String bad : List.of("'huge'", "'Full'", "'toString'", "'__proto__'", "1", "null", "{}")) {
            assertEquals(
                    "normal|980px",
                    eval("(t => t.width + '|' + t.vars['--text-width'])(jharnessTextStyle('', '', '', " + bad + "))"),
                    bad);
        }
        assertTrue(
                css.contains("main, .control { width: 100%; max-width: var(--text-width, 980px);"),
                "the conversation and the message box share it");
    }
}
