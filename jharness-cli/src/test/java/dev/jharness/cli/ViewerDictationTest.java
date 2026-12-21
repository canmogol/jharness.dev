package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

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
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 145: the browser view's dictation. Runs the key, insert and clock functions from {@code app.js} in GraalJS, and checks
 * the page's microphone button, strip, styles and worklet.
 */
class ViewerDictationTest {

    static Engine engine;
    static Context js;
    static String app;
    static String css;
    static String html;
    static String worklet;

    @BeforeAll
    static void load() throws IOException {
        app = resource("app.js");
        css = resource("app.css");
        html = resource("index.html");
        worklet = resource("dictation-worklet.js");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        for (String f : List.of(
                "jharnessKeyCombo",
                "jharnessKeyCheck",
                "jharnessDefaultDictationKey",
                "jharnessInsertDictated",
                "jharnessClock")) {
            Matcher m = Pattern.compile("(?s)\nfunction " + f + "\\(.*?\n}\n").matcher(app);
            assertTrue(m.find(), "app.js defines " + f + " at the top level");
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

    private static String combo(String code, String mods) {
        return eval("String(jharnessKeyCombo({code: '" + code + "', ctrlKey: " + mods.contains("c") + ", altKey: "
                + mods.contains("a") + ", shiftKey: " + mods.contains("s") + ", metaKey: " + mods.contains("m")
                + "}))");
    }

    private static String check(String combo) {
        return eval("jharnessKeyCheck('" + combo + "')");
    }

    /** AC-09: a key event becomes its combination, modifiers in a fixed order, the key from its code. */
    @Test
    void combinations() {
        assertEquals("Ctrl+Shift+Space", combo("Space", "cs"));
        assertEquals("Alt+Space", combo("Space", "a"));
        assertEquals("Ctrl+Alt+Shift+Cmd+D", combo("KeyD", "msac"));
        assertEquals("Alt+5", combo("Digit5", "a"));
        assertEquals("Ctrl+Up", combo("ArrowUp", "c"));
        assertEquals("Esc", combo("Escape", ""));
        assertEquals("Ctrl+F9", combo("F9", "c"));
        assertEquals("null", combo("ShiftLeft", "s"), "only modifiers so far");
        assertEquals("null", combo("ControlRight", "c"));
        assertEquals("null", combo("MetaLeft", "m"));
        assertEquals("null", combo("", ""));
    }

    /** AC-09: the defaults: Ctrl+Shift+Space, Alt+Space on Linux; both are allowed. */
    @Test
    void defaults() {
        assertEquals("Alt+Space", eval("jharnessDefaultDictationKey('Linux x86_64')"));
        assertEquals("Ctrl+Shift+Space", eval("jharnessDefaultDictationKey('MacIntel')"));
        assertEquals("Ctrl+Shift+Space", eval("jharnessDefaultDictationKey('Win32')"));
        assertEquals("Ctrl+Shift+Space", eval("jharnessDefaultDictationKey('Linux armv8l Android')"));
        assertEquals("", check("Ctrl+Shift+Space"));
        assertEquals("", check("Alt+Space"));
        for (String ok :
                List.of("Ctrl+Alt+D", "Alt+M", "Cmd+Shift+Space", "Ctrl+Shift+F8", "Alt+Shift+K", "Ctrl+Backquote")) {
            assertEquals("", check(ok), ok);
        }
    }

    /** AC-09: bare keys, browser-reserved combinations and the message box's editing keys are refused, with why. */
    @Test
    void refusedCombinations() {
        for (String bare : List.of("D", "Space", "Shift+D", "Shift+Space", "F8", "Enter", "")) {
            assertTrue(check(bare).contains("Ctrl, Alt or Cmd"), bare + ": " + check(bare));
        }
        for (String browser : List.of(
                "Ctrl+W",
                "Cmd+W",
                "Ctrl+T",
                "Cmd+T",
                "Ctrl+N",
                "Ctrl+Shift+N",
                "Ctrl+L",
                "Cmd+L",
                "Ctrl+R",
                "Cmd+R",
                "Cmd+Q",
                "Ctrl+Q",
                "Ctrl+Tab",
                "Ctrl+Shift+Tab",
                "Alt+Tab",
                "Ctrl+1",
                "Cmd+9",
                "Ctrl+F",
                "Cmd+P",
                "Ctrl+S",
                "Ctrl+Equal",
                "Ctrl+Minus",
                "Alt+F4",
                "Ctrl+F5",
                "Cmd+Space",
                "Ctrl+Space",
                "Ctrl+Shift+T",
                "Ctrl+Shift+I")) {
            assertFalse(check(browser).isEmpty(), browser);
        }
        for (String editing : List.of(
                "Ctrl+Enter",
                "Cmd+Enter",
                "Alt+Enter",
                "Ctrl+Up",
                "Alt+Left",
                "Cmd+Right",
                "Ctrl+Shift+Down",
                "Ctrl+A",
                "Cmd+A",
                "Ctrl+C",
                "Cmd+C",
                "Ctrl+V",
                "Cmd+V",
                "Ctrl+X",
                "Cmd+X",
                "Ctrl+Z",
                "Cmd+Z",
                "Cmd+Shift+Z",
                "Ctrl+Y",
                "Ctrl+Backspace",
                "Alt+Delete",
                "Ctrl+Home",
                "Cmd+End")) {
            assertFalse(check(editing).isEmpty(), editing);
        }
        // The same on every platform: on macOS Ctrl+letters are the text fields' Emacs keys.
        for (String emacs : List.of("Ctrl+E", "Ctrl+K", "Ctrl+B", "Ctrl+Shift+K", "Ctrl+Shift+E")) {
            assertFalse(check(emacs).isEmpty(), emacs);
        }
        assertEquals("Esc cancels dictation.", check("Ctrl+Esc"));
        assertTrue(check("Ctrl+Enter").contains("send"));
    }

    /** AC-03: the text goes in at the cursor, or over the selection, with a space where the neighbours have none. */
    @Test
    void insertsAtTheCursor() {
        assertEquals("hello world|11", insert("", 0, 0, "hello world"));
        assertEquals("fix the bug please|11", insert("fix please", 3, 4, "the bug"));
        assertEquals("fix the bug|11", insert("fix", 3, 3, " the bug "));
        assertEquals("the bug fix|7", insert("fix", 0, 0, "the bug"));
        assertEquals("a b c|3", insert("a X c", 2, 3, "b"), "over the selection");
        assertEquals("a\nb|3", insert("a\n", 2, 2, "b"));
        assertEquals("same|2", insert("same", 2, 2, "  "), "nothing to insert changes nothing");
        assertEquals("ab x|4", insert("ab", 99, 99, "x"), "a cursor past the end is the end");
    }

    private static String insert(String value, int start, int end, String text) {
        return eval("(r => r.value + '|' + r.caret)(jharnessInsertDictated(" + q(value) + ", " + start + ", " + end
                + ", " + q(text) + "))");
    }

    private static String q(String s) {
        return "'" + s.replace("\\", "\\\\").replace("\n", "\\n").replace("'", "\\'") + "'";
    }

    @Test
    void clock() {
        assertEquals("0:00", eval("jharnessClock(0)"));
        assertEquals("0:04", eval("jharnessClock(4.7)"));
        assertEquals("1:30", eval("jharnessClock(90)"));
        assertEquals("5:00", eval("jharnessClock(300)"));
        assertEquals("0:00", eval("jharnessClock(-3)"));
    }

    /** AC-01, AC-07: the microphone button sits with Send, has an accessible name, and only the control link shows it. */
    @Test
    void theButtonAndTheStrip() {
        int mic = html.indexOf("id=\"micBtn\"");
        assertTrue(
                mic > 0 && mic < html.indexOf("id=\"sendBtn\"") && mic > html.indexOf("class=\"composer-buttons\""),
                "inside the message box, before Send");
        assertTrue(html.substring(mic, html.indexOf(">", mic)).contains("aria-label=\"Dictate\""));
        assertTrue(html.substring(mic, html.indexOf(">", mic)).contains("aria-pressed=\"false\""));
        assertTrue(
                html.indexOf("id=\"micBtn\"") > html.indexOf("<footer id=\"control\" class=\"control hidden\">"),
                "in the control footer, hidden on a watch link");
        int strip = html.indexOf("id=\"dictation\"");
        assertTrue(
                strip > 0 && strip < html.indexOf("<div class=\"composer\">"),
                "the strip is just above the message box");
        assertTrue(html.substring(strip, html.indexOf(">", strip)).contains("aria-live=\"polite\""));
        assertTrue(app.contains("micBtn.ariaLabel = what + \" (\" + k + \")\""), "the name says the key");
    }

    /** AC-02: final text in the text color, the draft dimmed; the recording state in red. */
    @Test
    void stripStyles() {
        assertTrue(css.contains(".dictation .dict-final { color: var(--fg); }"));
        assertTrue(css.contains(".dictation .dict-draft { color: var(--dim);"));
        assertTrue(css.contains(
                ".control .composer-buttons button.mic.recording { color: var(--del); border-color: var(--del); }"));
        assertTrue(css.contains("padding: 10px 128px 10px 12px;"), "room for three buttons in the message box");
    }

    /** AC-08, AC-09: the worklet comes from this origin with the token; the key is remembered per browser; secure context. */
    @Test
    void recordingAndKeyWiring() {
        assertTrue(app.contains("audioWorklet.addModule(\"dictation-worklet.js?t=\" + encodeURIComponent(token))"));
        assertTrue(app.contains("store(\"jharness.dictationKey\", combo)"));
        // Safari and WebKit on macOS don't focus a clicked button: the field takes keys at the window while it
        // captures.
        assertTrue(app.contains("if (dict.capturing) { if (dict.capture) dict.capture(e); return; }"));
        assertFalse(app.contains("keycap.addEventListener(\"keydown\""));
        assertTrue(app.contains("window.isSecureContext"));
        assertTrue(app.contains("\"Content-Type\": \"application/octet-stream\""));
        assertTrue(
                app.contains("dictationKeyField(setDictation);"),
                "spec 174: in the Settings panel's Dictation section");
        assertTrue(worklet.contains("sampleRate / 16000"), "resampled to 16 kHz");
        assertTrue(worklet.contains("new Int16Array"), "16-bit");
        // Nothing sends the dictated text: stop only fills the message box.
        int stop = app.indexOf("async function stopDictation()");
        String body = app.substring(stop, app.indexOf("\n    function cancelDictation()", stop));
        assertFalse(body.contains("send(") || body.contains("post(\"send\""), body);
        assertTrue(body.contains("message.value = ins.value"));
    }

    /** AC-10: dictation's whisper-cli runs are routine; spec 176: the host gives dictation's events the level all. */
    @Test
    void whisperRunsAreDetails() {
        var empty = dev.jharness.events.Json.object();
        assertEquals("all", dev.jharness.events.EventLevel.of("dictation", "process.started", empty));
        assertEquals(
                "all",
                dev.jharness.events.EventLevel.of(
                        "dictation", "process.completed", empty.deepCopy().put("exitCode", 1)));
        assertEquals(
                "all",
                dev.jharness.events.EventLevel.of("main", "process.started", empty),
                "a foreground run's start is in its step");
        assertFalse(app.contains("jharnessDetail"), "the page doesn't classify events (spec 176)");
    }
}
