package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 121: the built-in themes, user themes from ~/.jharness/themes, ui.theme, and saving it. */
class ThemesTest {

    @TempDir
    Path home;

    private Path write(String name, String json) throws Exception {
        Path d = Files.createDirectories(Themes.dir(home));
        return Files.writeString(d.resolve(name + ".json"), json);
    }

    private static ConfigException bad(String json) {
        return assertThrows(ConfigException.class, () -> Theme.parse(json, "t.json", false, Themes.builtIn()), json);
    }

    /** AC-01 (and spec 198 AC-02): the default and sixteen built-in themes, nine dark and seven light, every role given. */
    @Test
    void builtInThemes() {
        assertEquals(UiSettings.THEMES, List.copyOf(Themes.builtIn().keySet()));
        assertFalse(Themes.builtIn().get("default").palette());
        assertEquals(
                List.of(
                        true, true, true, true, true, true, true, true, true, false, false, false, false, false, false,
                        false),
                Themes.builtIn().values().stream()
                        .filter(Theme::palette)
                        .map(Theme::dark)
                        .toList());
        for (Theme t : Themes.builtIn().values()) {
            assertTrue(t.builtIn());
            if (t.palette()) {
                assertEquals(Theme.ROLES, List.copyOf(t.colors().keySet()), t.name());
            }
        }
        assertEquals(0x282a36, Themes.builtIn().get("dracula").background());
        assertEquals(
                0x576c73,
                Themes.builtIn().get("solarized-light").text(),
                "Solarized Light's text is base01, darkened to 4.5:1 on its card");
    }

    /** AC-08: body text on the background meets WCAG AA (4.5:1) in every built-in theme; every other role is at least 2:1. */
    @Test
    void contrastOfEveryBuiltInTheme() {
        for (Theme t : Themes.builtIn().values()) {
            if (!t.palette()) {
                continue;
            }
            assertTrue(t.textContrast() >= Theme.AA, t.name() + " text " + t.textContrast());
            for (String role : List.of("dim", "step", "heading", "code", "added", "removed", "error", "warning")) {
                double c = Theme.contrast(t.color(role), t.background());
                assertTrue(c >= 2.0, t.name() + " " + role + " " + c);
            }
        }
        assertEquals(21.0, Theme.contrast(0x000000, 0xffffff), 0.01);
    }

    /** Spec 127 AC-05: every syntax color is at least 3:1 on the background and on the code background of each built-in theme. */
    @Test
    void syntaxContrastOfEveryBuiltInTheme() {
        assertEquals(List.of("keyword", "string", "number", "comment", "function"), List.copyOf(Theme.SYNTAX.keySet()));
        for (Theme t : Themes.builtIn().values()) {
            if (!t.palette()) {
                continue;
            }
            for (String role : Theme.SYNTAX.keySet()) {
                for (String under : List.of("background", "card")) {
                    double c = Theme.contrast(t.color(role), t.color(under));
                    assertTrue(c >= Theme.SYNTAX_CONTRAST, t.name() + " " + role + " on " + under + " " + c);
                }
            }
        }
        assertEquals(0xff79c6, Themes.builtIn().get("dracula").color("keyword"), "Dracula's keywords are pink");
        assertEquals(0x637777, Themes.builtIn().get("night-owl").color("comment"));
        assertEquals(1.0, Theme.contrast(0x777777, 0x777777), 0.01);
    }

