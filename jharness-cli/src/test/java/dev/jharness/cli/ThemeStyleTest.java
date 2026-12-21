package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Theme;
import dev.jharness.config.Themes;
import dev.jharness.config.UiSettings;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/** Spec 121: the TUI's theme colors and the browser view's stylesheet. */
class ThemeStyleTest {

    private static final String ESC = "\u001b[";
    private static final Theme DRACULA = Themes.builtIn().get("dracula");

    /** AC-05: 24-bit colors with COLORTERM=truecolor or 24bit, else the nearest of xterm's 256, never 0 to 15. */
    @Test
    void truecolorOr256() {
        assertTrue(TermColors.truecolor(Map.of("COLORTERM", "truecolor")));
        assertTrue(TermColors.truecolor(Map.of("COLORTERM", "24bit")));
        assertFalse(TermColors.truecolor(Map.of("COLORTERM", "yes")));
        assertFalse(TermColors.truecolor(Map.of()));
        assertEquals(ESC + "38;2;40;42;54m", TermColors.fg(0x282a36, true));
        assertEquals(ESC + "38;5;196m", TermColors.fg(0xff0000, false));
        assertEquals(16, TermColors.nearest256(0x000000));
        assertEquals(231, TermColors.nearest256(0xffffff));
        assertEquals(244, TermColors.nearest256(0x808080));
        assertEquals(117, TermColors.nearest256(0x87d7ff));
        for (int rgb = 0; rgb < 0x1000000; rgb += 0x010305) {
            int n = TermColors.nearest256(rgb);
            assertTrue(n >= 16 && n <= 255, Integer.toHexString(rgb) + " → " + n);
        }
    }

    /** AC-05: a theme paints reply text and every role; inline spans go back to the text color; NO_COLOR stays plain. */
    @Test
    void stylerPaintsTheTheme() {
        Styler s = new Styler(true, true);
        s.theme(DRACULA);
        String text = ESC + "38;2;248;248;242m";
        assertEquals(text + "plain" + ESC + "0m", s.line("plain"));
        assertEquals(
                text + "a " + ESC + "38;2;241;250;140mcode" + ESC + "0m" + text + " b" + ESC + "0m",
                s.line("a `code` b"));
        assertEquals(ESC + "1m" + ESC + "38;2;189;147;249m# T" + ESC + "0m", s.line("# T"));
        assertEquals(ESC + "38;2;139;233;253m▸ step" + ESC + "0m", s.step("▸ step"));
        assertEquals(ESC + "38;2;255;85;85mbad" + ESC + "0m", s.error("bad"));
        assertEquals(ESC + "38;2;98;114;164mquiet" + ESC + "0m", s.dim("quiet"));
        assertEquals(
                ESC + "38;2;80;250;123m+a" + ESC + "0m\n" + ESC + "38;2;255;85;85m-b" + ESC + "0m", s.diff("+a\n-b"));
        assertEquals("", s.line(""), "an empty line stays empty");
        assertEquals(org.jline.utils.AttributedStyle.DEFAULT.foregroundRgb(0xffb86c), s.rowStyle("warning", null));

        Styler eightBit = new Styler(true, false);
        eightBit.theme(DRACULA);
        assertTrue(eightBit.step("x").startsWith(ESC + "38;5;"), eightBit.step("x"));

        Styler plain = new Styler(false, true);
        plain.theme(DRACULA);
        assertEquals("plain `code`", plain.line("plain `code`"));
        assertEquals("x", plain.step("x"));
        assertNull(plain.tableColor());
        assertEquals(
                org.jline.utils.AttributedStyle.DEFAULT,
                plain.rowStyle("dim", org.jline.utils.AttributedStyle.DEFAULT.faint()));

        Styler back = new Styler(true, true);
        back.theme(DRACULA);
        back.theme(Theme.DEFAULT);
        assertEquals("plain", back.line("plain"), "the default theme keeps the terminal's colors");
        assertEquals(ESC + "36mx" + ESC + "0m", back.step("x"));
    }

