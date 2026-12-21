package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Spec 121 (D-155): a color theme for the TUI and the browser view: its colors for each role, as {@code 0xRRGGBB}. The
 * {@code default} theme has no colors: the TUI keeps the terminal's sixteen colors and the browser view its own light and
 * dark pair. Every other theme, built in or the user's, is a JSON file read by {@link #parse}:
 *
 * <pre>{"name": "my-theme", "kind": "dark", "base": "dracula", "colors": {"text": "#e0e0e0", ...}}</pre>
 *
 * <p>Colors are {@code #rrggbb} only, so nothing a user writes reaches the browser view as CSS text. A role a theme leaves out
 * comes from {@code base}: by default the first built-in theme of the same kind.
 *
 * @param name the theme's name, as {@code ui.theme} and {@code /theme} give it
 * @param title a name to show
 * @param builtIn true for the themes JHarness ships
 * @param colors each role's color, in {@link #ROLES} order; empty for {@code default}
 */
public record Theme(String name, String title, boolean dark, boolean builtIn, Map<String, Integer> colors) {

    /**
     * The roles: the theme's background (which the TUI can't set; it is for the browser view and the contrast checks), reply
     * text, quiet lines (thin lines, fences, thinking, the status line), step lines and bullets, headings, code, diff
     * additions and removals, errors, the waiting questions' row, and the browser view's borders and code background. Spec 127
     * (D-162) adds the {@link #SYNTAX} roles at the end.
     */
    public static final List<String> ROLES = List.of(
            "background",
            "text",
            "dim",
            "step",
            "heading",
            "code",
            "added",
            "removed",
            "error",
            "warning",
            "line",
            "card",
            "keyword",
            "string",
            "number",
            "comment",
            "function");

    /**
     * Spec 127 (D-162): the syntax roles of highlighted code, and the role each takes in a user theme that leaves it out and
     * names no {@code base} (with a {@code base}, the base's syntax colors). A built-in theme gives all five, from its published
     * syntax colors.
     */
    public static final Map<String, String> SYNTAX =
            syntax("keyword", "step", "string", "added", "number", "warning", "comment", "dim", "function", "heading");

    private static Map<String, String> syntax(String... pairs) {
        Map<String, String> m = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            m.put(pairs[i], pairs[i + 1]);
        }
        return java.util.Collections.unmodifiableMap(m);
    }

    /** Spec 127: a syntax role's least contrast on the background and on the code background ({@code card}) of a built-in theme. */
    public static final double SYNTAX_CONTRAST = 3.0;

    /** WCAG AA for body text. */
    public static final double AA = 4.5;

    public static final Theme DEFAULT = new Theme("default", "Default", true, true, Map.of());

    /** A theme's name: lower-case letters, digits and dashes, as a file name too. */
    public static final Pattern NAME = Pattern.compile("[a-z0-9][a-z0-9-]{0,39}");

    private static final Pattern HEX = Pattern.compile("#[0-9a-fA-F]{6}");
    private static final List<String> KEYS = List.of("name", "title", "kind", "base", "source", "colors");

    public Theme {
        colors = java.util.Collections.unmodifiableMap(new LinkedHashMap<>(colors));
    }

    /** False for {@code default}, which keeps the terminal's colors. */
    public boolean palette() {
        return !colors.isEmpty();
    }

    /** A role's color, or -1 for {@code default}. */
    public int color(String role) {
        Integer c = colors.get(role);
        return c == null ? -1 : c;
    }

    public int background() {
        return color("background");
    }

    public int text() {
        return color("text");
    }

    /** {@code dark}, {@code light}, or the terminal's own colors. */
    public String kind() {
        return !palette() ? "the terminal's own colors" : dark ? "dark" : "light";
    }

    /** The contrast of reply text on the theme's background, or 21 for {@code default}. */
    public double textContrast() {
        return palette() ? contrast(text(), background()) : 21;
    }

    /** The colors as {@code {"background": "#282a36", ...}}, for the browser view. */
    public com.fasterxml.jackson.databind.node.ObjectNode colorsJson() {
        var o = Json.object();
        colors.forEach((k, v) -> o.put(k, hex(v)));
        return o;
    }

    /**
     * Reads a theme file. {@code bases} gives a theme its missing roles: the built-in themes by name.
     *
     * @throws ConfigException naming {@code source} and what is wrong
     */
    public static Theme parse(String text, String source, boolean builtIn, Map<String, Theme> bases)
            throws ConfigException {
        JsonNode root;
        try {
            root = Json.parse(text);
        } catch (IllegalArgumentException e) {
            throw new ConfigException(source + ": " + e.getMessage());
        }
        if (!root.isObject()) {
            throw new ConfigException(source + ": a theme must be a JSON object");
        }
        for (var e : root.properties()) {
            if (!KEYS.contains(e.getKey())) {
                throw new ConfigException(
                        source + ": unknown key \"" + e.getKey() + "\" (known: " + String.join(", ", KEYS) + ")");
            }
        }
        String name = string(root, "name", source, true);
        if (!NAME.matcher(name).matches()) {
            throw new ConfigException(
                    source + ": name \"" + name + "\" must be lower-case letters, digits and dashes, at most 40");
        }
        String kind = string(root, "kind", source, true);
        if (!kind.equals("dark") && !kind.equals("light")) {
            throw new ConfigException(source + ": kind must be \"dark\" or \"light\"");
        }
        boolean dark = kind.equals("dark");
        String title = string(root, "title", source, false);
        if (title == null) {
            title = name;
        } else if (title.length() > 60 || title.chars().anyMatch(Character::isISOControl)) {
            throw new ConfigException(source + ": title must be one line of at most 60 characters");
        }
        string(root, "source", source, false);
        String baseName = string(root, "base", source, false);
        Theme base = null;
        if (baseName != null) {
            base = bases.get(baseName);
            if (base == null || !base.palette()) {
                throw new ConfigException(source + ": base \"" + baseName + "\" is not a built-in theme ("
                        + String.join(", ", bases.keySet()) + ")");
            }
        } else {
            base = bases.values().stream()
                    .filter(t -> t.palette() && t.dark() == dark)
                    .findFirst()
                    .orElse(null);
        }
        JsonNode c = root.get("colors");
        if (c == null || !c.isObject()) {
            throw new ConfigException(
                    source + ": \"colors\" must be an object of roles (" + String.join(", ", ROLES) + ")");
        }
        Map<String, Integer> given = new LinkedHashMap<>();
        for (var e : c.properties()) {
            if (!ROLES.contains(e.getKey())) {
                throw new ConfigException(
                        source + ": unknown role \"" + e.getKey() + "\" (roles: " + String.join(", ", ROLES) + ")");
            }
            JsonNode v = e.getValue();
            if (!v.isTextual() || !HEX.matcher(v.asText()).matches()) {
                throw new ConfigException(source + ": colors." + e.getKey() + " must be a color as \"#rrggbb\", not "
                        + cut(v.toString()));
            }
            given.put(e.getKey(), Integer.parseInt(v.asText().substring(1), 16));
        }
        Map<String, Integer> colors = new LinkedHashMap<>();
        for (String role : ROLES) {
            Integer v = given.get(role);
            if (v == null && SYNTAX.containsKey(role) && baseName == null) {
                // Spec 127: without a base it names, a user theme's missing syntax role takes one of its own roles, not
                // the
                // syntax colors of a built-in theme it may look nothing like. A built-in theme gives all five.
                v = builtIn ? null : colors.get(SYNTAX.get(role));
            } else if (v == null && base != null) {
                v = base.colors().get(role);
            }
            if (v == null) {
                throw new ConfigException(source + ": colors." + role + " is missing");
            }
            colors.put(role, v);
        }
        return new Theme(name, title, dark, builtIn, colors);
    }

    private static String string(JsonNode root, String key, String source, boolean required) throws ConfigException {
        JsonNode v = root.get(key);
        if (v == null) {
            if (required) {
                throw new ConfigException(source + ": \"" + key + "\" is missing");
            }
            return null;
        }
        if (!v.isTextual() || v.asText().length() > 300) {
            throw new ConfigException(source + ": \"" + key + "\" must be a string");
        }
        return v.asText();
    }

    private static String cut(String s) {
        return s.length() > 40 ? s.substring(0, 40) + "…" : s;
    }

    /** WCAG 2 contrast ratio of two colors, 1 to 21. */
    public static double contrast(int a, int b) {
        double x = luminance(a);
        double y = luminance(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    }

    static double luminance(int rgb) {
        return 0.2126 * channel(rgb >> 16 & 0xff) + 0.7152 * channel(rgb >> 8 & 0xff) + 0.0722 * channel(rgb & 0xff);
    }

    private static double channel(int v) {
        double c = v / 255.0;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    public static String hex(int rgb) {
        return String.format("#%06x", rgb);
    }
}