    /**
     * Spec 198 AC-01 to AC-04: the ten added themes, in order after the existing ones of their kind, each with a value taken
     * from its published theme file, each credited as MIT with the file named; the product-named ones say they aren't affiliated.
     */
    @Test
    void addedThemes() throws Exception {
        Map<String, Integer> sample = new java.util.LinkedHashMap<>();
        sample.put("synthwave-84", 0x262335);
        sample.put("vue-high-contrast", 0x002933);
        sample.put("slack-dark-mode", 0x222222);
        sample.put("solarized-dark", 0x002b36);
        sample.put("darcula-darker", 0x1e1e1e);
        sample.put("poimandres", 0x1b1e28);
        sample.put("powershell-ise", 0xffffff);
        sample.put("github-light", 0xffffff);
        sample.put("gruvbox-material-light", 0xfbf1c7);
        sample.put("firefox-light", 0xffffff);
        assertEquals(
                List.of(
                        "default",
                        "dracula",
                        "night-owl",
                        "catppuccin-mocha",
                        "synthwave-84",
                        "vue-high-contrast",
                        "slack-dark-mode",
                        "solarized-dark",
                        "darcula-darker",
                        "poimandres",
                        "catppuccin-latte",
                        "ayu-light",
                        "solarized-light",
                        "powershell-ise",
                        "github-light",
                        "gruvbox-material-light",
                        "firefox-light"),
                UiSettings.THEMES);
        assertEquals(
                "dracula",
                Themes.builtIn().values().stream()
                        .filter(t -> t.palette() && t.dark())
                        .findFirst()
                        .orElseThrow()
                        .name());
        assertEquals(
                "catppuccin-latte",
                Themes.builtIn().values().stream()
                        .filter(t -> t.palette() && !t.dark())
                        .findFirst()
                        .orElseThrow()
                        .name());
        for (var e : sample.entrySet()) {
            Theme t = Themes.builtIn().get(e.getKey());
            assertNotNull(t, e.getKey());
            assertEquals((int) e.getValue(), t.background(), t.name());
        }
        assertEquals(0xff7edb, Themes.builtIn().get("synthwave-84").color("heading"), "SynthWave's markup.heading");
        assertEquals(0xd73a49, Themes.builtIn().get("github-light").color("keyword"));
        assertEquals(
                0x91b4d5,
                Themes.builtIn().get("poimandres").color("keyword"),
                "Poimandres's storage.type, not its text-colored keyword");
        for (String n : UiSettings.THEMES) {
            if (n.equals("default")) {
                continue;
            }
            String res = "/dev/jharness/config/themes/" + n + ".json";
            String source;
            try (var in = Themes.class.getResourceAsStream(res)) {
                source = new com.fasterxml.jackson.databind.ObjectMapper()
                        .readTree(in)
                        .get("source")
                        .asText();
            }
            assertTrue(source.contains("(MIT"), n + ": " + source);
            if (sample.containsKey(n)) {
                assertTrue(source.contains("colors from themes/"), n + " names its file: " + source);
            }
        }
        // Themes by a third party named after a product say they aren't affiliated; the makers' own themes say whose
        // they are.
        for (var e : Map.of(
                        "slack-dark-mode",
                        "not affiliated with Slack",
                        "firefox-light",
                        "not affiliated with Mozilla",
                        "darcula-darker",
                        "not affiliated with JetBrains",
                        "powershell-ise",
                        "from Microsoft's PowerShell extension",
                        "github-light",
                        "from GitHub's VS Code theme")
                .entrySet()) {
            String source = source(e.getKey());
            assertTrue(source.contains(e.getValue()), source);
        }
        for (String own : List.of("powershell-ise", "github-light")) {
            assertFalse(source(own).contains("not affiliated"), "the maker's own theme: " + source(own));
        }
    }

    private static String source(String theme) throws java.io.IOException {
        try (var in = Themes.class.getResourceAsStream("/dev/jharness/config/themes/" + theme + ".json")) {
            return new com.fasterxml.jackson.databind.ObjectMapper()
                    .readTree(in)
                    .get("source")
                    .asText();
        }
    }

    /** Spec 198 AC-03: the colors moved to reach a ratio are just over it, and the theme file names each original. */
    @Test
    void adjustedColorsAreNamed() throws Exception {
        Map<String, List<String>> adjusted = Map.of(
                "solarized-dark",
                List.of("text (#839496) to 4.5:1 and comment (#586e75) to 3:1 lightened"),
                "solarized-light",
                List.of("base01 (#586e75) darkened to 4.5:1 on base2"),
                "gruvbox-material-light",
                List.of("comment (#928374) darkened to 3:1"),
                "firefox-light",
                List.of("warning (#ffbf00) darkened to 2:1", "comment (#939393) darkened to 3:1"));
        for (var e : adjusted.entrySet()) {
            String source;
            try (var in = Themes.class.getResourceAsStream("/dev/jharness/config/themes/" + e.getKey() + ".json")) {
                source = new com.fasterxml.jackson.databind.ObjectMapper()
                        .readTree(in)
                        .get("source")
                        .asText();
            }
            for (String note : e.getValue()) {
                assertTrue(source.contains(note), e.getKey() + ": " + source);
            }
        }
        Theme ff = Themes.builtIn().get("firefox-light");
        double w = Theme.contrast(ff.color("warning"), ff.background());
        assertTrue(w >= 2.0 && w < 2.1, "just enough: " + w);
        Theme sd = Themes.builtIn().get("solarized-dark");
        double c = Math.min(
                Theme.contrast(sd.color("comment"), sd.background()),
                Theme.contrast(sd.color("comment"), sd.color("card")));
        assertTrue(c >= 3.0 && c < 3.1, "just enough: " + c);
    }