    /** AC-06: the stylesheet's rule for each built-in theme has the theme's colors, and the Settings panel (spec 146) lists the built-in themes. */
    @Test
    void stylesheetMatchesThePalettes() throws Exception {
        String css = resource("/dev/jharness/web/app.css");
        Map<String, String> vars = new LinkedHashMap<>();
        vars.put("background", "--bg");
        vars.put("text", "--fg");
        vars.put("dim", "--dim");
        vars.put("line", "--line");
        vars.put("card", "--card");
        vars.put("added", "--add");
        vars.put("removed", "--del");
        vars.put("heading", "--accent");
        vars.put("warning", "--warn");
        vars.put("code", "--code");
        for (String role : Theme.SYNTAX.keySet()) {
            vars.put(role, "--tok-" + role);
        }
        int rules = 0;
        Matcher m = Pattern.compile("body\\[data-theme=\"([a-z0-9-]+)\"\\] \\{([^}]*)\\}")
                .matcher(css);
        while (m.find()) {
            rules++;
            Theme t = Themes.builtIn().get(m.group(1));
            assertNotNull(t, m.group(1));
            assertTrue(m.group(2).contains("color-scheme: " + (t.dark() ? "dark" : "light") + ";"), t.name());
            for (var e : vars.entrySet()) {
                assertTrue(
                        m.group(2).contains(e.getValue() + ": " + Theme.hex(t.color(e.getKey())) + ";"),
                        t.name() + " " + e);
            }
        }
        assertEquals(UiSettings.THEMES.size() - 1, rules);
        String html = resource("/dev/jharness/web/index.html");
        Matcher o = Pattern.compile("<option value=\"([a-z0-9-]+)\">[^<]+</option>")
                .matcher(html.substring(html.indexOf("id=\"theme\"")));
        List<String> options = new java.util.ArrayList<>();
        while (o.find() && options.size() < UiSettings.THEMES.size()) {
            options.add(o.group(1));
        }
        assertEquals(UiSettings.THEMES, options);
        String js = resource("/dev/jharness/web/app.js");
        assertTrue(js.contains("const hex = /^#[0-9a-fA-F]{6}$/;"), "a user's colors are checked before they are set");
    }

    /**
     * Spec 198 review R4: in the browser view text sits on the card too (code blocks, the message box, the menu's selects),
     * so every rule's --fg is at least 4.5:1 on its --card, the default light and dark pair included.
     */
    @Test
    void stylesheetTextOnTheCard() throws Exception {
        String css = resource("/dev/jharness/web/app.css");
        Matcher m = Pattern.compile("(:root|body\\[data-theme=\"[a-z0-9-]+\"\\]) \\{([^}]*)\\}")
                .matcher(css);
        int rules = 0;
        while (m.find()) {
            Matcher fg = Pattern.compile("--fg: #([0-9a-f]{6});").matcher(m.group(2));
            Matcher card = Pattern.compile("--card: #([0-9a-f]{6});").matcher(m.group(2));
            if (!fg.find() || !card.find()) {
                continue;
            }
            rules++;
            double c = Theme.contrast(Integer.parseInt(fg.group(1), 16), Integer.parseInt(card.group(1), 16));
            assertTrue(c >= Theme.AA, m.group(1) + " text on card " + c);
        }
        assertEquals(UiSettings.THEMES.size() - 1 + 2, rules, "every theme's rule and the default pair");
    }

