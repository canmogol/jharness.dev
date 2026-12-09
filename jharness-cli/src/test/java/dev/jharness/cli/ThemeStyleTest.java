package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

import dev.jharness.config.Theme;
import dev.jharness.config.Themes;
import dev.jharness.config.UiSettings;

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
        assertEquals(text + "a " + ESC + "38;2;241;250;140mcode" + ESC + "0m" + text + " b" + ESC + "0m", s.line("a `code` b"));
        assertEquals(ESC + "1m" + ESC + "38;2;189;147;249m# T" + ESC + "0m", s.line("# T"));
        assertEquals(ESC + "38;2;139;233;253m▸ step" + ESC + "0m", s.step("▸ step"));
        assertEquals(ESC + "38;2;255;85;85mbad" + ESC + "0m", s.error("bad"));
        assertEquals(ESC + "38;2;98;114;164mquiet" + ESC + "0m", s.dim("quiet"));
        assertEquals(ESC + "38;2;80;250;123m+a" + ESC + "0m\n" + ESC + "38;2;255;85;85m-b" + ESC + "0m", s.diff("+a\n-b"));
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
        assertEquals(org.jline.utils.AttributedStyle.DEFAULT, plain.rowStyle("dim", org.jline.utils.AttributedStyle.DEFAULT.faint()));

        Styler back = new Styler(true, true);
        back.theme(DRACULA);
        back.theme(Theme.DEFAULT);
        assertEquals("plain", back.line("plain"), "the default theme keeps the terminal's colors");
        assertEquals(ESC + "36mx" + ESC + "0m", back.step("x"));
    }

    /** AC-06: the stylesheet's rule for each built-in theme has the theme's colors, and the menu lists the built-in themes. */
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
        int rules = 0;
        Matcher m = Pattern.compile("body\\[data-theme=\"([a-z0-9-]+)\"\\] \\{([^}]*)\\}").matcher(css);
        while (m.find()) {
            rules++;
            Theme t = Themes.builtIn().get(m.group(1));
            assertNotNull(t, m.group(1));
            assertTrue(m.group(2).contains("color-scheme: " + (t.dark() ? "dark" : "light") + ";"), t.name());
            for (var e : vars.entrySet()) {
                assertTrue(m.group(2).contains(e.getValue() + ": " + Theme.hex(t.color(e.getKey())) + ";"), t.name() + " " + e);
            }
        }
        assertEquals(UiSettings.THEMES.size() - 1, rules);
        String html = resource("/dev/jharness/web/index.html");
        Matcher o = Pattern.compile("<option value=\"([a-z0-9-]+)\">[^<]+</option>").matcher(html.substring(html.indexOf("id=\"theme\"")));
        List<String> options = new java.util.ArrayList<>();
        while (o.find() && options.size() < UiSettings.THEMES.size()) {
            options.add(o.group(1));
        }
        assertEquals(UiSettings.THEMES, options);
        String js = resource("/dev/jharness/web/app.js");
        assertTrue(js.contains("const hex = /^#[0-9a-fA-F]{6}$/;"), "a user's colors are checked before they are set");
    }

    /** AC-11: the user guide's example theme file is a valid theme. */
    @Test
    void guideExampleParses() throws Exception {
        String guide = java.nio.file.Files.readString(java.nio.file.Path.of("../docs/user-guide.md"));
        String section = guide.substring(guide.indexOf("### Themes"));
        String json = section.substring(section.indexOf("```json") + 7, section.indexOf("  ```", section.indexOf("```json") + 7));
        Theme t = Theme.parse(json, "guide", false, Themes.builtIn());
        assertEquals("midnight", t.name());
        assertTrue(t.textContrast() >= Theme.AA);
        for (String role : Theme.ROLES) {
            assertTrue(section.contains("| `" + role + "`") || section.contains("`" + role + "`, `") || section.contains(", `" + role + "` |"), role);
        }
    }

    private static String resource(String name) throws Exception {
        try (InputStream in = ThemeStyleTest.class.getResourceAsStream(name)) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
