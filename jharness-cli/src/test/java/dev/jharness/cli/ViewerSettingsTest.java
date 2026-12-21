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
 * Spec 146: the browser view's Settings panel. Runs {@code jharnessResetKeys} and {@code jharnessTextStyle} from
 * {@code app.js} in GraalJS and checks the page's split: what stays in the menu, what moved to the panel, the dialog's
 * markup and wiring, and its styles.
 */
class ViewerSettingsTest {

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
        for (String fn : List.of("jharnessResetKeys", "jharnessTextStyle")) {
            Matcher m = Pattern.compile("(?s)\nfunction " + fn + "\\(.*?\n}\n").matcher(app);
            assertTrue(m.find(), "app.js defines " + fn + " at the top level");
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

    private static String between(String from, String to) {
        int a = html.indexOf(from);
        assertTrue(a >= 0, from);
        int b = html.indexOf(to, a);
        assertTrue(b > a, to);
        return html.substring(a, b);
    }

    /** AC-01: the menu keeps what is used while working; theme, font, size and spacing are only in the panel. */
    @Test
    void menuKeepsTheWorkingControls() {
        String menu = between("<aside id=\"menu\"", "</aside>");
        for (String id : List.of(
                "agent",
                "events",
                "thinking",
                "mode",
                "model",
                "diffBtn",
                "undoBtn",
                "compactBtn",
                "clearBtn",
                "pAgents",
                "pTodos",
                "pCmds",
                "pProcs")) {
            assertTrue(menu.contains("id=\"" + id + "\""), "the menu keeps " + id);
        }
        String dialog = between("<dialog id=\"settings\"", "</dialog>");
        for (String id : List.of("theme", "font", "size", "spacing")) {
            assertFalse(menu.contains("id=\"" + id + "\""), id + " left the menu");
            assertTrue(
                    dialog.contains("<select id=\"" + id + "\" aria-describedby=\"" + id + "Note\">"),
                    id + " is in the panel");
            assertEquals(1, html.split("id=\"" + id + "\"", -1).length - 1, id + " once");
        }
        assertTrue(
                between("<header>", "</header>").contains("id=\"pluginsBtn\""),
                "the plugins pane toggle stays in the header");
    }

    /** AC-02: a gear button in the header, named Settings, opens the dialog; the dialog is labelled by its heading. */
    @Test
    void gearAndDialogMarkup() {
        String header = between("<header>", "</header>");
        assertTrue(
                header.contains(
                        "<button id=\"settingsBtn\" type=\"button\" class=\"icon\" aria-label=\"Settings\" aria-controls=\"settings\""
                                + " aria-haspopup=\"dialog\" title=\"Settings\">"),
                header);
        assertTrue(html.contains("<dialog id=\"settings\" aria-labelledby=\"settingsTitle\" aria-modal=\"true\">"));
        assertTrue(html.contains("<h2 id=\"settingsTitle\">Settings</h2>"));
        assertTrue(html.contains("<button id=\"settingsClose\" type=\"button\">Close</button>"));
        assertTrue(app.contains("settings.showModal();"), "opened modal: the page behind is inert");
        assertTrue(app.contains("themeSel.focus();"), "focus moves into the panel");
        assertTrue(
                app.contains("settings.addEventListener(\"close\", () => settingsBtn.focus());"),
                "focus returns to the gear");
        assertTrue(
                app.contains("if (e.target === settings && downOnBackdrop) settings.close();"),
                "a backdrop click closes it");
        assertTrue(
                app.contains("if (!settings.open || e.key !== \"Tab\" || e.altKey || e.ctrlKey || e.metaKey) return;"),
                "Tab stays inside");
        assertTrue(app.contains(
                "document.getElementById(\"settingsClose\").addEventListener(\"click\", () => settings.close());"));
    }

    /** AC-03: each setting has a one-line note; sections are the documented place for more settings. */
    @Test
    void notesAndSections() {
        String dialog = between("<dialog id=\"settings\"", "</dialog>");
        int settings = dialog.split("<div class=\"setting\">", -1).length - 1;
        int notes = dialog.split("<p class=\"set-note\" id=\"", -1).length - 1;
        assertEquals(7, settings, "five selects (spec 174: Text width) and two reset buttons");
        assertEquals(settings, notes, "a note under each setting");
        for (String id : List.of(
                "themeNote", "fontNote", "sizeNote", "spacingNote", "widthNote", "resetPrefsNote", "resetWidthsNote")) {
            assertTrue(dialog.contains("aria-describedby=\"" + id + "\""), id + " describes its control");
        }
        assertTrue(dialog.contains("<section class=\"set-section\" id=\"setLook\""));
        assertTrue(dialog.contains("<section class=\"set-section\" id=\"setReset\""));
        assertTrue(html.contains("A new setting goes in a section"), "the place for more settings is documented");
    }

    /** AC-04: the reset clears only the panel's preferences, back to the same defaults; widths only on their own button. */
    @Test
    void resetKeysArePure() {
        assertEquals(
                "jharness.theme,jharness.font,jharness.size,jharness.spacing,jharness.width,jharness.dictationKey,jharness.sections",
                eval("jharnessResetKeys('prefs').remove.join()"),
                "spec 174 adds the text width, the dictation key and the open sections");
        assertEquals("jharness.menuWidth,jharness.pluginsWidth", eval("jharnessResetKeys('widths').remove.join()"));
        assertEquals("", eval("jharnessResetKeys('everything').remove.join()"));
        assertEquals("", eval("jharnessResetKeys().remove.join()"));
        String values =
                "(v => [JSON.stringify(v.theme), v.font, v.size, v.spacing].join())(jharnessResetKeys('prefs').values)";
        assertEquals("\"\",system,medium,normal", eval(values));
        assertEquals(
                eval("(d => [d.font, d.size, d.spacing, d.width].join())(jharnessTextStyle())"),
                eval("(v => [v.font, v.size, v.spacing, v.width].join())(jharnessResetKeys('prefs').values)"),
                "jharnessTextStyle's defaults");
        for (String kept : List.of("jharness.events", "jharness.menu", "jharness.pluginsHidden")) {
            assertEquals(
                    "false",
                    eval(
                            "String(jharnessResetKeys('prefs').remove.concat(jharnessResetKeys('widths').remove).includes('"
                                    + kept + "'))"),
                    kept + " is a working control, not reset");
        }
        assertEquals(
                "true",
                eval("String(jharnessResetKeys('prefs') !== jharnessResetKeys('prefs'))"),
                "a fresh object each call");
        // The same keys the page stores (specs 121, 130, 142).
        assertTrue(app.contains("store(\"jharness.theme\", themeSel.value)"));
        assertTrue(app.contains("store(\"jharness.\" + k, applyText()[k])"));
        assertTrue(app.contains("\"jharness.menuWidth\""));
        assertTrue(app.contains("\"jharness.pluginsWidth\""));
        assertTrue(app.contains("widthResets[key] = reset;"));
    }

    /** AC-05: theme colors only, a box that fits a phone and scrolls; no markup or attributes from script. */
    @Test
    void stylesAndSafety() {
        int at = css.indexOf("#settings { ");
        assertTrue(at > 0, "the panel's rule");
        String rule = css.substring(at, css.indexOf('}', at));
        assertTrue(rule.contains("background: var(--bg); color: var(--fg);"), rule);
        assertTrue(rule.contains("width: min(30rem, calc(100vw - 16px));"), rule);
        assertTrue(rule.contains("padding: 0;"), "a click on the dialog itself is the backdrop");
        assertTrue(css.contains(
                ".settings-box { padding: 14px 16px 18px; max-height: calc(100dvh - 18px); overflow-y: auto;"));
        assertTrue(css.contains(".set-note { flex: 1 0 100%; margin: 0; color: var(--dim);"));
        String panel = css.substring(css.indexOf("/* Spec 146"));
        Matcher hex = Pattern.compile("#[0-9a-fA-F]{3,6}\\b").matcher(panel.replace("#settings", ""));
        assertFalse(hex.find(), "the panel's colors come from the theme");
        assertFalse(app.contains("innerHTML"));
        assertFalse(app.contains("setAttribute"));
        assertFalse(app.contains(".style.cssText"));
    }
}
