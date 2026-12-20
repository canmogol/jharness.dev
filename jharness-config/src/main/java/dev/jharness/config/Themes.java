package dev.jharness.config;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/**
 * Spec 121 (D-155): the built-in themes, from this module's resources, and the user's, from {@code ~/.jharness/themes/NAME.json}.
 * A project can't add themes: the user's folder only. A broken user theme is reported, never fatal.
 */
public final class Themes {

    /** At most this many user theme files are read, each at most this many bytes. */
    public static final int MAX_FILES = 100;

    public static final int MAX_BYTES = 64 * 1024;

    private static final Map<String, Theme> BUILT_IN = loadBuiltIn();

    private Themes() {}

    /** The built-in themes, {@code default} first, in {@link UiSettings#THEMES} order. */
    public static Map<String, Theme> builtIn() {
        return BUILT_IN;
    }

    private static Map<String, Theme> loadBuiltIn() {
        Map<String, Theme> m = new LinkedHashMap<>();
        m.put("default", Theme.DEFAULT);
        for (String n : UiSettings.THEMES) {
            if (n.equals("default")) {
                continue;
            }
            String res = "/dev/jharness/config/themes/" + n + ".json";
            try (InputStream in = Themes.class.getResourceAsStream(res)) {
                if (in == null) {
                    throw new IllegalStateException("missing resource " + res);
                }
                m.put(n, Theme.parse(new String(in.readAllBytes(), StandardCharsets.UTF_8), res, true, Map.of()));
            } catch (IOException | ConfigException e) {
                throw new IllegalStateException("built-in theme " + n + ": " + e.getMessage(), e);
            }
        }
        return java.util.Collections.unmodifiableMap(m);
    }

    public static Path dir(Path home) {
        return home.resolve(".jharness").resolve("themes");
    }

    /** Every theme, built-in ones first, then the user's by name; and each user file that can't be read, with why. */
    public record Listing(List<Theme> themes, Map<Path, String> problems) {}

    public static Listing list(Path home) {
        List<Theme> themes = new ArrayList<>(BUILT_IN.values());
        Map<Path, String> problems = new LinkedHashMap<>();
        Path d = dir(home);
        List<Path> files;
        try (Stream<Path> s = Files.list(d)) {
            files = s.filter(p -> p.getFileName().toString().endsWith(".json"))
                    .sorted()
                    .toList();
        } catch (NoSuchFileException e) {
            return new Listing(List.copyOf(themes), Map.of());
        } catch (IOException e) {
            problems.put(d, "cannot read the folder: " + e.getMessage());
            return new Listing(List.copyOf(themes), problems);
        }
        int n = 0;
        for (Path f : files) {
            if (++n > MAX_FILES) {
                problems.put(f, "skipped: more than " + MAX_FILES + " theme files");
                continue;
            }
            try {
                themes.add(readUser(f));
            } catch (ConfigException e) {
                problems.put(f, e.getMessage());
            }
        }
        return new Listing(List.copyOf(themes), problems);
    }

    /** The theme {@code name} names, and why another was used, or null. */
    public record Resolved(Theme theme, String problem) {}

    /** The theme for {@code ui.theme}: a built-in one, or the user's file; {@code default} when it is missing or broken. */
    public static Resolved resolve(Path home, String name) {
        Theme t = BUILT_IN.get(name);
        if (t != null) {
            return new Resolved(t, null);
        }
        if (name == null || !Theme.NAME.matcher(name).matches()) {
            return new Resolved(Theme.DEFAULT, "no theme " + name);
        }
        Path f = dir(home).resolve(name + ".json");
        try {
            return new Resolved(readUser(f), null);
        } catch (ConfigException e) {
            return new Resolved(Theme.DEFAULT, e.getMessage());
        }
    }

    static Theme readUser(Path f) throws ConfigException {
        String stem = f.getFileName().toString().replaceFirst("\\.json$", "");
        String text;
        try {
            if (Files.size(f) > MAX_BYTES) {
                throw new ConfigException(f + ": larger than " + MAX_BYTES + " bytes");
            }
            text = Files.readString(f, StandardCharsets.UTF_8);
        } catch (NoSuchFileException e) {
            throw new ConfigException("no theme " + stem + " (built in: " + String.join(", ", BUILT_IN.keySet())
                    + "; yours go in " + f.getParent() + ")");
        } catch (IOException e) {
            throw new ConfigException("cannot read " + f + ": " + e.getMessage());
        }
        Theme t = Theme.parse(text, f.toString(), false, BUILT_IN);
        if (!t.name().equals(stem)) {
            throw new ConfigException(f + ": name \"" + t.name() + "\" must match the file name (" + stem + ")");
        }
        if (BUILT_IN.containsKey(t.name())) {
            throw new ConfigException(f + ": " + t.name() + " is a built-in theme's name");
        }
        return t;
    }
}