    /**
     * Spec 198 review R4: the browser view shows text on the card (code blocks, the message box, the menu's selects), so text
     * meets WCAG AA (4.5:1) on the card too, in every built-in theme; the two Solarized texts are moved just enough.
     */
    @Test
    void textContrastOnTheCard() {
        for (Theme t : Themes.builtIn().values()) {
            if (t.palette()) {
                double c = Theme.contrast(t.text(), t.color("card"));
                assertTrue(c >= Theme.AA, t.name() + " text on card " + c);
            }
        }
        for (String n : List.of("solarized-dark", "solarized-light")) {
            Theme t = Themes.builtIn().get(n);
            double c = Theme.contrast(t.text(), t.color("card"));
            assertTrue(c < 4.6, n + " just enough: " + c);
        }
    }

    /** AC-09: a user theme names only the roles it changes; the rest come from its base or the first built-in of its kind. */
    @Test
    void userThemeTakesMissingRolesFromItsBase() throws Exception {
        write(
                "mine",
                "{\"name\": \"mine\", \"kind\": \"light\", \"colors\": {\"text\": \"#102030\", \"Heading\": \"#000000\"}}");
        var r = Themes.resolve(home, "mine");
        assertEquals(Theme.DEFAULT, r.theme(), "an unknown role refuses the file");
        assertTrue(r.problem().contains("unknown role \"Heading\""), r.problem());

        write(
                "mine",
                "{\"name\": \"mine\", \"kind\": \"light\", \"colors\": {\"text\": \"#102030\", \"heading\": \"#ABCDEF\"}}");
        Theme t = Themes.resolve(home, "mine").theme();
        assertFalse(t.builtIn());
        assertEquals(0x102030, t.text());
        assertEquals(0xabcdef, t.color("heading"));
        assertEquals(Themes.builtIn().get("catppuccin-latte").background(), t.background(), "the first light built-in");

        write(
                "night",
                "{\"name\": \"night\", \"title\": \"Night\", \"kind\": \"dark\", \"base\": \"night-owl\", \"colors\": {}}");
        Theme n = Themes.resolve(home, "night").theme();
        assertEquals(Themes.builtIn().get("night-owl").colors(), n.colors());
        assertEquals("Night", n.title());
        assertEquals("#011627", n.colorsJson().get("background").asText());
    }

    /**
     * Spec 127 AC-06: a user theme that leaves out a syntax role takes keyword from step, string from added, number from
     * warning, comment from dim and function from heading, its own or its kind's; with a base it names, the base's syntax colors.
     */
    @Test
    void userThemeSyntaxRolesFallBack() throws Exception {
        write(
                "plain",
                "{\"name\": \"plain\", \"kind\": \"dark\", \"colors\": {\"step\": \"#010203\", \"keyword\": \"#0a0b0c\"}}");
        Theme t = Themes.resolve(home, "plain").theme();
        Theme dracula = Themes.builtIn().get("dracula");
        assertEquals(0x0a0b0c, t.color("keyword"), "given");
        assertEquals(dracula.color("added"), t.color("string"));
        assertEquals(dracula.color("warning"), t.color("number"));
        assertEquals(dracula.color("dim"), t.color("comment"));
        assertEquals(dracula.color("heading"), t.color("function"));
        write("plain", "{\"name\": \"plain\", \"kind\": \"dark\", \"colors\": {\"step\": \"#010203\"}}");
        assertEquals(
                0x010203, Themes.resolve(home, "plain").theme().color("keyword"), "its own step, not Dracula's pink");
        assertEquals(
                Theme.ROLES,
                List.copyOf(Themes.resolve(home, "plain").theme().colors().keySet()));
        write(
                "based",
                "{\"name\": \"based\", \"kind\": \"dark\", \"base\": \"night-owl\", \"colors\": {\"step\": \"#010203\"}}");
        assertEquals(0xc792ea, Themes.resolve(home, "based").theme().color("keyword"), "the base's keyword color");
        assertThrows(
                ConfigException.class,
                () -> Theme.parse(
                        "{\"name\": \"x\", \"kind\": \"dark\", \"colors\": "
                                + "{\"background\": \"#000000\", \"text\": \"#ffffff\"}}",
                        "t",
                        true,
                        Map.of()),
                "a built-in theme gives every role");
    }

