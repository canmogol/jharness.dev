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
 * Spec 133: the browser view follows the conversation while the reader is at the bottom. Runs the page's
 * {@code jharnessFollowing} from {@code app.js} in GraalJS, and checks the follow wiring, the jump button and its styles in
 * the page's files. {@code scripts/viewer-check.mjs} checks the behaviour in real browsers.
 */
class ViewerFollowTest {

    static Engine engine;
    static Context js;
    static Value following;
    static String app;
    static String css;
    static String html;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        css = resource("app.css");
        html = resource("index.html");
        Matcher m = Pattern.compile("(?s)\nfunction jharnessFollowing\\(following, y, lastY, gap\\) \\{.*?\n}\n")
                .matcher(app);
        assertTrue(m.find(), "app.js defines jharnessFollowing at the top level");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        js.eval(Source.create("js", m.group()));
        following = js.eval("js", "jharnessFollowing");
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

    private static boolean follows(boolean before, double y, double lastY, double gap) {
        return following.execute(before, y, lastY, gap).asBoolean();
    }

    /** AC-01, AC-03: content that grows under a following view, and the page's own scrolls down, never stop it. */
    @Test
    void growthAndOwnScrollsKeepFollowing() {
        assertTrue(follows(true, 1000, 1000, 600), "a long Markdown render: the page grew, nothing moved");
        assertTrue(follows(true, 1600, 1000, 0), "the page's own scroll to the bottom");
        assertTrue(follows(true, 1600, 1000, 300), "its own scroll, while the page grew again before the event");
        assertTrue(follows(true, 1599.6, 1600, 0.4), "sub-pixel positions at the bottom");
        assertTrue(
                follows(true, 1200, 1600, 0),
                "the page got shorter (a filter) and the browser clamped it: still at the bottom");
    }

    /** AC-02: the reader moving up stops following, however far. */
    @Test
    void movingUpStops() {
        assertFalse(follows(true, 1500, 1600, 100));
        assertFalse(follows(true, 1580, 1600, 20), "even a short move that stays near the bottom");
        assertFalse(follows(false, 1200, 1300, 600), "stays stopped while the reader reads");
        assertFalse(follows(false, 1300, 1200, 500), "a move down that doesn't reach the bottom doesn't resume it");
        assertFalse(follows(false, 1300, 1300, 500), "the page growing under the reader doesn't resume it");
    }

    /** AC-04: back at (or near) the bottom, following resumes. */
    @Test
    void theBottomResumes() {
        assertTrue(follows(false, 2000, 1400, 0), "scrolled to the bottom");
        assertTrue(follows(false, 1990, 1400, 30), "scrolled down to near the bottom while the page grew");
        assertTrue(follows(false, 2000, 2000, 2), "at the bottom");
    }

    /** AC-01, AC-05: one ResizeObserver and one instant scroll a frame; nothing else scrolls the page. */
    @Test
    void oneMechanismPinsTheView() {
        assertTrue(
                app.contains("new ResizeObserver(pin).observe(document.querySelector(\".content\"));"),
                "every height change");
        assertTrue(app.contains("window.addEventListener(\"resize\", pin);"), "a window resize");
        assertTrue(
                app.contains("window.scrollTo({ top: pageEl.scrollHeight, behavior: \"auto\" });"),
                "instant, not smooth");
        assertEquals(1, count(app, "scrollTo("), "one place scrolls the page");
        assertTrue(app.contains("if (frame !== null && frame === scrolledAt) {"), "at most one scroll a frame");
        assertTrue(
                app.contains("if (!retry) { retry = true; requestAnimationFrame(() => { retry = false; pin(); }); }"),
                "a second change in the same frame is caught up in the next");
        assertTrue(app.contains("if (!following || gap() <= 0) return;"));
        assertFalse(app.contains("atBottom"), "the old check is gone");
        assertTrue(
                app.contains("if (!node.classList.contains(\"hidden\")) arrived();"),
                "a new line that shows counts as new content");
        assertTrue(
                app.contains("JHarnessMarkdown.render(body, body.raw);\n    });\n    arrived();"),
                "a streamed chunk counts too");
    }

    /** AC-02, AC-04: the reader's wheel, touch and keys; typing in the message box doesn't count. */
    @Test
    void theReadersIntentCounts() {
        assertTrue(app.contains(
                "window.addEventListener(\"wheel\", e => { if (e.deltaY < 0) unfollow(); }, { passive: true });"));
        assertTrue(app.contains("window.addEventListener(\"touchmove\""));
        assertTrue(app.contains("e.key === \"PageUp\" || e.key === \"ArrowUp\" || e.key === \"Home\""));
        assertTrue(app.contains("else if (e.key === \"End\") follow();"));
        assertTrue(
                app.contains("/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)"),
                "keys in the message box or a list are the field's");
        assertTrue(app.contains("if (e.defaultPrevented"), "keys the menu's edge took are its own");
        assertTrue(
                app.contains(
                        "function unfollow() {\n    if (pageEl.scrollHeight <= window.innerHeight) return;\n    following = false;\n    heldAt = window.scrollY;"),
                "a page too short to scroll keeps following");
        assertTrue(
                app.contains(
                        "if (heldAt !== null && Math.abs(window.scrollY - heldAt) < 1) { lastY = window.scrollY; return; }"),
                "a late scroll event from a pin, still at the bottom, doesn't undo the reader's wheel or key");
    }

    /** AC-04, AC-06, AC-07: the jump button: a real button, hidden until needed, styled from the theme, CSP kept. */
    @Test
    void theJumpButton() {
        assertTrue(html.contains("<div id=\"jump\" class=\"jump hidden\">"), "hidden at first");
        assertTrue(
                html.contains("<button id=\"jumpBtn\" type=\"button\""),
                "a button: Tab reaches it, Enter and Space press it");
        assertTrue(html.contains("Jump to latest"));
        assertTrue(app.contains("document.getElementById(\"jumpBtn\").addEventListener(\"click\", follow);"));
        assertTrue(app.contains("function follow() { following = true; heldAt = null; showJump(false); pin(); }"));
        assertTrue(app.contains("if (!following) showJump(true);"), "shown only when content arrives out of view");
        assertTrue(
                app.contains("document.documentElement.style.setProperty(\"--footer\", footer.offsetHeight + \"px\")"));
        assertTrue(css.contains(".jump.hidden { display: none; }"));
        assertTrue(
                css.contains(".jump { position: sticky; bottom: var(--footer, 0px);"),
                "above the message box, in the conversation's column");
        String rules = css.substring(css.indexOf("/* Spec 133"));
        assertFalse(
                Pattern.compile("#[0-9a-fA-F]{3,6}\\b").matcher(rules).find(), "colors come from the theme's roles");
        assertTrue(rules.contains("var(--card)") && rules.contains("var(--fg)") && rules.contains("var(--accent)"));
        assertFalse(app.contains("setAttribute"), "no attribute set by name");
        assertFalse(html.contains("style="), "no inline style");
    }

    private static int count(String s, String part) {
        int n = 0;
        for (int i = s.indexOf(part); i >= 0; i = s.indexOf(part, i + 1)) {
            n++;
        }
        return n;
    }
}