    /**
     * Spec 198 AC-05, AC-06: every added theme has its stylesheet rule and a picker entry under its title, and the TUI paints
     * with it: reply text and step lines in its colors, in 24-bit and in xterm's 256.
     */
    @Test
    void addedThemesInBothViews() throws Exception {
        String css = resource("/dev/jharness/web/app.css");
        String html = resource("/dev/jharness/web/index.html");
        for (String n : List.of(
                "synthwave-84",
                "vue-high-contrast",
                "slack-dark-mode",
                "solarized-dark",
                "darcula-darker",
                "poimandres",
                "powershell-ise",
                "github-light",
                "gruvbox-material-light",
                "firefox-light")) {
            Theme t = Themes.builtIn().get(n);
            assertTrue(
                    css.contains("body[data-theme=\"" + n + "\"] { color-scheme: " + (t.dark() ? "dark" : "light")
                            + "; --bg: " + Theme.hex(t.background()) + ";"),
                    n);
            assertTrue(html.contains("<option value=\"" + n + "\">" + t.title() + "</option>"), n + " " + t.title());
            Styler s = new Styler(true, true);
            s.theme(t);
            int text = t.text();
            assertEquals(
                    ESC + "38;2;" + (text >> 16) + ";" + (text >> 8 & 0xff) + ";" + (text & 0xff) + "mplain" + ESC
                            + "0m",
                    s.line("plain"),
                    n);
            int step = t.color("step");
            assertEquals(
                    ESC + "38;2;" + (step >> 16) + ";" + (step >> 8 & 0xff) + ";" + (step & 0xff) + "m▸ x" + ESC + "0m",
                    s.step("▸ x"),
                    n);
            Styler eightBit = new Styler(true, false);
            eightBit.theme(t);
            assertTrue(eightBit.step("x").startsWith(ESC + "38;5;"), n + " " + eightBit.step("x"));
        }
    }

    /**
     * Spec 127 AC-05: the browser view's default light and dark pair has syntax colors at least 3:1 on its background and
     * code background too, and each token class takes its color from the theme's custom property.
     */
    @Test
    void defaultPairSyntaxContrast() throws Exception {
        String css = resource("/dev/jharness/web/app.css");
        Matcher m = Pattern.compile(":root \\{([^}]*)\\}").matcher(css);
        int pairs = 0;
        while (m.find()) {
            pairs++;
            Map<String, Integer> v = new LinkedHashMap<>();
            Matcher d = Pattern.compile("(--[a-z-]+): #([0-9a-f]{6});").matcher(m.group(1));
            while (d.find()) {
                v.put(d.group(1), Integer.parseInt(d.group(2), 16));
            }
            for (String role : Theme.SYNTAX.keySet()) {
                Integer c = v.get("--tok-" + role);
                assertNotNull(c, role + " in " + m.group(1));
                for (String under : List.of("--bg", "--card")) {
                    assertTrue(
                            Theme.contrast(c, v.get(under)) >= Theme.SYNTAX_CONTRAST,
                            role + " on " + under + " in " + m.group(1));
                }
            }
        }
        assertEquals(2, pairs, "light and dark");
        for (String role : Theme.SYNTAX.keySet()) {
            assertTrue(css.contains(".tok-" + role + " { color: var(--tok-" + role + "); }"), role);
        }
        String js = resource("/dev/jharness/web/app.js");
        assertTrue(
                js.contains(
                        "const tokenVars = { keyword: \"--tok-keyword\", string: \"--tok-string\", number: \"--tok-number\", "
                                + "comment: \"--tok-comment\", function: \"--tok-function\" };"),
                "a user theme's syntax colors are set too");
    }

