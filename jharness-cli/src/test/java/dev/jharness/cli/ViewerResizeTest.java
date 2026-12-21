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
 * Spec 130: the browser view's menu is resized by dragging its edge. Runs the page's {@code jharnessPaneWidth} from
 * {@code app.js} in GraalJS, and checks the edge's wiring, storage and styles in the page's files.
 */
class ViewerResizeTest {

    static Engine engine;
    static Context js;
    static Value width;
    static String app;
    static String css;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        css = resource("app.css");
        Matcher m = Pattern.compile("(?s)\nfunction jharnessPaneWidth\\(wanted, fallback, min, max\\) \\{.*?\n}\n")
                .matcher(app);
        assertTrue(m.find(), "app.js defines jharnessPaneWidth at the top level");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        js.eval(Source.create("js", m.group()));
        width = js.eval("js", "(w, f, min, max) => jharnessPaneWidth(w === 'null' ? null : w, f, min, max)");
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

    private static int width(Object wanted, int fallback, int min, int max) {
        return width.execute(wanted, fallback, min, max).asInt();
    }

    /** AC-02: the width stays between the minimum and the maximum. */
    @Test
    void widthIsClamped() {
        assertEquals(300, width(300, 280, 160, 600));
        assertEquals(160, width(40, 280, 160, 600), "below the minimum");
        assertEquals(600, width(900, 280, 160, 600), "above half the window");
        assertEquals(160, width(300, 280, 160, 120), "a window too narrow for both gets the minimum");
        assertEquals(251, width(250.6, 280, 160, 600), "whole pixels");
    }

    /** AC-03: a stored width is text; none, or garbage, gives the default. */
    @Test
    void storedWidthOrDefault() {
        assertEquals(320, width("320", 280, 160, 600));
        assertEquals(600, width("5000", 280, 160, 600), "a stored width from a wider window is clamped");
        assertEquals(280, width("null", 280, 160, 600), "nothing stored");
        assertEquals(280, width("", 280, 160, 600));
        assertEquals(280, width("wide", 280, 160, 600));
        assertEquals(280, width("Infinity", 280, 160, 600));
    }

    /** AC-01, AC-03, AC-04, AC-05: the menu's edge, its storage key, the keyboard and the reset. */
    @Test
    void theMenuEdgeIsWired() {
        assertTrue(
                app.contains(
                        "resizable(document.getElementById(\"menu\"), \"right\", \"jharness.menuWidth\", { width: 280, min: 160, label: \"Menu width\" });"),
                "the menu uses the helper");
        assertTrue(app.contains("handle.role = \"separator\";"));
        assertTrue(app.contains("handle.ariaOrientation = \"vertical\";"));
        assertTrue(app.contains("handle.ariaValueNow = String(shown);"));
        assertTrue(app.contains("handle.tabIndex = 0;"), "focusable");
        assertTrue(app.contains("handle.setPointerCapture(e.pointerId);"), "pointer capture while dragging");
        assertTrue(app.contains("Math.floor(window.innerWidth * 0.5)"), "at most half the window");
        assertTrue(app.contains("window.addEventListener(\"resize\", apply);"), "re-clamped when the window changes");
        assertTrue(app.contains("let wanted = stored(key);"), "remembered per browser");
        assertTrue(app.contains("window.localStorage.removeItem(key);"), "a double-click forgets it");
        for (String key : new String[] {"\"ArrowRight\"", "\"ArrowLeft\"", "\"Home\"", "\"End\""}) {
            assertTrue(app.contains("e.key === " + key), key);
        }
    }

    /** AC-05, AC-06: set through the CSSOM, never a style attribute; hidden where the menu is closed or overlays the page. */
    @Test
    void stylesKeepTheCspAndTheNarrowLayout() {
        assertTrue(app.contains("pane.style.setProperty(\"--pane-width\", shown + \"px\");"));
        assertFalse(app.contains("setAttribute"), "no attribute set by name, a style attribute included");
        assertFalse(app.contains(".style.cssText"), "no style text");
        assertTrue(css.contains("flex: 0 0 var(--pane-width, 280px); width: var(--pane-width, 280px);"));
        assertTrue(css.contains("body.menu-closed #menu + .resizer { display: none; }"));
        assertTrue(
                css.contains("body.resizing { cursor: col-resize; user-select: none;"),
                "no text selection while dragging");
        int narrow = css.indexOf("@media (max-width: 860px)");
        assertTrue(narrow > 0);
        String block = css.substring(narrow, css.indexOf("\n}", narrow));
        assertTrue(block.contains(".resizer { display: none; }"), "the overlaid menu has no edge");
        assertTrue(block.contains("width: 280px;"), "the overlaid menu keeps its width");
    }
}