    /** AC-09: colors are #rrggbb only; nothing else a user writes can reach the browser view as CSS. */
    @Test
    void refusesBadValues() {
        for (String c : List.of(
                "\"red\"",
                "\"#fff\"",
                "\"#12345g\"",
                "\"url(x)\"",
                "\"#123456; background: url(x)\"",
                "\"var(--x)\"",
                "123",
                "null",
                "[\"#123456\"]",
                "\" #123456\"")) {
            var e = bad("{\"name\": \"x\", \"kind\": \"dark\", \"colors\": {\"text\": " + c + "}}");
            assertTrue(e.getMessage().contains("colors.text must be a color as \"#rrggbb\""), e.getMessage());
        }
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dark\", \"colors\": {}, \"css\": \"x\"}")
                .getMessage()
                .contains("unknown key \"css\""));
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dim\", \"colors\": {}}")
                .getMessage()
                .contains("kind must be"));
        assertTrue(bad("{\"kind\": \"dark\", \"colors\": {}}").getMessage().contains("\"name\" is missing"));
        assertTrue(bad("{\"name\": \"Bad Name\", \"kind\": \"dark\", \"colors\": {}}")
                .getMessage()
                .contains("lower-case"));
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dark\", \"base\": \"default\", \"colors\": {}}")
                .getMessage()
                .contains("not a built-in theme"));
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dark\"}").getMessage().contains("\"colors\" must be an object"));
        assertTrue(bad("[1]").getMessage().contains("JSON object"));
        assertTrue(bad("{").getMessage().startsWith("t.json: "));
        assertThrows(
                ConfigException.class,
                () -> Theme.parse("{\"name\": \"x\", \"kind\": \"dark\", \"colors\": {}}", "t", false, Map.of()),
                "no base and no colors: roles missing");
    }

    /** AC-10: a missing or broken theme falls back to the default with the reason; /theme lists the bad files. */
    @Test
    void brokenThemesFallBackAndAreListed() throws Exception {
        var missing = Themes.resolve(home, "nope");
        assertEquals(Theme.DEFAULT, missing.theme());
        assertTrue(missing.problem().startsWith("no theme nope"), missing.problem());
        write("other", "{\"name\": \"different\", \"kind\": \"dark\", \"colors\": {}}");
        assertTrue(Themes.resolve(home, "other").problem().contains("must match the file name"));
        write("dracula", "{\"name\": \"dracula\", \"kind\": \"dark\", \"colors\": {}}");
        assertEquals(
                0x282a36,
                Themes.resolve(home, "dracula").theme().background(),
                "a built-in name is the built-in theme");
        write("good", "{\"name\": \"good\", \"kind\": \"dark\", \"colors\": {}}");
        write("broken", "{not json");
        var l = Themes.list(home);
        List<String> names = new java.util.ArrayList<>(UiSettings.THEMES);
        names.add("good");
        assertEquals(
                names, l.themes().stream().map(Theme::name).toList(), "the built-in themes in order, then the user's");
        assertEquals(
                List.of("broken.json", "dracula.json", "other.json"),
                l.problems().keySet().stream()
                        .map(p -> p.getFileName().toString())
                        .toList());
        assertTrue(l.problems().get(Themes.dir(home).resolve("dracula.json")).contains("built-in theme's name"));
        assertTrue(Themes.list(home.resolve("none")).problems().isEmpty());
    }

    @Test
    void lowContrastStillLoads() throws Exception {
        write(
                "faint",
                "{\"name\": \"faint\", \"kind\": \"light\", \"colors\": {\"background\": \"#ffffff\", \"text\": \"#bbbbbb\"}}");
        var r = Themes.resolve(home, "faint");
        assertNull(r.problem());
        assertTrue(r.theme().textContrast() < Theme.AA);
    }

    /** AC-03: ui.theme takes a built-in theme or a user theme's name; the default is "default". */
    @Test
    void uiThemeSetting() throws Exception {
        assertEquals("default", Settings.parse("{}", "s").ui().theme());
        assertEquals(
                "dracula",
                Settings.parse("{\"ui\": {\"theme\": \"dracula\"}}", "s").ui().theme());
        assertEquals(
                "my-theme",
                Settings.parse("{\"ui\": {\"theme\": \"my-theme\"}}", "s").ui().theme());
        for (String v : List.of("\"Bad Name\"", "1", "\"../x\"", "\"\"")) {
            var e = assertThrows(ConfigException.class, () -> Settings.parse("{\"ui\": {\"theme\": " + v + "}}", "s"));
            assertTrue(e.getMessage().contains("ui.theme="), e.getMessage());
        }
    }

    /** AC-04: a settings.json that is a link stays one and its target is written; a dangling link is refused, nothing written. */
    @Test
    void setUserValueThroughALink() throws Exception {
        Path dotfiles = Files.createDirectories(home.resolve("dotfiles"));
        Path target = Files.writeString(dotfiles.resolve("jharness-settings.json"), "{\"offline\": true}");
        boolean posix = target.getFileSystem().supportedFileAttributeViews().contains("posix");
        if (posix) {
            Files.setPosixFilePermissions(target, PosixFilePermissions.fromString("rw-------"));
        }
        Path link = Settings.userFile(home);
        Files.createDirectories(link.getParent());
        try {
            Files.createSymbolicLink(link, target);
        } catch (UnsupportedOperationException | java.io.IOException e) {
            org.junit.jupiter.api.Assumptions.abort("no symbolic links here: " + e);
        }
        Settings.setUserValue(home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("dracula"));
        assertTrue(Files.isSymbolicLink(link), "the link is kept");
        assertEquals(target, Files.readSymbolicLink(link));
        Settings s = Settings.load(home);
        assertEquals("dracula", s.ui().theme());
        assertTrue(s.offline(), "the target's other keys are kept");
        if (posix) {
            assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(target)));
        }
        try (var files = Files.list(dotfiles)) {
            assertEquals(
                    List.of("jharness-settings.json"),
                    files.map(p -> p.getFileName().toString()).toList(),
                    "no temporary file left");
        }

        Files.delete(link);
        Path gone = dotfiles.resolve("missing.json");
        Files.createSymbolicLink(link, gone);
        var e = assertThrows(
                ConfigException.class,
                () -> Settings.setUserValue(
                        home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("dracula")));
        assertTrue(
                e.getMessage().contains("is a link to " + gone + ", which doesn't exist; not written"), e.getMessage());
        assertTrue(Files.isSymbolicLink(link), "the dangling link is left as it is");
        assertFalse(Files.exists(gone), "nothing is written at the link's target");
        try (var files = Files.list(link.getParent())) {
            assertEquals(
                    List.of("settings.json"),
                    files.map(p -> p.getFileName().toString()).toList(),
                    "no temporary file left");
        }
    }

    /** AC-04: /theme saves ui.theme in the user's settings and keeps every other key and the file's permissions. */
    @Test
    void setUserValueKeepsTheRest() throws Exception {
        Settings.setUserValue(home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("dracula"));
        assertEquals("dracula", Settings.load(home).ui().theme(), "a missing file is created");
        Path f = Settings.userFile(home);
        Files.writeString(f, "{\"offline\": true, \"ui\": {\"events\": \"all\"}}");
        boolean posix = f.getFileSystem().supportedFileAttributeViews().contains("posix");
        if (posix) {
            Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
        }
        Settings.setUserValue(home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("ayu-light"));
        Settings s = Settings.load(home);
        assertTrue(s.offline());
        assertEquals("all", s.ui().events());
        assertEquals("ayu-light", s.ui().theme());
        if (posix) {
            assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(f)));
        }
        Files.writeString(f, "{broken");
        assertThrows(
                ConfigException.class,
                () -> Settings.setUserValue(
                        home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("x")));
        assertEquals("{broken", Files.readString(f), "a file that doesn't parse is left as it was");
        Files.writeString(f, "{\"ui\": 3}");
        assertThrows(
                ConfigException.class,
                () -> Settings.setUserValue(
                        home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("x")));
        try (var files = Files.list(f.getParent())) {
            assertEquals(
                    List.of("settings.json"),
                    files.map(p -> p.getFileName().toString()).toList(),
                    "no temporary file is left");
        }
    }
}