    /**
     * Spec 127 AC-04: a code block in a known language shows its tokens in the theme's syntax colors and the rest in the
     * reply text's; another language keeps the code color; NO_COLOR stays plain.
     */
    @Test
    void stylerHighlightsCodeBlocks() {
        Styler s = new Styler(true, true);
        s.theme(DRACULA);
        String text = ESC + "38;2;248;248;242m";
        String pink = ESC + "38;2;255;121;198m";
        String green = ESC + "38;2;80;250;123m";
        String orange = ESC + "38;2;255;184;108m";
        String comment = ESC + "38;2;98;114;164m";
        String yellow = ESC + "38;2;241;250;140m";
        String reset = ESC + "0m";
        s.line("```js");
        assertEquals(
                text + pink + "const" + reset + text + " a = " + green + "f" + reset + text + "(" + orange + "1" + reset
                        + text + ", " + yellow + "'x'" + reset + text + "); " + comment + "/* c" + reset + text + reset,
                s.line("const a = f(1, 'x'); /* c"));
        assertEquals(
                text + comment + "*/" + reset + text + " " + pink + "return" + reset + text + reset,
                s.line("*/ return"),
                "the comment's state carries to the next line");
        assertEquals("", s.line(""));
        s.line("```");
        s.line("```rust");
        assertEquals(yellow + "let x = 1;" + reset, s.line("let x = 1;"), "another language keeps the code color");
        s.line("```");
        s.line("```");
        assertEquals(yellow + "const x = 1;" + reset, s.line("const x = 1;"), "an unlabelled block stays plain");
        s.line("```");
        s.line("```diff");
        assertEquals(text + ESC + "38;2;255;85;85m-a" + reset + text + reset, s.line("-a"));
        s.line("```");

        Styler def = new Styler(true, true);
        def.line("```python");
        assertEquals(
                ESC + "35mdef" + reset + " " + ESC + "34mf" + reset + "(): " + ESC + "2m# x" + reset + reset,
                def.line("def f(): # x"),
                "the default theme uses the terminal's own colors");

        Styler plain = new Styler(false, true);
        plain.theme(DRACULA);
        plain.line("```js");
        assertEquals("const a = 1;", plain.line("const a = 1;"));
    }

    /** Spec 127 AC-03: hostile text in a highlighted block reaches the terminal with no escape sequence of its own. */
    @Test
    void highlightedHostileTextStaysSafe() {
        Styler s = new Styler(true, true);
        s.theme(DRACULA);
        s.line("```js");
        String[] hostile = {
            "const s = \"\u001b]52;c;ZXZpbA==\u0007\"; // \u001b[2J",
            "f(\u009b31m)",
            "x = '\u202e' + `\r\u001b[1A",
            "\u001b\u001b\u001b("
        };
        for (String h : hostile) {
            String out = s.line(h);
            String stripped = out.replaceAll("\u001b\\[(?:0|1|2|3[0-7]|38;2;\\d+;\\d+;\\d+|38;5;\\d+)m", "");
            assertFalse(stripped.chars().anyMatch(c -> c < 0x20 && c != '\t' || c >= 0x7f && c <= 0x9f), out);
            assertFalse(stripped.contains("\u202e"), out);
            assertEquals(TerminalSafe.text(h), stripped, "only color codes are added");
        }
    }

    /** Spec 127 AC-03: only the first Highlighter.MAX_CHARS characters of a block are highlighted. */
    @Test
    void highlightingStopsAtTheCap() {
        Styler s = new Styler(true, true);
        s.theme(DRACULA);
        s.line("```js");
        String line = "let x = 1;";
        String yellow = ESC + "38;2;241;250;140m";
        int lines = Highlighter.MAX_CHARS / (line.length() + 1);
        for (int i = 0; i < lines; i++) {
            assertFalse(s.line(line).startsWith(yellow), "line " + i);
        }
        assertEquals(yellow + line + ESC + "0m", s.line(line), "past the cap: the code color, as before");
        assertEquals(yellow + line + ESC + "0m", s.line(line));
        s.line("```");
        s.line("```js");
        assertFalse(s.line(line).startsWith(yellow), "the next block starts again");
    }

    /** AC-11: the user guide's example theme file is a valid theme. */
    @Test
    void guideExampleParses() throws Exception {
        String guide = java.nio.file.Files.readString(java.nio.file.Path.of("../docs/user-guide.md"));
        String section = guide.substring(guide.indexOf("### Themes"));
        String json = section.substring(
                section.indexOf("```json") + 7, section.indexOf("  ```", section.indexOf("```json") + 7));
        Theme t = Theme.parse(json, "guide", false, Themes.builtIn());
        assertEquals("midnight", t.name());
        assertTrue(t.textContrast() >= Theme.AA);
        for (String role : Theme.ROLES) {
            assertTrue(
                    section.contains("| `" + role + "`")
                            || section.contains("`" + role + "`, `")
                            || section.contains(", `" + role + "` |"),
                    role);
        }
    }

    private static String resource(String name) throws Exception {
        try (InputStream in = ThemeStyleTest.class.getResourceAsStream(name)) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
