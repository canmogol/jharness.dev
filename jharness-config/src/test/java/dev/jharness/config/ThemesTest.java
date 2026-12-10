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

    /** AC-01: the default and six built-in themes, three dark and three light, every role given. */
    @Test
    void builtInThemes() {
        assertEquals(UiSettings.THEMES, List.copyOf(Themes.builtIn().keySet()));
        assertFalse(Themes.builtIn().get("default").palette());
        assertEquals(List.of(true, true, true, false, false, false),
                Themes.builtIn().values().stream().filter(Theme::palette).map(Theme::dark).toList());
        for (Theme t : Themes.builtIn().values()) {
            assertTrue(t.builtIn());
            if (t.palette()) {
                assertEquals(Theme.ROLES, List.copyOf(t.colors().keySet()), t.name());
            }
        }
        assertEquals(0x282a36, Themes.builtIn().get("dracula").background());
        assertEquals(0x586e75, Themes.builtIn().get("solarized-light").text(), "Solarized Light's text is base01");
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

    /** AC-09: a user theme names only the roles it changes; the rest come from its base or the first built-in of its kind. */
    @Test
    void userThemeTakesMissingRolesFromItsBase() throws Exception {
        write("mine", "{\"name\": \"mine\", \"kind\": \"light\", \"colors\": {\"text\": \"#102030\", \"Heading\": \"#000000\"}}");
        var r = Themes.resolve(home, "mine");
        assertEquals(Theme.DEFAULT, r.theme(), "an unknown role refuses the file");
        assertTrue(r.problem().contains("unknown role \"Heading\""), r.problem());

        write("mine", "{\"name\": \"mine\", \"kind\": \"light\", \"colors\": {\"text\": \"#102030\", \"heading\": \"#ABCDEF\"}}");
        Theme t = Themes.resolve(home, "mine").theme();
        assertFalse(t.builtIn());
        assertEquals(0x102030, t.text());
        assertEquals(0xabcdef, t.color("heading"));
        assertEquals(Themes.builtIn().get("catppuccin-latte").background(), t.background(), "the first light built-in");

        write("night", "{\"name\": \"night\", \"title\": \"Night\", \"kind\": \"dark\", \"base\": \"night-owl\", \"colors\": {}}");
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
        write("plain", "{\"name\": \"plain\", \"kind\": \"dark\", \"colors\": {\"step\": \"#010203\", \"keyword\": \"#0a0b0c\"}}");
        Theme t = Themes.resolve(home, "plain").theme();
        Theme dracula = Themes.builtIn().get("dracula");
        assertEquals(0x0a0b0c, t.color("keyword"), "given");
        assertEquals(dracula.color("added"), t.color("string"));
        assertEquals(dracula.color("warning"), t.color("number"));
        assertEquals(dracula.color("dim"), t.color("comment"));
        assertEquals(dracula.color("heading"), t.color("function"));
        write("plain", "{\"name\": \"plain\", \"kind\": \"dark\", \"colors\": {\"step\": \"#010203\"}}");
        assertEquals(0x010203, Themes.resolve(home, "plain").theme().color("keyword"), "its own step, not Dracula's pink");
        assertEquals(Theme.ROLES, List.copyOf(Themes.resolve(home, "plain").theme().colors().keySet()));
        write("based", "{\"name\": \"based\", \"kind\": \"dark\", \"base\": \"night-owl\", \"colors\": {\"step\": \"#010203\"}}");
        assertEquals(0xc792ea, Themes.resolve(home, "based").theme().color("keyword"), "the base's keyword color");
        assertThrows(ConfigException.class, () -> Theme.parse("{\"name\": \"x\", \"kind\": \"dark\", \"colors\": "
                + "{\"background\": \"#000000\", \"text\": \"#ffffff\"}}", "t", true, Map.of()), "a built-in theme gives every role");
    }

    /** AC-09: colors are #rrggbb only; nothing else a user writes can reach the browser view as CSS. */
    @Test
    void refusesBadValues() {
        for (String c : List.of("\"red\"", "\"#fff\"", "\"#12345g\"", "\"url(x)\"", "\"#123456; background: url(x)\"", "\"var(--x)\"", "123",
                "null", "[\"#123456\"]", "\" #123456\"")) {
            var e = bad("{\"name\": \"x\", \"kind\": \"dark\", \"colors\": {\"text\": " + c + "}}");
            assertTrue(e.getMessage().contains("colors.text must be a color as \"#rrggbb\""), e.getMessage());
        }
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dark\", \"colors\": {}, \"css\": \"x\"}").getMessage().contains("unknown key \"css\""));
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dim\", \"colors\": {}}").getMessage().contains("kind must be"));
        assertTrue(bad("{\"kind\": \"dark\", \"colors\": {}}").getMessage().contains("\"name\" is missing"));
        assertTrue(bad("{\"name\": \"Bad Name\", \"kind\": \"dark\", \"colors\": {}}").getMessage().contains("lower-case"));
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dark\", \"base\": \"default\", \"colors\": {}}").getMessage().contains("not a built-in theme"));
        assertTrue(bad("{\"name\": \"x\", \"kind\": \"dark\"}").getMessage().contains("\"colors\" must be an object"));
        assertTrue(bad("[1]").getMessage().contains("JSON object"));
        assertTrue(bad("{").getMessage().startsWith("t.json: "));
        assertThrows(ConfigException.class, () -> Theme.parse("{\"name\": \"x\", \"kind\": \"dark\", \"colors\": {}}", "t", false, Map.of()),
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
        assertEquals(0x282a36, Themes.resolve(home, "dracula").theme().background(), "a built-in name is the built-in theme");
        write("good", "{\"name\": \"good\", \"kind\": \"dark\", \"colors\": {}}");
        write("broken", "{not json");
        var l = Themes.list(home);
        assertEquals(List.of("default", "dracula", "night-owl", "catppuccin-mocha", "catppuccin-latte", "ayu-light", "solarized-light", "good"),
                l.themes().stream().map(Theme::name).toList());
        assertEquals(List.of("broken.json", "dracula.json", "other.json"), l.problems().keySet().stream().map(p -> p.getFileName().toString()).toList());
        assertTrue(l.problems().get(Themes.dir(home).resolve("dracula.json")).contains("built-in theme's name"));
        assertTrue(Themes.list(home.resolve("none")).problems().isEmpty());
    }

    @Test
    void lowContrastStillLoads() throws Exception {
        write("faint", "{\"name\": \"faint\", \"kind\": \"light\", \"colors\": {\"background\": \"#ffffff\", \"text\": \"#bbbbbb\"}}");
        var r = Themes.resolve(home, "faint");
        assertNull(r.problem());
        assertTrue(r.theme().textContrast() < Theme.AA);
    }

    /** AC-03: ui.theme takes a built-in theme or a user theme's name; the default is "default". */
    @Test
    void uiThemeSetting() throws Exception {
        assertEquals("default", Settings.parse("{}", "s").ui().theme());
        assertEquals("dracula", Settings.parse("{\"ui\": {\"theme\": \"dracula\"}}", "s").ui().theme());
        assertEquals("my-theme", Settings.parse("{\"ui\": {\"theme\": \"my-theme\"}}", "s").ui().theme());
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
            assertEquals(List.of("jharness-settings.json"), files.map(p -> p.getFileName().toString()).toList(), "no temporary file left");
        }

        Files.delete(link);
        Path gone = dotfiles.resolve("missing.json");
        Files.createSymbolicLink(link, gone);
        var e = assertThrows(ConfigException.class,
                () -> Settings.setUserValue(home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("dracula")));
        assertTrue(e.getMessage().contains("is a link to " + gone + ", which doesn't exist; not written"), e.getMessage());
        assertTrue(Files.isSymbolicLink(link), "the dangling link is left as it is");
        assertFalse(Files.exists(gone), "nothing is written at the link's target");
        try (var files = Files.list(link.getParent())) {
            assertEquals(List.of("settings.json"), files.map(p -> p.getFileName().toString()).toList(), "no temporary file left");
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
        assertThrows(ConfigException.class, () -> Settings.setUserValue(home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("x")));
        assertEquals("{broken", Files.readString(f), "a file that doesn't parse is left as it was");
        Files.writeString(f, "{\"ui\": 3}");
        assertThrows(ConfigException.class, () -> Settings.setUserValue(home, "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf("x")));
        try (var files = Files.list(f.getParent())) {
            assertEquals(List.of("settings.json"), files.map(p -> p.getFileName().toString()).toList(), "no temporary file is left");
        }
    }
}
